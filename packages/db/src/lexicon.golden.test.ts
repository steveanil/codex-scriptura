/**
 * Golden lexicon lookups (issue #516): Word Study's "original-language
 * words" come from searchLexicon, so these pin what it finds in the real
 * lexicon. They read data/processed/lexicon-*.json, which is gitignored, and
 * skip cleanly where the pipeline has not run, as the pipeline's golden
 * tests do. With GOLDEN_REQUIRE_DATA set, a missing lexicon fails instead.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { LexiconEntry } from '@codex-scriptura/core';
import { db } from './database';
import { searchLexicon } from './lexicon';

const files = ['lexicon-greek.json', 'lexicon-hebrew.json'].map((f) => path.resolve(import.meta.dirname, '../../../data/processed', f));
const available = files.every((f) => fs.existsSync(f));

it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('the lexicon was written by the pipeline', () => expect(available, files.join(', ')).toBe(true));

describe.runIf(available)('golden lexicon lookups', () => {
    beforeAll(async () => {
        const entries = files.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf-8')) as LexiconEntry[]);
        await db.lexicon.bulkPut(entries);
    }, 60_000);

    const ids = async (query: string) => (await searchLexicon(query)).map((e) => e.id);
    const wholeWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu');

    it('"love" finds its 22 glosses and not G1266 (cloven)', async () => {
        const hits = await searchLexicon('love');
        expect(hits).toHaveLength(22);
        expect(hits.map((e) => e.id)).not.toContain('G1266');
        expect(hits.filter((e) => !wholeWord('love').test(e.gloss))).toEqual([]);
    });

    it('"sin" finds its 14 glosses and no transliteration (Sina, sinapi)', async () => {
        const hits = await searchLexicon('sin');
        expect(hits).toHaveLength(14);
        expect(hits.filter((e) => !wholeWord('sin').test(e.gloss)).map((e) => `${e.id} ${e.gloss}`)).toEqual([]);
    });

    it('"man" finds 73 entries and "mercy" 7', async () => {
        expect(await ids('man')).toHaveLength(73);
        expect(await ids('mercy')).toHaveLength(7);
    });

    it('transliterations typed in Latin letters', async () => {
        expect(await ids('agap')).toEqual(['G25', 'G26', 'G27']);
        expect(await ids('logos')).toEqual(['G3056']);
    });

    it('lemmas typed in their own script', async () => {
        expect(await ids('αγαπ')).toEqual(['G25', 'G26', 'G27']);
        expect(await ids('אהב')).toEqual(['H157', 'H158', 'H160']);
    });

    it('a lemma typed in its own script is found even where a gloss cites it', async () => {
        expect(await ids('ἔχω')).toContain('G2192');
        expect(await ids('ἄρχω')).toContain('G757');
        expect(await ids('עוף')).toContain('H5776');
    });

    it('final letters typed in their usual form', async () => {
        expect(await ids('λογοσ')).toEqual(['G3056']);
        expect(await ids('θεοσ')).toContain('G2316');
        expect(await ids('שלומ')).toContain('H7965');
    });
});
