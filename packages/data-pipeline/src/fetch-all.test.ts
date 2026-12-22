import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

describe('fetch:all, the uncached source check', () => {
    it('runs every fetch script but the two that are not sources of a build', () => {
        const { scripts } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf-8')) as { scripts: Record<string, string> };
        const all = scripts['fetch:all'].split(' && ').map((s) => s.replace(/^pnpm run /, ''));
        // fetch:catena is the 2.9 GB of page scans the OCR archive stands in for; fetch:catena-oracle is a comparison text the build never reads
        const notSources = ['fetch:all', 'fetch:catena', 'fetch:catena-oracle'];
        const fetches = Object.keys(scripts).filter((s) => s.startsWith('fetch:') && !notSources.includes(s));
        expect([...all].sort()).toEqual([...fetches].sort());
    });
});
