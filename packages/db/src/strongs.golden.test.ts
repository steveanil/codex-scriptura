/**
 * Golden word-study counts on the real KJV alignment (issue #517), and what
 * a Strong's search shows in every tagged translation (issue #576). The KJV
 * is the only translation with multi-number spans: the article G3588 rides
 * on most of them, and the rest are compounds like "twelve" (H8147 H6240).
 *
 * Reads the pipeline's processed output and skips where there is none, like
 * the golden tests in packages/data-pipeline; GOLDEN_REQUIRE_DATA makes an
 * absent file fail instead.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { WORD_PATTERN, countsOccurrences, strongsIndexDatasetId, type ConcordanceSearchResult, type VerseRecord } from '@codex-scriptura/core';
import { DATASETS } from '../../data-pipeline/src/core/dataset-registry';
import { db } from './database';
import { lemmaGroupSearch, originalBehind, strongsSearch } from './strongs';

const filePath = path.resolve(import.meta.dirname, '../../../data/processed/kjv-verses.json');
const available = fs.existsSync(filePath);

it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('kjv-verses.json was written by the pipeline', () => expect(available, filePath).toBe(true));

describe.runIf(available)('golden word study - KJV', () => {
    const words = { love: /\blove\b/gi, twelve: /\btwelve\b/gi, the: /\bthe\b/gi };
    const ids: Record<keyof typeof words, string[]> = { love: [], twelve: [], the: [] };

    beforeAll(async () => {
        type Raw = { book: string; chapter: number; verse: number; osisId: string; text: string; lemmas?: string; align?: string };
        const raw: Raw[] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const records: VerseRecord[] = [];
        for (const v of raw) {
            const id = `KJV.${v.osisId}`;
            let wanted = false;
            for (const [word, re] of Object.entries(words) as [keyof typeof words, RegExp][]) {
                // "the" only over John, to keep the load small
                if (word === 'the' && v.book !== 'John') continue;
                if (new RegExp(re.source, re.flags).test(v.text)) {
                    ids[word].push(id);
                    wanted = true;
                }
            }
            if (wanted) records.push({ id, translationId: 'KJV', book: v.book, chapter: v.chapter, verse: v.verse, osisId: v.osisId, text: v.text, lemmas: v.lemmas, align: v.align });
        }
        await db.verses.bulkPut(records);
        ids.love.sort();
        ids.twelve.sort();
        ids.the.sort();
    });

    it('"love" is credited to its content words only, never to the article', async () => {
        const r = await lemmaGroupSearch(ids.love, words.love);
        expect(r.totalHits).toBe(365);
        expect(r.groups.some(g => g.strongsId === 'G3588')).toBe(false);
        expect(r.groups.reduce((s, g) => s + g.hitCount, 0)).toBe(365);
        expect(r.sharedHits).toBe(0);
    });

    it('"twelve" is shared by its compound numbers and the sums reconcile', async () => {
        const r = await lemmaGroupSearch(ids.twelve, words.twelve);
        expect(r.totalHits).toBe(210);
        expect(r.sharedHits).toBe(109);
        // Every shared "twelve" carries exactly two content numbers, so each adds one credit.
        expect(r.groups.reduce((s, g) => s + g.hitCount, 0)).toBe(r.totalHits + r.sharedHits);
        expect(r.groups.find(g => g.strongsId === 'H8147')?.hitCount).toBe(106);
        expect(r.groups.find(g => g.strongsId === 'H6240')?.hitCount).toBe(106);
    });

    it('the comparison names an original that the word study credits the word to', async () => {
        for (const word of ['love', 'twelve', 'the'] as const) {
            const { groups } = await lemmaGroupSearch(ids[word], words[word], 'word');
            const credited = new Set(groups.flatMap((g) => g.results.map((r) => `${r.verse.id} ${g.strongsId}`)));
            const named = (await db.verses.bulkGet(ids[word])).flatMap((v) => [...v!.text.matchAll(words[word])]
                .flatMap((m) => originalBehind(v!, m.index, m.index + m[0].length, 'word') ?? []).map((id) => `${v!.id} ${id}`));
            expect(named.length, word).toBeGreaterThan(150);
            expect(named.filter((n) => !credited.has(n)), word).toEqual([]);
        }
    });

    /** Words clicked in the comparison, and the original named for them: the article where the words stand for it, none where no main word was clicked. */
    const CLICKED: [string, string, string | undefined][] = [
        ['Acts.27.34', 'the head', 'G2776'], ['1John.5.3', 'the love of', 'G26'], ['1Cor.11.16', 'the churches of God.', 'G1577'], ['Acts.8.3', 'church,', 'G1577'], ['Gen.1.1', 'created', 'H1254'],
        ['Matt.5.44', 'them that', 'G3588'], ['John.11.30', 'that place', 'G5117'], ['Luke.3.33', 'which was', 'G3588'], ['Luke.20.25', 'which be', 'G3588'], ['Luke.20.25', 'which be God’s.', 'G2316'],
        ['Col.1.2', 'which are', 'G3588'], ['John.8.44', 'own:', 'G2398'], ['Acts.9.2', 'this way', 'G3598'], ['Acts.9.2', 'this', 'G3588'], ['John.11.3', 'his sisters', 'G79'], ['John.11.3', 'his', 'G3588'],
        ['Prov.10.26', 'send', 'H7971'], ['Gen.4.3', 'Cain', 'H7014'], ['Gen.8.21', 'imagination', 'H3336'], ['Gen.1.1', 'the', undefined], ['Prov.10.26', 'them that', undefined], ['Gen.4.3', 'pass', undefined],
        ['1Cor.7.32', 'belong', undefined], ['Acts.21.8', 'company', undefined], ['John.14.11', 'very', undefined], ['1Thess.5.9', 'hath', undefined], ['1Thess.5.9', 'appointed', 'G5087'],
        ['Heb.1.3', 'person', 'G5287'], ['Luke.9.38', 'company', 'G3793'], ['Rev.7.12', 'might', 'G2479'],
    ];
    it('the comparison names a main word\'s own original, the article for the words that render it, and nothing for the rest', () => {
        const text = new Map((JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { osisId: string; text: string; align?: string }[]).map((v) => [v.osisId, v]));
        const named = CLICKED.map(([osisId, words]) => {
            const v = text.get(osisId)!;
            const start = v.text.lastIndexOf(words);
            return [osisId, start < 0 ? 'not in the verse' : words, originalBehind(v, start, start + words.length, 'word')];
        });
        expect(named).toEqual(CLICKED);
    });

    it('"the" in John goes to the article where it renders it, alongside a content word or alone', async () => {
        const r = await lemmaGroupSearch(ids.the, words.the);
        expect(r.totalHits).toBe(1039);
        // No occurrence of "the" in John is shared, so there are no extra credits.
        expect(r.groups.reduce((s, g) => s + g.hitCount, 0) - r.totalHits).toBe(0);
        expect(r.sharedHits).toBe(0);
        expect(r.groups.find(g => g.strongsId === 'G3588')?.hitCount).toBe(718);
    });
});

describe.runIf(available)('golden word study - a phrase with the article', () => {
    // The KJV puts "the Word" on one span (G3588 G3056); the DBY gives "the" a span of its own.
    const phrase = /\bthe Word\b/gi;
    const ids: Record<'KJV' | 'DBY', string[]> = { KJV: [], DBY: [] };

    beforeAll(async () => {
        type Raw = { book: string; chapter: number; verse: number; osisId: string; text: string; lemmas?: string; align?: string };
        const records: VerseRecord[] = [];
        for (const tid of ['KJV', 'DBY'] as const) {
            const raw: Raw[] = JSON.parse(fs.readFileSync(filePath.replace('kjv-verses', `${tid.toLowerCase()}-verses`), 'utf-8'));
            for (const v of raw) {
                if (!new RegExp(phrase.source, phrase.flags).test(v.text)) continue;
                const id = `${tid}.${v.osisId}`;
                ids[tid].push(id);
                records.push({ id, translationId: tid, book: v.book, chapter: v.chapter, verse: v.verse, osisId: v.osisId, text: v.text, lemmas: v.lemmas, align: v.align });
            }
            ids[tid].sort();
        }
        await db.verses.bulkPut(records);
    });

    it('John 1:1 credits each "the Word" to the article and the noun, whichever way the spans fall', async () => {
        for (const tid of ['KJV', 'DBY'] as const) {
            const r = await lemmaGroupSearch([`${tid}.John.1.1`], phrase);
            const credits = Object.fromEntries(r.groups.map(g => [g.strongsId, g.hitCount]));
            expect(credits, tid).toEqual({ G3588: 3, G3056: 3 });
            expect([r.totalHits, r.sharedHits], tid).toEqual([3, 3]);
        }
    });

    it('"the Word" keeps the article it renders across the KJV', async () => {
        const r = await lemmaGroupSearch(ids.KJV, phrase);
        expect(r.totalHits).toBe(486);
        expect(r.groups.find(g => g.strongsId === 'G3588')?.hitCount).toBe(116);
        expect(r.groups.find(g => g.strongsId === 'G3056')?.hitCount).toBe(130);
        expect(r.sharedHits).toBe(116);
    });
});

/**
 * What a Strong's search shows for a foundational number, in every
 * translation the registry ships as tagged (issue #576): a count of
 * occurrences only where it can be trusted, and marks only on words that
 * render the number.
 */

/**
 * `occurs` is how often the number stands in the originals, counted on
 * 2026-12-22 in the sources the WEB's numbers are derived from: morphhb for
 * the OT (the written text, without the qere notes) and the Byzantine text
 * for the NT. `renders` are the English words that mean it.
 */
const FOUNDATIONAL: { id: string; occurs: number; renders: RegExp }[] = [
    { id: 'H430', occurs: 2598, renders: /\b(?:gods?|elohim)\b/ },
    { id: 'H776', occurs: 2504, renders: /\b(?:earth|lands?|ground|country|countries)\b/ },
    { id: 'H3068', occurs: 6521, renders: /\b(?:lord|jehovah|god)\b/ },
    { id: 'H1121', occurs: 4931, renders: /\b(?:sons?|child|children|old|young)\b/ },
    { id: 'H4428', occurs: 2522, renders: /\b(?:kings?|royal)\b/ },
    { id: 'G2316', occurs: 1339, renders: /\bgods?\b/ },
    { id: 'G5547', occurs: 563, renders: /\bchrist\b/ },
    { id: 'G26', occurs: 116, renders: /\b(?:love|charity)\b/ },
];
/**
 * Shown occurrences over the originals'. Measured 2026-12-22: KJV 0.99 to
 * 1.02; DBY, were it counted, 1.10 (G5547) to 4.70 (H1121), with H430 at
 * 2.55; the WEB, whose verses carry a number once, 0.74 to 0.93.
 */
const COUNT_RATIO = { min: 0.95, max: 1.05 };
/** Share of the marked words that render the number. Lowest measured: KJV 96.2, DBY 96.1; with every DBY span marked, 20.0. */
const MIN_RENDERING_SHARE = 0.9;

/**
 * Numbers whose own English is a small word, for a translation tagged per
 * word type (issue #576): the word list alone cannot judge them. `marks` is
 * what must be marked, in at least `share` of the verses, or null where
 * nothing may be. Measured on the DBY 2026-12-23: G2307 98%, G2398 97%,
 * H6213 87%; without the pairs of word and number 0%, 0% and 49%.
 */
const SMALL_WORDS: { id: string; marks: RegExp | null; share?: number; holds: string }[] = [
    { id: 'G2307', marks: /^will$/, share: 0.9, holds: '"will" stays marked where it is the noun, as in "thy will be done"' },
    { id: 'G2398', marks: /^own$/, share: 0.9, holds: '"own" stays marked for idios, "his own"' },
    { id: 'H6213', marks: /^(?:do|does|did|done|doing|mak(?:e|es|ing)|made)$/, share: 0.8, holds: '"do" and "did" stay marked for asah, beside "done" and "made"' },
    { id: 'H8033', marks: null, holds: '"there" is a function word itself, so its neighbours ("left", "among", "place") are not marked for it' },
    { id: 'G1510', marks: null, holds: '"to be" is one too: "good" in "be of good courage" is not its rendering' },
    { id: 'G2192', marks: null, holds: '"to have" is one too: every "have" of a verse carries it, the "have" of "I have overcome" as well' },
    { id: 'G1519', marks: null, holds: '"into" is one too: "up" in "delivered up to prison" is not its rendering' },
];

const tagged = DATASETS.flatMap((d) => (d.translation?.strongs ? [{ meta: d.translation, file: path.join(path.dirname(filePath), d.file) }] : []));

describe.each(tagged)("golden Strong's search - $meta.id", ({ meta, file }) => {
    const here = fs.existsSync(file);
    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)(`${path.basename(file)} was written by the pipeline`, () => expect(here, file).toBe(true));

    describe.runIf(here)('foundational numbers', () => {
        const found = new Map<string, ConcordanceSearchResult[]>();

        beforeAll(async () => {
            type Raw = { book: string; chapter: number; verse: number; osisId: string; text: string; lemmas?: string; align?: string };
            const ids = [...FOUNDATIONAL, ...SMALL_WORDS].map(({ id }) => id);
            const postings = new Map(ids.map((id) => [id, [] as string[]]));
            const records: VerseRecord[] = [];
            for (const v of JSON.parse(fs.readFileSync(file, 'utf-8')) as Raw[]) {
                const wanted = (v.lemmas ?? '').split(' ').filter((id) => postings.has(id));
                if (wanted.length === 0) continue;
                for (const id of wanted) postings.get(id)!.push(v.osisId);
                records.push({ id: `${meta.id}.${v.osisId}`, translationId: meta.id, book: v.book, chapter: v.chapter, verse: v.verse, osisId: v.osisId, text: v.text, lemmas: v.lemmas, align: v.align });
            }
            await db.verses.bulkPut(records);
            await db.strongsPostings.bulkPut([...postings].map(([strongsId, osisIds]) => ({ translationId: meta.id, strongsId, osisIds })));
            await db.datasets.put({ id: strongsIndexDatasetId(meta.id), version: 'g', contentHash: 'g', installedAt: 0, recordCount: postings.size });
            for (const id of ids) found.set(id, await strongsSearch(meta.id, id, 'all', meta.strongsTagging));
        }, 60_000);

        it('finds each of them', () => {
            expect(FOUNDATIONAL.filter(({ id }) => found.get(id)!.length === 0).map(({ id }) => id)).toEqual([]);
        });

        if (countsOccurrences(meta.strongsTagging)) it('shows about as many occurrences as the originals have', () => {
            const off = FOUNDATIONAL
                .map(({ id, occurs }) => ({ id, occurs, shown: found.get(id)!.reduce((sum, r) => sum + (r.hitCount ?? 0), 0) }))
                .filter(({ occurs, shown }) => shown / occurs < COUNT_RATIO.min || shown / occurs > COUNT_RATIO.max)
                .map(({ id, occurs, shown }) => `${id}: ${shown} shown, ${occurs} in the original (${(shown / occurs).toFixed(2)})`);
            expect(off).toEqual([]);
        });
        else it('shows no count of occurrences', () => {
            expect(FOUNDATIONAL.filter(({ id }) => found.get(id)!.some((r) => r.hitCount !== null)).map(({ id }) => id)).toEqual([]);
        });

        if (meta.aligned) it('marks only words that render the number', () => {
            const off = FOUNDATIONAL.flatMap(({ id, renders }) => {
                const marks = found.get(id)!.flatMap((r) => r.matches);
                const all = marks.reduce((sum, m) => sum + m.count, 0);
                const right = marks.reduce((sum, m) => sum + (renders.test(m.surface) ? m.count : 0), 0);
                return all > 0 && right / all >= MIN_RENDERING_SHARE ? [] : [`${id}: ${right} of ${all} marks`];
            });
            expect(off).toEqual([]);
        });

        if (meta.strongsTagging === 'word-type') it.each(SMALL_WORDS)('$id: $holds', async ({ id, marks, share = 1 }) => {
            const results = found.get(id)!;
            const marked = results.filter((r) => r.matches.length > 0);
            expect(results.length).toBeGreaterThan(50);
            if (marks === null) {
                expect(marked.map((r) => r.verse.osisId).slice(0, 5)).toEqual([]);
                // Nor does a study of the English words credit one of them to it
                const { groups } = await lemmaGroupSearch(results.map((r) => r.verse.id), WORD_PATTERN, meta.strongsTagging);
                expect(groups.find((g) => g.strongsId === id)?.surfaces.slice(0, 5) ?? []).toEqual([]);
            } else expect(results.filter((r) => r.matches.some((m) => marks.test(m.surface))).length / results.length).toBeGreaterThanOrEqual(share);
        });
    });
});
