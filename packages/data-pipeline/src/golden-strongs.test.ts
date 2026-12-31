/**
 * Golden semantic tests of Strong's tagging (issue #562): does every
 * translation the registry ships as tagged or word-aligned carry the right
 * numbers? They read data/processed (and static/data/manifest.json), skip
 * where the pipeline has not run, and fail on a missing file when
 * GOLDEN_REQUIRE_DATA is set. No translation is exempt: each check runs over
 * whatever the registry says ships.
 *
 * Every threshold sits between figures measured on 2026-12-21 with these
 * same functions: the sound translations (KJV, DBY, WEB) and the ASV and BSB
 * as shipped before #562 (eBible's tagging, which has no number below 1000).
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strongsIndexDatasetId, type DatasetManifest, type StrongsPosting } from '@codex-scriptura/core';
import { dataDir, staticDataDir } from './core/paths.js';
import { DATASETS } from './core/dataset-registry.js';
import { GOLDEN_DATA_REQUIRED } from './core/golden.js';
import { anchorShare, lemmaRecall, lemmaSets, shareBelow1000, uniformRepeats, wrongLanguage, type Anchor, type TaggedVerse } from './core/strongs-quality.js';

const processed = path.join(dataDir, 'processed');
const translations = DATASETS.flatMap((d) => (d.translation ? [{ meta: d.translation, file: path.join(processed, d.file) }] : []));
const load = (file: string): TaggedVerse[] => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : []);

// The reference for verse-level checks is the WEB's lemmas: they are not
// eBible's tagging but derived from the original-language texts themselves
// (OSHB morphhb and the Byzantine Majority Text, issue #134) and mapped onto
// English versification, so they are the originals' own lemma sets. The KJV
// is judged against them like every other translation. No translation is
// its own judge, so the WEB itself is judged against the KJV's lemma sets.
// The NT reference is the Byzantine text: a critical-text translation (ASV,
// BSB, DBY) legitimately lacks some of its words, one reason the bar is
// below the sound figures.
const REFERENCE = translations.find((t) => t.meta.id === 'WEB');
const REFERENCE_FOR_REFERENCE = translations.find((t) => t.meta.id === 'KJV');

/**
 * Foundational lemmas: God, earth and "said" in the OT; autos, love and
 * king in the NT. Share of the reference verses holding one that the
 * translation's verse also carries. Measured 2026-12-21: KJV 99.1-100,
 * DBY 90.1-98.1, WEB against the KJV 98.1-100 (H430 99.8, H776 100, H559
 * 100, G846 99.6, G26 99.1, G935 98.1); ASV and BSB 0.0 on every one. The
 * bar sits between the lowest sound figure (DBY H430, 90.1) and the
 * defect (0.0).
 */
const FOUNDATIONAL = ['H430', 'H776', 'H559', 'G846', 'G26', 'G935'];
const MIN_FOUNDATIONAL_RECALL = 0.8;

/**
 * Share of verse-level tokens numbered below 1000, per testament. Measured
 * (OT / NT): KJV 16.4 / 13.7, DBY 21.9 / 13.9, WEB 21.3 / 13.7; ASV and BSB
 * 0.0 / 0.0.
 */
const MIN_SHARE_BELOW_1000 = 0.05;

/**
 * English words and the lexicon's numbers for them; a span holding the word
 * should carry one. Measured (share of spans): God OT KJV 98.9 (2,718
 * spans), DBY 95.6 (2,478), ASV 0.0 (1,739), BSB 0.0 (1,709); earth OT KJV
 * 99.7 (795), DBY 99.3 (678), ASV 13.6 (199), BSB 9.7 (176); king NT KJV
 * 98.9 (89), DBY 100.0 (86), ASV 0.0 (84), BSB 0.0 (87). Fewer than
 * MIN_ANCHOR_SPANS spans fails rather than passing on too little evidence.
 */
const ANCHORS: Anchor[] = [
    { word: 'God', testament: 'OT', expected: ['H430', 'H410', 'H433', 'H426'], caseSensitive: true },
    { word: 'earth', testament: 'OT', expected: ['H776', 'H127', 'H772', 'H778', 'H6083'] },
    { word: 'king', testament: 'NT', expected: ['G935', 'G936'] },
];
const MIN_ANCHOR_SHARE = 0.8;
const MIN_ANCHOR_SPANS = 50;

/**
 * Share of the words tagged more than once in a verse that carry the same
 * numbers every time (issue #576). Measured 2026-12-22: DBY 100% of 100,622,
 * KJV 83.6% of 12,906. Above the line the tagging is per word type.
 */
const PER_WORD_TYPE_UNIFORMITY = 0.95;

for (const { meta, file } of translations) {
    const available = fs.existsSync(file);
    it.runIf(GOLDEN_DATA_REQUIRED)(`${path.basename(file)} was written by the pipeline`, () => expect(available, file).toBe(true));

    describe.runIf(available)(`Strong's tagging - ${meta.id}`, () => {
        const verses = load(available ? file : '');

        it('carries Strong\'s numbers and alignment exactly as the registry ships it', () => {
            const withLemmas = verses.filter((v) => v.lemmas).length;
            const withAlign = verses.filter((v) => v.align).length;
            expect({ lemmas: withLemmas > 0, align: withAlign > 0 }).toEqual({ lemmas: !!meta.strongs, align: !!meta.aligned });
        });

        if (meta.strongs) describe('verse-level numbers', () => {
            const judge = meta.id === REFERENCE?.meta.id ? REFERENCE_FOR_REFERENCE : REFERENCE;
            const reference = judge && fs.existsSync(judge.file) ? lemmaSets(load(judge.file)) : null;

            it.runIf(GOLDEN_DATA_REQUIRED || reference !== null)('carries the foundational lemmas the original verses have', () => {
                expect(reference, `the ${judge?.meta.id} reference corpus`).not.toBeNull();
                const low = FOUNDATIONAL
                    .map((id) => ({ id, ...lemmaRecall(verses, reference!, id) }))
                    .filter((r) => r.share < MIN_FOUNDATIONAL_RECALL)
                    .map((r) => `${r.id}: ${r.carried} of ${r.expected} verses`);
                expect(low).toEqual([]);
            });

            it('numbers some of its words below 1000 in each testament', () => {
                const low = (['OT', 'NT'] as const)
                    .map((testament) => ({ testament, ...shareBelow1000(verses, testament) }))
                    .filter((r) => r.share < MIN_SHARE_BELOW_1000)
                    .map((r) => `${r.testament}: ${r.below} of ${r.tokens} tokens below 1000`);
                expect(low).toEqual([]);
            });

            // Measured 2026-12-22: no exception in KJV, DBY or WEB
            it('names only Hebrew numbers in the Old Testament and only Greek ones in the New', () => {
                expect(wrongLanguage(verses).slice(0, 10)).toEqual([]);
            });
        });

        if (meta.aligned) it('credits anchor words to their own originals', () => {
            const bad = ANCHORS
                .map((a) => ({ ...a, ...anchorShare(verses, a) }))
                .filter((r) => r.spans < MIN_ANCHOR_SPANS || r.share < MIN_ANCHOR_SHARE)
                .map((r) => `"${r.word}" (${r.testament}): ${r.carrying} of ${r.spans} spans carry an expected number`);
            expect(bad).toEqual([]);
        });

        // What may be counted and marked follows from it; how often a number is shown is in packages/db/src/strongs.golden.test.ts
        if (meta.aligned) it('was tagged the way the registry says', () => {
            const { repeated, share } = uniformRepeats(verses);
            expect(repeated).toBeGreaterThan(1000);
            expect({ share, tagging: share > PER_WORD_TYPE_UNIFORMITY ? 'word-type' : 'word' }).toEqual({ share, tagging: meta.strongsTagging });
        });
    });
}

/**
 * Issue #599: a number found in under two thirds of the original's verses is
 * shipped with the original's count, so that the search does not call it "26
 * occurrences" (H3605 in the KJV, 24 verses of 4,241). Over every number in
 * 20 or more verses. The ones listed are left out because the translation
 * has the word under another number, read by hand 2026-12-23, and with it
 * reaches two thirds: Hezekiah H3169, "behold" G3708, "Egyptian" H4714, "meet"
 * H7125; "immediately" G2117, "holy" G2413, "ruled" G757, "first" G4413,
 * "eat" G2068, "touched" G681.
 */
const UNDER_ANOTHER_NUMBER: Record<string, string[]> = {
    KJV: ['G2396', 'H2396', 'H4713', 'H7122'],
    DBY: ['G680', 'G756', 'G2112', 'G2411', 'G4412', 'G5315'],
};
// Counted as occurrences in a translation tagged per word, today and after any change to this rule
const WELL_TAGGED = ['H430', 'H776', 'H3068', 'H7225', 'G26'];
const original = REFERENCE ? load(REFERENCE.file) : [];

describe.runIf(original.length > 0 || GOLDEN_DATA_REQUIRED)('the shipped indexes say where a tagging falls far short of the original', () => {
    it.each(translations.filter((t) => t.meta.strongs && t !== REFERENCE).map((t) => [t.meta.id, t.meta.strongsTagging]))('%s', (id, tagging) => {
        const file = path.join(processed, `strongs-index-${id.toLowerCase()}.json`);
        const index = new Map((load(file) as unknown as StrongsPosting[]).map((p) => [p.strongsId, p]));
        expect(index.size, file).toBeGreaterThan(5000);
        const held = new Set(load(translations.find((t) => t.meta.id === id)!.file).map((v) => v.osisId));
        const verses = new Map<string, { all: number; held: number }>();
        for (const v of original) for (const number of new Set((v.lemmas ?? '').split(' ').filter(Boolean))) {
            const n = verses.get(number) ?? { all: 0, held: 0 };
            verses.set(number, { all: n.all + 1, held: n.held + (held.has(v.osisId) ? 1 : 0) });
        }
        const common = [...verses].filter(([, n]) => n.held >= 20);
        expect(common.length).toBeGreaterThan(2000);
        const short = common.filter(([number, n]) => (index.get(number)?.osisIds.length ?? 0) / n.held < 2 / 3);
        const unsaid = short.filter(([number, n]) => index.get(number)?.inOriginal !== n.all).map(([number]) => number);
        expect(unsaid.sort()).toEqual([...UNDER_ANOTHER_NUMBER[id]].sort());
        const shortIds = new Set(short.map(([number]) => number));
        expect(common.filter(([number]) => !shortIds.has(number) && index.get(number)?.inOriginal).map(([number]) => number)).toEqual([]);
        if (tagging === 'word') expect(WELL_TAGGED.filter((number) => index.get(number)?.inOriginal)).toEqual([]);
    });
});

const manifestPath = path.join(staticDataDir, 'manifest.json');
const manifestAvailable = fs.existsSync(manifestPath);
describe.runIf(manifestAvailable || GOLDEN_DATA_REQUIRED)('the deploy manifest offers Strong\'s data as the registry ships it', () => {
    it('lists a Strong\'s index for every tagged translation and for no other, with the registry\'s flags', () => {
        expect(manifestAvailable, manifestPath).toBe(true);
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as DatasetManifest;
        const shipped = manifest.datasets.flatMap((d) => (d.translation ? [d.translation] : []));
        const indexes = manifest.datasets.filter((d) => d.id.startsWith('strongs-index:')).map((d) => d.id).sort();
        expect(indexes).toEqual(shipped.filter((t) => t.strongs).map((t) => strongsIndexDatasetId(t.id)).sort());
        const flags = (t: { id: string; strongs?: boolean; aligned?: boolean; strongsTagging?: string; strongsWithdrawn?: boolean }) => ({ id: t.id, strongs: !!t.strongs, aligned: !!t.aligned, tagging: t.strongsTagging ?? null, withdrawn: !!t.strongsWithdrawn });
        const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
        expect(shipped.map(flags).sort(byId)).toEqual(translations.map((t) => flags(t.meta)).sort(byId));
    });
});
