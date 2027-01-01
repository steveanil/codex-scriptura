/**
 * Golden lexicon lookups (issue #516): Word Study's "original-language
 * words" come from searchLexicon, so these pin what it finds in the real
 * lexicon. They read data/processed/lexicon-*.json, which is gitignored, and
 * skip cleanly where the pipeline has not run, as the pipeline's golden
 * tests do. With GOLDEN_REQUIRE_DATA set, a missing lexicon fails instead.
 *
 * The words of issue #565 at the end were chosen, with the entry each one
 * should list, before the looser comparison was written; the marked lines
 * were added after it.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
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

    it('a lemma equal to the query is shown before longer lemmas starting with it', async () => {
        // Each of these fell past the eight Word Study shows while the order was table order
        for (const [query, id] of [['εἰ', 'G1499'], ['μὴ', 'G3378'], ['מֶלֶך', 'H5419']]) {
            expect((await ids(query)).slice(0, 8), query).toContain(id);
        }
        expect((await ids('בית'))[0]).toBe('H1004');
        expect((await ids('ab')).slice(0, 8)).toContain('H1');
    });

    it('a whole name typed out comes first', async () => {
        for (const id of ['H358', 'H1016', 'H1177', 'H1485', 'H4810', 'H64', 'H1135']) {
            const lemma = (await db.lexicon.get(id))!.lemma;
            expect((await ids(lemma))[0], `${id} ${lemma}`).toBe(id);
        }
    });

    it('a lemma is split into words at any mark, not only at spaces', async () => {
        // εἰ δὲ μή(γε): "γε" sat inside the form "μή(γε)"
        expect(await ids('γε')).toContain('G1490');
        // Stored as בֵּיתּ ־ דָּגוֹן, typed with a bare maqqef
        expect((await ids('בית־דגון'))[0]).toBe('H1016');
    });

    // Word Study (WordStudyResults.svelte) passes buildWordPattern(q, includeVariants);
    // in exact mode that is this ASCII \b...\b regex, which never matches Greek or Hebrew.
    const app = async (q: string) => (await searchLexicon(q, { gloss: new RegExp(`\\b${q}\\b`, 'gi') })).map((e) => e.id);

    it('called the way Word Study calls it: an English word gives what the default rule gives', async () => {
        expect(await app('love')).toEqual(await ids('love'));
        expect(await app('love')).toHaveLength(22);
    });

    it('called the way Word Study calls it: a Greek and a Hebrew word lead with their own entry', async () => {
        expect((await app('ἔχω'))[0]).toBe('G2192');
        expect((await app('אָהַב')).slice(0, 2)).toEqual(['H157', 'H158']);
    });

    describe('words as people type them (issue #565)', () => {
        beforeAll(async () => {
            // The stand-in for IndexedDB needs a third of a second per scan, and there are eighty here
            const all = await db.lexicon.toArray();
            vi.spyOn(db.lexicon, 'each').mockImplementation(((visit: (entry: LexiconEntry) => void) => Promise.resolve(all.forEach((e) => visit(e)))) as typeof db.lexicon.each);
        });
        afterAll(() => vi.restoreAllMocks());

        // What Word Study shows for a query: eight entries as typed, then eight in another spelling
        const shown = async (q: string) => {
            const hits = await searchLexicon(q, { gloss: new RegExp(`\\b${q}\\b`, 'gi'), otherSpellings: true });
            const asTyped = hits.filter((e) => !e.otherSpelling).slice(0, 8).map((e) => e.id);
            const respelled = hits.filter((e) => e.otherSpelling && !asTyped.includes(e.id)).slice(0, 8).map((e) => e.id);
            return { asTyped, respelled };
        };
        // [typed, entry]; found as typed, or only in another spelling
        const AS_TYPED = {
            'Hebrew script': [
                ['שלום', 'H7965'], ['רוח', 'H7307'], ['חסד', 'H2617'], ['תורה', 'H8451'], ['ברית', 'H1285'], ['נביא', 'H5030'], ['משיח', 'H4899'],
                ['קדוש', 'H6918'], ['כבוד', 'H3519'], ['ירושלם', 'H3389'], ['ישועה', 'H3444'], ['עולם', 'H5769'],
            ],
            'Greek script': [['κυριος', 'G2962'], ['λόγος', 'G3056'], ['χαρις', 'G5485'], ['Ἰησοῦς', 'G2424'], ['εκκλησια', 'G1577']],
            'Latin letters': [
                ['nephesh', 'H5315'], ['kohen', 'H3548'], ['shabbat', 'H7676'], ['mishpat', 'H4941'], ['agape', 'G26'], ['pneuma', 'G4151'],
                ['charis', 'G5485'], ['Iesous', 'G2424'], ['huios', 'G5207'], ['koinonia', 'G2842'],
                // Added later: a son, a tent and a new moon, each also the name of somebody
                ['ben', 'H1121'], ['ohel', 'H168'], ['chodesh', 'H2320'],
            ],
        };
        const RESPELLED = {
            'Hebrew script': [
                ['אלהים', 'H430'], ['יהוה', 'H3068'], ['אהרן', 'H175'], ['יהושע', 'H3091'],
                // Added later: typed this way, these led to other entries only
                ['משה', 'H4872'], ['שלמה', 'H8010'], ['לא', 'H3808'], ['כל', 'H3605'], ['קדש', 'H6944'], ['עון', 'H5771'],
            ],
            'Hebrew in Latin letters': [
                ['elohim', 'H430'], ['yahweh', 'H3068'], ['yhwh', 'H3068'], ['shalom', 'H7965'], ['ruach', 'H7307'], ['hesed', 'H2617'], ['torah', 'H8451'],
                ['adonai', 'H136'], ['mashiach', 'H4899'], ['kadosh', 'H6918'], ['tzedakah', 'H6666'], ['berit', 'H1285'], ['emunah', 'H530'],
                ['kavod', 'H3519'], ['olam', 'H5769'], ['navi', 'H5030'],
                // Added later; the last three stand in the gloss of a name ("Chesed, an Israelite")
                ['sheol', 'H7585'], ['yerushalayim', 'H3389'], ['chesed', 'H2617'], ['berith', 'H1285'], ['kerub', 'H3742'],
            ],
            'Greek in Latin letters': [
                ['kurios', 'G2962'], ['psuche', 'G5590'], ['ecclesia', 'G1577'], ['dikaiosune', 'G1343'], ['euaggelion', 'G2098'], ['aggelos', 'G32'],
            ],
        };

        it.each(Object.entries(AS_TYPED))('%s: a word the lexicon spells the same way is listed as typed', async (_, words) => {
            for (const [typed, id] of words) expect((await shown(typed)).asTyped, typed).toContain(id);
        }, 60_000);

        it.each(Object.entries(RESPELLED))('%s: a word the lexicon spells another way is listed among the other spellings', async (_, words) => {
            for (const [typed, id] of words) {
                const { asTyped, respelled } = await shown(typed);
                expect(respelled, typed).toContain(id);
                expect(asTyped, typed).not.toContain(id);
            }
        }, 60_000);

        it("a Greek name printed another way in today's editions is still not found", async () => {
            // The source has only Δαβίδ and Μωσεύς, and no rule of spelling leads there from these
            for (const typed of ['Δαυίδ', 'Μωυσης']) expect(await shown(typed), typed).toEqual({ asTyped: [], respelled: [] });
        });

        it('an English word gives what it gave before, and no other spellings', async () => {
            const words = 'love sin man mercy son grace faith peace word spirit heart holy righteous light fear father church repent covenant sacrifice glory salvation kingdom soul beloved lovely loved God Lord king law life death truth hope blood water servant prophet priest';
            for (const word of words.split(' ')) {
                const gloss = new RegExp(`\\b${word}\\b`, 'gi');
                const withOthers = await searchLexicon(word, { gloss, otherSpellings: true });
                expect(withOthers, word).toEqual(await searchLexicon(word, { gloss }));
                expect(withOthers.length, word).toBeGreaterThan(0);
            }
        }, 60_000);

        it('a name does not bring words that only begin like it', async () => {
            // sinapi, mustard
            expect((await shown('sina')).asTyped).toEqual(['G4614']);
        });

        it('the looser comparison finds the word and few others', async () => {
            expect((await shown('ruach')).respelled).toEqual(['H7306', 'H7307', 'H7308']);
            expect((await shown('shalom')).respelled).toEqual(['H7965']);
            expect((await shown('אלהים')).respelled).toEqual(['H430']);
            expect((await shown('yahav')).respelled).toEqual(['H3051']);
            for (const typed of ['computer', 'trinity', 'רדיו']) expect(await shown(typed), typed).toEqual({ asTyped: [], respelled: [] });
        });
    });
});
