import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import type { DatasetManifestEntry, RawCommentaryEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { toCommentaryEntry } from '@codex-scriptura/core';
import { db, commentaryPlan, getCommentaryForChapter, installDatasetStream, removeCommentaryData, singlePart } from './index.js';

const hash = (seed: string) => seed.padEnd(64, '0');
const entry = (id: string, seed: string, recordCount: number): DatasetManifestEntry =>
    ({ id, version: seed.padEnd(12, '0'), contentHash: hash(seed), recordCount, files: [`${id}.json`], resourceId: id.replace('commentary:', ''), contentFormat: 'codex-commentary-markdown/1' });
const raw = (id: string, startRef: string, endRef: string): RawCommentaryEntry => ({ id, startRef, endRef, content: `On ${startRef}` });

async function install(resourceId: string, records: RawCommentaryEntry[], seed = 'a') {
    const e = entry(`commentary:${resourceId}`, seed, records.length);
    return installDatasetStream(e, commentaryPlan(resourceId), singlePart(records.map((r) => toCommentaryEntry(r, resourceId))), undefined, { id: resourceId } as ResourceDescriptor);
}

beforeEach(async () => {
    await db.commentaryEntries.clear();
    await db.datasets.clear();
});

describe('commentary (issue #83)', () => {
    it('returns every entry overlapping a chapter in canonical order, from the chapters index', async () => {
        await install('mh', [
            raw('mh-3', 'John.3.16', 'John.3.21'),
            raw('mh-1', 'John.2.23', 'John.3.2'),
            raw('mh-2', 'John.3.1', 'John.3.15'),
            raw('mh-4', 'John.4.1', 'John.4.4'),
            raw('mh-0', 'Gen.50.22', 'Exod.1.7'),
        ]);
        expect((await getCommentaryForChapter('John', 3)).map((e) => e.id)).toEqual(['mh-1', 'mh-2', 'mh-3']);
        expect((await getCommentaryForChapter('Exod', 1)).map((e) => e.id)).toEqual(['mh-0']);
        expect((await getCommentaryForChapter('John', 5))).toEqual([]);
    });

    it('keeps two commentaries on the same passage apart by resource', async () => {
        await install('mh', [raw('mh-3', 'John.3.16', 'John.3.16')], 'a');
        await install('calvin', [raw('calvin-3', 'John.3.16', 'John.3.17')], 'b');
        // Same start: the shorter range sorts first, whatever its resource
        expect((await getCommentaryForChapter('John', 3)).map((e) => `${e.resourceId}/${e.id}`)).toEqual(['mh/mh-3', 'calvin/calvin-3']);
        expect((await getCommentaryForChapter('John', 3, 'mh')).map((e) => e.id)).toEqual(['mh-3']);
        expect((await db.datasets.get('commentary:mh'))?.resourceId).toBe('mh');
    });

    it('two resources may use the same entry id for the same passage and both survive', async () => {
        await install('mh', [raw('john-3-16', 'John.3.16', 'John.3.16')], 'a');
        await install('calvin', [raw('john-3-16', 'John.3.16', 'John.3.16')], 'b');
        expect(await db.commentaryEntries.count()).toBe(2);
        expect((await getCommentaryForChapter('John', 3)).map((e) => `${e.resourceId}/${e.id}`)).toEqual(['calvin/john-3-16', 'mh/john-3-16']);
        expect((await getCommentaryForChapter('John', 3, 'calvin')).map((e) => e.content)).toEqual(['On John.3.16']);
        await removeCommentaryData('mh');
        expect((await getCommentaryForChapter('John', 3)).map((e) => e.resourceId)).toEqual(['calvin']);
    });

    it('replacing a resource clears only its own rows, and removal likewise', async () => {
        await install('mh', [raw('mh-a', 'John.3.1', 'John.3.1'), raw('mh-b', 'John.3.2', 'John.3.2')], 'a');
        await install('calvin', [raw('c-a', 'John.3.1', 'John.3.1')], 'b');
        await install('mh', [raw('mh-c', 'John.3.3', 'John.3.3')], 'c');
        expect((await getCommentaryForChapter('John', 3)).map((e) => e.id)).toEqual(['c-a', 'mh-c']);
        await removeCommentaryData('calvin');
        expect((await getCommentaryForChapter('John', 3)).map((e) => e.id)).toEqual(['mh-c']);
    });

    it('returns a passage that runs over a chapter end for both chapters, from one stored row (issue #541)', async () => {
        await install('catena', [
            raw('m-16-5', 'Matt.16.5', 'Matt.16.12'),
            raw('m-15-39', 'Matt.15.39', 'Matt.16.4'),
            raw('m-15-32', 'Matt.15.32', 'Matt.15.38'),
        ]);
        const ch15 = await getCommentaryForChapter('Matt', 15);
        const ch16 = await getCommentaryForChapter('Matt', 16);
        expect(ch15.map((e) => e.id)).toEqual(['m-15-32', 'm-15-39']);
        expect(ch16.map((e) => e.id)).toEqual(['m-15-39', 'm-16-5']);
        expect(ch15[1]).toEqual(ch16[0]);
        expect(ch16[0]).toMatchObject({ startRef: 'Matt.15.39', endRef: 'Matt.16.4', chapters: ['Matt.15', 'Matt.16'] });
        expect(await db.commentaryEntries.count()).toBe(3);
        expect(await db.commentaryEntries.where('[resourceId+id]').equals(['catena', 'm-15-39']).count()).toBe(1);
        expect(await getCommentaryForChapter('Matt', 14)).toEqual([]);
        expect(await getCommentaryForChapter('Matt', 17)).toEqual([]);
        expect(await getCommentaryForChapter('Matt', 16, 'catena')).toEqual(ch16);
    });
});
