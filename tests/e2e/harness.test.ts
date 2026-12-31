import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

// What a browser suite may claim (issue #481): "ALL PASS" and exit 0 only
// when everything it planned was checked and passed. Each case is a small
// suite of its own process, since what counts is how that process ends.

const HARNESS = new URL('./harness.mjs', import.meta.url).href;

function suite(body: string, env: Record<string, string> = {}, harness = HARNESS) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import { BASE, ensureServer, launch, makeChecker } from ${JSON.stringify(harness)};\n${body}`], { encoding: 'utf8', env: { ...process.env, ...env } });
    return { code: run.status, out: run.stdout, last: run.stdout.trim().split('\n').at(-1) };
}

describe('the browser suites\' checker', () => {
    it('passes a suite whose planned checks all ran and passed', () => {
        const r = suite(`const { check, finish } = makeChecker({ plan: 2 }); check('one', true); check('two', true); finish();`);
        expect(r).toMatchObject({ code: 0, last: '2/2 checks passed - ALL PASS' });
    });

    it('fails a suite with a failed check', () => {
        const r = suite(`const { check, finish } = makeChecker(); check('one', true); check('two', false, 'why'); finish();`);
        expect(r).toMatchObject({ code: 1, last: '1/2 checks passed - FAILURES ABOVE' });
        expect(r.out).toContain('FAIL  two  [why]');
    });

    it('fails a check that was handed a promise, as a forgotten await does', () => {
        const r = suite(`const { check, finish } = makeChecker({ plan: 1 }); check('one', Promise.resolve(false)); finish();`);
        expect(r.code).toBe(1);
        expect(r.out).toContain('FAIL  one');
    });

    it('fails a suite that skipped a part, whatever passed', () => {
        const r = suite(`const { check, finish } = makeChecker({ plan: 50 }); for (let i = 0; i < 8; i++) check('c' + i, true); finish();`);
        expect(r.code).toBe(1);
        expect(r.out).not.toContain('ALL PASS');
        expect(r.last).toMatch(/^ABORTED: 50 checks were planned and 8 are accounted for/);
    });

    it('fails a suite with more checks than its plan, so the plan stays true', () => {
        const r = suite(`const { check, finish } = makeChecker({ plan: 1 }); check('one', true); check('two', true); finish();`);
        expect(r.code).toBe(1);
        expect(r.last).toMatch(/^ABORTED: 1 checks were planned and 2 are accounted for/);
    });

    it('fails a suite with no checks at all', () => {
        expect(suite(`makeChecker().finish();`)).toMatchObject({ code: 1, last: 'ABORTED: no checks ran' });
    });

    it.each([
        ['throws', `throw new Error('locator timed out\\nCall log');`, 'ABORTED: the suite did not finish: locator timed out (1 of 3 planned checks ran, 0 failed)'],
        ['ends without finish()', ``, 'ABORTED: the suite did not finish (1 of 3 planned checks ran, 0 failed)'],
        ['exits 0 by itself', `process.exit(0);`, 'ABORTED: the suite did not finish (1 of 3 planned checks ran, 0 failed)'],
        ['aborts', `abort('no second translation');`, 'ABORTED: no second translation (1 of 3 planned checks ran, 0 failed)'],
    ])('fails a suite that %s, and says how far it got', (_, stop, last) => {
        const r = suite(`const { check, abort } = makeChecker({ plan: 3 }); check('one', true);\n${stop}`);
        expect(r).toMatchObject({ code: 1, last });
        expect(r.out).not.toContain('checks passed');
    });

    it('says how far an unplanned suite got', () => {
        expect(suite(`const { check } = makeChecker(); check('one', true); check('two', false); throw new Error('stop');`))
            .toMatchObject({ code: 1, last: 'ABORTED: the suite did not finish: stop (2 checks ran, 1 failed)' });
    });

    it('lists what was not measured and does not call the rest all of it', () => {
        const r = suite(`const { check, notMeasured, finish } = makeChecker({ plan: 5 }); check('one', true); notMeasured('the notice', 'no verse is uncovered', 4); finish();`);
        expect(r.code).toBe(0);
        expect(r.out).not.toContain('ALL PASS');
        expect(r.out).toMatch(/1\/1 checks passed\n4 more were NOT MEASURED:\nNOT MEASURED {2}the notice: no verse is uncovered\n$/);
    });

    it('what was not measured does not stand in for a failure or for a part that did not run', () => {
        expect(suite(`const { check, notMeasured, finish } = makeChecker({ plan: 5 }); check('one', false); notMeasured('the notice', 'why', 4); finish();`).code).toBe(1);
        expect(suite(`const { check, notMeasured, finish } = makeChecker({ plan: 5 }); check('one', true); notMeasured('the notice', 'why', 2); finish();`).code).toBe(1);
    });
});

// openReader clears the settings, annotations and scratch pad of the profile it is given
describe('the profile a suite runs on', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-e2e-test-'));
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const browser = join(root, 'browser-started');
    /** Launch on `profile` with a stand-in for Chrome that only says it was started. */
    function launchOn(profile: string) {
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, 'chrome'), `#!/bin/sh\ntouch '${browser}'\n`, { mode: 0o755 });
        const r = suite(`await launch().catch((e) => { console.log(e.message.split('\\n')[0]); });`, { E2E_PROFILE: profile, CHROME_PATH: join(root, 'chrome') });
        return { said: r.last, started: existsSync(browser) };
    }

    it('is never one that somebody else made', () => {
        const mine = join(root, 'mine');
        mkdirSync(join(mine, 'Default'), { recursive: true });
        const r = launchOn(mine);
        expect(r.started).toBe(false);
        expect(r.said).toContain(`${mine} holds a profile without the mark of the browser suites`);
        expect(readdirSync(mine)).toEqual(['Default']);
    });

    it('may be a new one, an empty one, one a suite has made and a copy of that', () => {
        const made = join(root, 'made'), empty = join(root, 'empty'), copy = join(root, 'copy');
        expect(launchOn(made).started).toBe(true);
        mkdirSync(empty, { recursive: true });
        rmSync(browser);
        expect(launchOn(empty).started).toBe(true);
        mkdirSync(join(empty, 'Default'), { recursive: true });
        cpSync(empty, copy, { recursive: true });
        rmSync(browser);
        expect(launchOn(copy).started).toBe(true);
    });
});

describe('running suites side by side', () => {
    it('takes the port from E2E_PORT, and :5199 without it', () => {
        expect(suite(`console.log(BASE);`, { E2E_PORT: '5321' }).last).toBe('http://localhost:5321');
        expect(suite(`console.log(BASE);`, { E2E_PORT: '' }).last).toBe('http://localhost:5199');
    });

    it('no suite writes the port itself, and every one says how many checks it has', () => {
        const suites = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.mjs') && f !== 'harness.mjs');
        const sources = suites.map((f) => ({ f, source: readFileSync(new URL(f, import.meta.url), 'utf8') }));
        expect(sources.filter(({ source }) => /localhost:\d|\b5199\b/.test(source)).map(({ f }) => f)).toEqual([]);
        expect(sources.filter(({ source }) => !/makeChecker\(\{ plan: \d+ \}\)/.test(source)).map(({ f }) => f)).toEqual([]);
    });
});

// A suite proves nothing about this checkout when it runs on another one's server
describe('the server a suite runs on', () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-e2e-server-'));
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    /** A checkout with the harness, a source page and, with `version`, a build; `pnpm` in it starts a server that answers `answers`. */
    function checkout({ version, answers }: { version?: string; answers: Record<string, string> }) {
        for (const dir of ['tests/e2e', 'src', 'bin', '.svelte-kit/output/client/_app']) mkdirSync(join(root, dir), { recursive: true });
        cpSync(fileURLToPath(HARNESS), join(root, 'tests/e2e/harness.mjs'));
        symlinkSync(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(root, 'node_modules'));
        writeFileSync(join(root, 'src/app.html'), 'the page as it is written');
        if (version) writeFileSync(join(root, '.svelte-kit/output/client/_app/version.json'), version);
        writeFileSync(join(root, 'server.mjs'), `
            import { createServer } from 'node:http';
            const answers = ${JSON.stringify(answers)};
            createServer((req, res) => { const a = answers[req.url.startsWith('/@fs') ? 'source' : req.url]; if (a === undefined) res.statusCode = 403; res.end(a); }).listen(Number(process.argv.at(-1)));`);
        // What pnpm does here with "dev --port N --strictPort"
        writeFileSync(join(root, 'bin/pnpm'), `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'server.mjs')}' "$3"\n`, { mode: 0o755 });
    }
    /** What a suite in that checkout says of the server, which is there before it or which it starts itself. */
    async function ask(already: boolean) {
        const port = await new Promise<string>((done) => { const s = createServer().listen(0, () => { const { port } = s.address() as { port: number }; s.close(() => done(String(port))); }); });
        return suite(`
            const { spawn } = await import('node:child_process');
            const there = ${already} && spawn(process.execPath, [${JSON.stringify(join(root, 'server.mjs'))}, '${port}']);
            if (there) while (!await fetch(BASE + '/read').then(() => true, () => false)) await new Promise((r) => setTimeout(r, 50));
            const said = await ensureServer().then((s) => (s ? 'started' : 'taken'), (e) => 'refused: ' + e.message);
            if (there) there.kill();
            console.log(said); process.exit();`,
        { E2E_PORT: port, PATH: `${join(root, 'bin')}:${process.env.PATH}` }, pathToFileURL(join(root, 'tests/e2e/harness.mjs')).href);
    }
    const APP = '<html>the app';

    it('may be a dev server of this checkout, already there or started by the suite', async () => {
        checkout({ answers: { '/read': APP, source: 'the page as it is written' } });
        expect((await ask(true)).last).toBe('taken');
        expect((await ask(false)).last).toBe('started');
    });

    it('may not be the dev server of another checkout, which does not give out this source', async () => {
        checkout({ answers: { '/read': APP } });
        expect((await ask(true)).last).toMatch(/^refused: the server on :\d+ is not of /);
    });

    it('may not be one that another checkout started in the same moment', async () => {
        checkout({ answers: { '/read': APP } });
        expect((await ask(false)).last).toMatch(/^refused: the server on :\d+ is not of /);
    });

    it('may be a preview of the build in this checkout, and the suite says so', async () => {
        checkout({ version: '{"version":"17"}', answers: { '/read': APP, source: APP, '/_app/version.json': '{"version":"17"}' } });
        const r = await ask(true);
        expect(r.last).toBe('taken');
        expect(r.out).toContain('INFO  this is the production build in this checkout, not its source');
    });

    it('may not be a preview of another build', async () => {
        checkout({ version: '{"version":"17"}', answers: { '/read': APP, source: APP, '/_app/version.json': '{"version":"16"}' } });
        expect((await ask(true)).last).toMatch(/^refused: /);
        rmSync(join(root, '.svelte-kit'), { recursive: true });
        expect((await ask(true)).last).toMatch(/^refused: /);
    });
});
