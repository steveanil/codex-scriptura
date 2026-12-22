/**
 * Golden commentary storage on the real Catena Aurea corpus (issue #541).
 * The edition prints Matthew 15:39 and 16:1-4 as one lemma with one chain;
 * installed as the app installs it, that passage is one stored row which
 * both chapters return.
 *
 * Reads the pipeline's processed output and skips where there is none, like
 * the golden tests in packages/data-pipeline; GOLDEN_REQUIRE_DATA makes an
 * absent file fail instead.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { toCommentaryEntry, type DatasetManifestEntry, type RawCommentaryEntry } from '@codex-scriptura/core';
import { db } from './database';
import { commentaryPlan, getCommentaryForChapter } from './commentary';
import { installDatasetStream, singlePart } from './datasets';

const resource = 'catena-aurea';
const filePath = path.resolve(import.meta.dirname, `../../../data/processed/commentary-${resource}.json`);
const available = fs.existsSync(filePath);

it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)(`commentary-${resource}.json was written by the pipeline`, () => expect(available, filePath).toBe(true));

describe.runIf(available)(`golden commentary storage - ${resource}`, () => {
    const id = 'catena-matt-15-39-16-4';
    let entries: RawCommentaryEntry[] = [];

    beforeAll(async () => {
        entries = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as RawCommentaryEntry[];
        const manifest = { id: `commentary:${resource}`, version: 'golden', contentHash: '0'.repeat(64), recordCount: entries.length, files: ['x.json'], resourceId: resource, contentFormat: 'codex-commentary-markdown/1' } as DatasetManifestEntry;
        await installDatasetStream(manifest, commentaryPlan(resource), singlePart(entries.map((e) => toCommentaryEntry(e, resource))), undefined, resource);
    });

    it('stores Matthew 15:39-16:4 as one row that Matthew 15 returns last and Matthew 16 first', async () => {
        expect(await db.commentaryEntries.count()).toBe(entries.length);
        expect(await db.commentaryEntries.where('[resourceId+id]').equals([resource, id]).count()).toBe(1);
        const ch15 = await getCommentaryForChapter('Matt', 15, resource);
        const ch16 = await getCommentaryForChapter('Matt', 16, resource);
        expect(ch15.at(-1)!.id).toBe(id);
        expect(ch16[0].id).toBe(id);
        expect(ch16[0]).toEqual(ch15.at(-1));
        expect(ch16[0]).toMatchObject({ startRef: 'Matt.15.39', endRef: 'Matt.16.4', heading: 'Matthew 15:39-16:4', chapters: ['Matt.15', 'Matt.16'] });
        expect(ch16[0].content.split('\n\n')[1]).toMatch(/^\*\*Chrysostom\.\*\* As the Lord sent the multitudes away/);
        // The two blocks it was made from are gone, so no chapter lists the passage twice
        expect([...ch15, ...ch16].filter((e) => e.id === 'catena-matt-15-39' || e.id === 'catena-matt-16-1-4')).toEqual([]);
    });

    it('keeps the verses Matthew 5:14-16 prints as its lemma range, and covers 5:15 and 5:16 (issue #546)', async () => {
        const ch5 = await getCommentaryForChapter('Matt', 5, resource);
        const passage = ch5.find((e) => e.id === 'catena-matt-5-14-16');
        expect(passage).toMatchObject({ startRef: 'Matt.5.14', endRef: 'Matt.5.16', heading: 'Matthew 5:14-16', lemmaRange: { startRef: 'Matt.5.14', endRef: 'Matt.5.14' } });
        const verse = (ref: string) => Number(ref.split('.')[2]);
        for (const v of [15, 16]) expect(ch5.filter((e) => verse(e.startRef) <= v && v <= verse(e.endRef)).map((e) => e.id), `verse ${v}`).toEqual(['catena-matt-5-14-16']);
        expect(ch5.filter((e) => e.lemmaRange)).toHaveLength(1);
    });
});
