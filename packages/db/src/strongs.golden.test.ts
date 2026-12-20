/**
 * Golden word-study counts on the real KJV alignment (issue #517). The KJV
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
import type { VerseRecord } from '@codex-scriptura/core';
import { db } from './database';
import { lemmaGroupSearch } from './strongs';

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
