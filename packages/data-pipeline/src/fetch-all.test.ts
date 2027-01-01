import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

describe('fetch:all, the uncached source check', () => {
    it('runs every fetch script but the two that are not sources of a build', () => {
        const { scripts } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
        const all = scripts['fetch:all'].replace('tsx src/fetch-all.ts ', '').split(' ');
        // fetch:catena is the 2.9 GB of page scans the OCR archive stands in for; fetch:catena-oracle is a comparison text the build never reads
        const notSources = ['fetch:all', 'fetch:catena', 'fetch:catena-oracle'];
        const fetches = Object.keys(scripts).filter((s) => s.startsWith('fetch:') && !notSources.includes(s));
        expect([...all].sort()).toEqual([...fetches].sort());
    });

    // One publisher's changed file used to hide the next one's: the scripts after it never ran
    it('runs every script after one that failed, and ends with each failure and its reason', { timeout: 60_000 }, () => {
        const pkg = path.resolve(import.meta.dirname, '..');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-fetch-all-'));
        try {
            const { scripts } = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
            const names = Object.keys(scripts).filter((s) => s.startsWith('fetch:') && s !== 'fetch:all');
            const stubs = Object.fromEntries(names.map((s) => [s, `node stub.mjs ${s}`]));
            fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts: { ...stubs, 'fetch:all': scripts['fetch:all'] } }));
            fs.writeFileSync(path.join(dir, 'stub.mjs'), `
                import fs from 'node:fs';
                const name = process.argv[2];
                fs.appendFileSync('ran.txt', name + '\\n');
                if (name === 'fetch:texts') { console.error('[fetch] FAILED: eng-asv.usfx.xml\\n  [checksums] "eng-asv.usfx.xml" does not match the checksum accepted on 2026-12-12.'); process.exit(1); }
                if (name === 'fetch:theographic') { console.error('[fetch] FAILED: People.csv\\n  fetch failed\\n[fetch] FAILED: Places.csv\\n  Empty answer for https://publisher.example/Places.csv\\n\\n[fetch] 2 file(s) failed'); process.exit(1); }
                if (name === 'fetch:crossrefs') { console.error('Error: HTTP 404 for https://publisher.example/x.zip'); process.exit(1); }
            `);
            fs.mkdirSync(path.join(dir, 'src'));
            if (fs.existsSync(path.join(pkg, 'src', 'fetch-all.ts'))) fs.copyFileSync(path.join(pkg, 'src', 'fetch-all.ts'), path.join(dir, 'src', 'fetch-all.ts'));
            fs.symlinkSync(path.join(pkg, 'node_modules'), path.join(dir, 'node_modules'));

            const { status, stdout } = spawnSync('pnpm', ['run', 'fetch:all'], { cwd: dir, encoding: 'utf-8' });
            expect(status).toBe(1);
            expect(fs.readFileSync(path.join(dir, 'ran.txt'), 'utf-8').trim().split('\n')).toHaveLength(names.length - 2);
            const report = stdout.slice(stdout.indexOf('[fetch:all] 3 of'));
            expect(report).toContain('fetch:texts\n    [fetch] FAILED: eng-asv.usfx.xml\n    [checksums] "eng-asv.usfx.xml" does not match the checksum accepted on 2026-12-12.\n');
            expect(report).toContain('fetch:theographic\n    [fetch] FAILED: People.csv\n    fetch failed\n    [fetch] FAILED: Places.csv\n    Empty answer for https://publisher.example/Places.csv\n');
            expect(report).toContain('fetch:crossrefs\n    Error: HTTP 404 for https://publisher.example/x.zip\n');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
