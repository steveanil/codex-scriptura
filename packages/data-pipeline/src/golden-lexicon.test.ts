/**
 * Golden lexicon lookups (issue #516): Word Study's "original-language
 * words" come from searchLexicon, so these pin what it finds in the real
 * lexicon. They read data/processed/lexicon-*.json, which is gitignored, and
 * skip cleanly where the pipeline has not run, as golden-texts.test.ts does.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { db, searchLexicon } from '@codex-scriptura/db';
import type { LexiconEntry } from '@codex-scriptura/core';
import { dataDir } from './core/paths.js';
import { GOLDEN_DATA_REQUIRED } from './core/golden.js';

const files = ['lexicon-greek.json', 'lexicon-hebrew.json'].map((f) => path.join(dataDir, 'processed', f));
const available = files.every((f) => fs.existsSync(f));

it.runIf(GOLDEN_DATA_REQUIRED)('the lexicon was written by the pipeline', () => expect(available, files.join(', ')).toBe(true));

describe.runIf(available)('golden lexicon lookups', () => {
    beforeAll(async () => {
        const entries = files.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf-8')) as LexiconEntry[]);
        await db.lexicon.bulkPut(entries);
    }, 60_000);

    const wholeWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu');

    it('"love" finds 22 glosses and not G1266 (cloven)', async () => {
        const hits = await searchLexicon('love');
        expect(hits.map((e) => e.id)).not.toContain('G1266');
        expect(hits.filter((e) => wholeWord('love').test(e.gloss))).toHaveLength(22);
    });

    it('"sin" finds 14 glosses holding the whole word and no gloss fragment', async () => {
        const hits = await searchLexicon('sin');
        expect(hits.filter((e) => wholeWord('sin').test(e.gloss))).toHaveLength(14);
        // The rest are transliterations starting "sin" (Sina, sinapi ...), never "sincerely" and the like
        const translitStart = (e: LexiconEntry) => /(?<![\p{L}\p{N}])sin/u.test(e.transliteration.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
        expect(hits.filter((e) => !wholeWord('sin').test(e.gloss) && !translitStart(e)).map((e) => `${e.id} ${e.gloss}`)).toEqual([]);
    });

    it('"agap" finds G25, G26 and G27', async () => {
        expect((await searchLexicon('agap')).map((e) => e.id)).toEqual(expect.arrayContaining(['G25', 'G26', 'G27']));
    });

    it('"אהב" finds H157', async () => {
        expect((await searchLexicon('אהב')).map((e) => e.id)).toContain('H157');
    });
});
