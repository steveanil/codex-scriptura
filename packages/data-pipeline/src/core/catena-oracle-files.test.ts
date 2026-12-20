import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { catenaOracleProblems, CATENA_ORACLE_FILES } from './catena-oracle-files.js';
import { sha256String } from './checksums.js';

describe('the pinned comparison transcription', () => {
    it('is refused when a file is missing or differs, naming the file and both hashes', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        try {
            fs.writeFileSync(path.join(dir, 'CAMark.htm'), 'as pinned');
            fs.writeFileSync(path.join(dir, 'CALuke.htm'), 'changed upstream');
            const pins = { 'CAMark.htm': sha256String('as pinned'), 'CALuke.htm': sha256String('as reviewed'), 'CAJohn.htm': sha256String('x') };
            expect(catenaOracleProblems(dir, pins)).toEqual([
                `${path.join(dir, 'CALuke.htm')}: sha256 ${sha256String('changed upstream')}, pinned ${sha256String('as reviewed')}`,
                `${path.join(dir, 'CAJohn.htm')}: missing`,
            ]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('pins all four Gospels', () => {
        expect(Object.keys(CATENA_ORACLE_FILES).sort()).toEqual(['CAJohn.htm', 'CALuke.htm', 'CAMark.htm', 'CAMatthew.htm']);
    });
});
