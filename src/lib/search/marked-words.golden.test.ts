/**
 * Every word a card marks, in every tagged translation the registry ships, held to the alignment (issue #631): a search
 * for a number marks the stretches that carry it and no other word, and a group of a word study marks the occurrences
 * it was given. The stretches are read from the data here, not by the code under test.
 *
 * Reads the pipeline's processed output and skips where there is none; GOLDEN_REQUIRE_DATA makes an absent file fail.
 */

import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { WORD_PATTERN, countsOccurrences, rendersNumber, type ConcordanceSearchResult, type VerseRecord } from '@codex-scriptura/core';
import { db, lemmaGroupSearch, strongsSearch } from '@codex-scriptura/db';
import { DATASETS } from '../../../packages/data-pipeline/src/core/dataset-registry';
import { buildWordPattern } from './config';
import { groupsByOriginal } from './capabilityNotes';
import { markRanges } from './highlight';

const processed = path.resolve(import.meta.dirname, '../../../data/processed');
const tagged = DATASETS.flatMap((d) => (d.translation?.strongs ? [{ meta: d.translation, file: path.join(processed, d.file) }] : []));

type Place = [number, number];
const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&amp;': '&' };

/** The characters a card marks, read back from its HTML, which has to hold the verse unchanged. */
function marked({ verse, ranges }: ConcordanceSearchResult): Place[] {
    const marks: Place[] = [];
    let text = '';
    for (const part of markRanges(verse.text, ranges).split(/(<\/?mark>)/)) {
        if (part === '<mark>') marks.push([text.length, text.length]);
        else if (part === '</mark>') marks[marks.length - 1][1] = text.length;
        else text += part.replace(/&(?:lt|gt|quot|amp);/g, (e) => ENTITIES[e]);
    }
    if (text !== verse.text) throw new Error(`${verse.id} is not shown as it stands`);
    return marks;
}

describe.each(tagged)('golden marks - $meta.id', ({ meta, file }) => {
    const here = fs.existsSync(file);
    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)(`${path.basename(file)} was written by the pipeline`, () => expect(here, file).toBe(true));

    describe.runIf(here)('over the whole text', () => {
        const verses = new Map<string, VerseRecord>();
        const postings = new Map<string, string[]>();
        const stretches = new Map<string, { at: Place; numbers: string[] }[]>();
        const carrying = (verse: VerseRecord, id: string) => stretches.get(verse.id)!.filter(({ at, numbers }) =>
            numbers.includes(id) && (countsOccurrences(meta.strongsTagging) || rendersNumber(verse.text.slice(...at), id)));

        beforeAll(() => {
            for (const v of JSON.parse(fs.readFileSync(file, 'utf-8')) as VerseRecord[]) {
                const verse = { ...v, id: `${meta.id}.${v.osisId}`, translationId: meta.id };
                verses.set(verse.id, verse);
                stretches.set(verse.id, (JSON.parse(v.align ?? '[]') as [number, number, string][]).map(([start, end, numbers]) => ({ at: [start, end], numbers: numbers.split(' ') })));
                for (const id of new Set((v.lemmas ?? '').split(' ').filter(Boolean))) {
                    if (!postings.has(id)) postings.set(id, []);
                    postings.get(id)!.push(v.osisId);
                }
            }
            // Answered from memory: the searches read over a million verses here
            vi.spyOn(db.verses, 'bulkGet').mockImplementation((async (ids: string[]) => ids.map((id) => verses.get(id))) as never);
            vi.spyOn(db.lexicon, 'bulkGet').mockImplementation((async (ids: string[]) => ids.map(() => undefined)) as never);
            vi.spyOn(db.datasets, 'get').mockImplementation((async (id: string) => ({ id })) as never);
            vi.spyOn(db.strongsPostings, 'get').mockImplementation((async ([translationId, strongsId]: [string, string]) => ({ translationId, strongsId, osisIds: postings.get(strongsId) })) as never);
        });
        afterAll(() => { vi.restoreAllMocks(); });

        it('a number marks the stretches that carry it, and nothing else', async () => {
            const off: string[] = [];
            let results = 0, marks = 0;
            for (const [id, osisIds] of postings) {
                const found = await strongsSearch(meta.id, id, 'all', meta.strongsTagging);
                if (found.length !== osisIds.length) off.push(`${id}: ${found.length} of ${osisIds.length} verses`);
                for (const r of found) {
                    const got = marked(r);
                    results++;
                    marks += got.length;
                    if (String(got) !== String(carrying(r.verse, id).map((s) => s.at))) off.push(`${id} ${r.verse.osisId}: ${got.map((at) => r.verse.text.slice(...at)).join(' | ')}`);
                }
            }
            expect(off.slice(0, 10)).toEqual([]);
            expect(results).toBeGreaterThan(300_000);
            if (meta.aligned) expect(marks).toBeGreaterThan(290_000);
            else expect(marks).toBe(0);
        }, 120_000);

        if (meta.aligned) it('a group of a word study marks the occurrences it counts, each on a stretch with its number', async () => {
            const words = new Map<string, Set<string>>();
            for (const v of verses.values()) for (const [word] of v.text.toLowerCase().matchAll(WORD_PATTERN)) {
                if (!words.has(word)) words.set(word, new Set());
                words.get(word)!.add(v.id);
            }
            const off: string[] = [];
            let marks = 0;
            for (const [word, ids] of words) {
                if (!groupsByOriginal(meta, word)) continue;
                const { groups } = await lemmaGroupSearch([...ids], buildWordPattern(word, false)!, meta.strongsTagging);
                for (const g of groups) for (const r of g.results) {
                    const got = marked(r);
                    marks += got.length;
                    const right = got.length === r.hitCount && got.every(([start, end]) => r.verse.text.slice(start, end).toLowerCase() === word
                        && (g.strongsId === null || carrying(r.verse, g.strongsId).some(({ at }) => at[0] < end && at[1] > start)));
                    if (!right) off.push(`${word} ${g.strongsId} ${r.verse.osisId}: ${got.length} marked, ${r.hitCount} counted`);
                }
            }
            expect(off.slice(0, 10)).toEqual([]);
            expect(marks).toBeGreaterThan(300_000);
        }, 120_000);
    });
});
