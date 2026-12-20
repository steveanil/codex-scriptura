/**
 * The comparison transcription of the Catena Aurea (issue #85), pinned by
 * checksum. fetch:catena-oracle refuses a download that does not match, and
 * accept:catena refuses to compare against files on disk that do not, since
 * every reviewed discrepancy is bound to the transcription as it stood.
 */

import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from './checksums.js';

export const CATENA_ORACLE_FILES: Record<string, string> = {
    'CAMatthew.htm': 'e03e0eda6d2135333f55ff09a1b93f72620f35f2a29f6ef84bd2c559f253603d',
    'CAMark.htm': '5bf48be7e1667cafbd6dc5036bfc28e3eb2932c9ac87c1e8d39479b74d1e627d',
    'CALuke.htm': 'f3b5c9b9757037e99f25c3bc5884d96e49ad0f9323460ac8ebc7b4fe4c27b05e',
    'CAJohn.htm': 'fdb4ed22c4b451e790eb7f3aaa56a67fe74eccf89787dfd52d77cc69b447148d',
};

/** What keeps the transcription in `dir` from being the pinned one: one line per missing or differing file. */
export function catenaOracleProblems(dir: string, pins: Record<string, string> = CATENA_ORACLE_FILES): string[] {
    const problems: string[] = [];
    for (const [file, sha256] of Object.entries(pins)) {
        const at = path.join(dir, file);
        if (!fs.existsSync(at)) { problems.push(`${at}: missing`); continue; }
        const got = sha256File(at);
        if (got !== sha256) problems.push(`${at}: sha256 ${got}, pinned ${sha256}`);
    }
    return problems;
}
