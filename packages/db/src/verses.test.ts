import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { db } from './database';
import { getVerse, getBookList, getChapterList, getLastVerses } from './verses';

beforeAll(async () => {
    await db.verses.bulkPut([
        { id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'a' },
        { id: 'KJV.Gen.1.2', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 2, osisId: 'Gen.1.2', text: 'b' },
        { id: 'KJV.Gen.2.1', translationId: 'KJV', book: 'Gen', chapter: 2, verse: 1, osisId: 'Gen.2.1', text: 'c' },
        { id: 'KJV.Matt.1.1', translationId: 'KJV', book: 'Matt', chapter: 1, verse: 1, osisId: 'Matt.1.1', text: 'd' },
        // Different translation - must never bleed into KJV results
        { id: 'WEB.Exod.1.1', translationId: 'WEB', book: 'Exod', chapter: 1, verse: 1, osisId: 'Exod.1.1', text: 'e' },
        // Bridged record: verses 15–16 stored once under verse 15
        { id: 'WEB.Neh.7.15', translationId: 'WEB', book: 'Neh', chapter: 7, verse: 15, verseEnd: 16, osisId: 'Neh.7.15', text: 'bridged' },
    ]);
});

describe('getVerse (bridge-aware)', () => {
    it('returns a direct match', async () => {
        expect((await getVerse('KJV', 'Gen.1.2'))?.text).toBe('b');
    });

    it('resolves the second verse of a bridge to the bridge record', async () => {
        const v = await getVerse('WEB', 'Neh.7.16');
        expect(v?.osisId).toBe('Neh.7.15');
        expect(v?.verseEnd).toBe(16);
    });

    it('does not resolve verses outside the bridge range', async () => {
        expect(await getVerse('WEB', 'Neh.7.17')).toBeUndefined();
        expect(await getVerse('KJV', 'Neh.7.16')).toBeUndefined();
    });
});

describe('getBookList (index-only scan)', () => {
    it('returns canonical-ordered books for the given translation only', async () => {
        expect(await getBookList('KJV')).toEqual(['Gen', 'Matt']);
        expect(await getBookList('WEB')).toEqual(['Exod', 'Neh']);
    });

    it('returns empty for an unseeded translation', async () => {
        expect(await getBookList('OEB')).toEqual([]);
    });

    it('a partial canon comes back in canonical order, without non-canonical books or neighbouring ids', async () => {
        await db.verses.bulkPut([
            { id: 'TST.Rev.22.1', translationId: 'TST', book: 'Rev', chapter: 22, verse: 1, osisId: 'Rev.22.1', text: 'f' },
            { id: 'TST.Ruth.1.1', translationId: 'TST', book: 'Ruth', chapter: 1, verse: 1, osisId: 'Ruth.1.1', text: 'g' },
            { id: 'TST.Foo.1.1', translationId: 'TST', book: 'Foo', chapter: 1, verse: 1, osisId: 'Foo.1.1', text: 'h' },
            // Ids that sort right next to TST must not leak into it
            { id: 'TS.Gen.1.1', translationId: 'TS', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'i' },
            { id: 'TSTX.Exod.1.1', translationId: 'TSTX', book: 'Exod', chapter: 1, verse: 1, osisId: 'Exod.1.1', text: 'j' },
        ]);
        expect(await getBookList('TST')).toEqual(['Ruth', 'Rev']);
    });
});

describe('getLastVerses', () => {
    it('maps each chapter to its last verse, scoped to the translation', async () => {
        expect(await getLastVerses('KJV', 'Gen')).toEqual({ 1: 2, 2: 1 });
        expect(await getLastVerses('WEB', 'Gen')).toEqual({});
    });

    it('counts a bridged record up to its verseEnd', async () => {
        expect(await getLastVerses('WEB', 'Neh')).toEqual({ 7: 16 });
    });
});

describe('getChapterList (index-only scan)', () => {
    it('returns sorted chapters for a book, scoped to the translation', async () => {
        expect(await getChapterList('KJV', 'Gen')).toEqual([1, 2]);
        expect(await getChapterList('KJV', 'Matt')).toEqual([1]);
        expect(await getChapterList('WEB', 'Gen')).toEqual([]);
    });

    it('asks the database once, however many chapters there are', async () => {
        await db.verses.bulkPut([1, 2, 3, 10, 11].map((chapter) => ({ id: `LST.Ps.${chapter}.1`, translationId: 'LST', book: 'Ps', chapter, verse: 1, osisId: `Ps.${chapter}.1`, text: 'x' })));
        const steps = vi.spyOn(IDBCursor.prototype, 'continue');
        expect(await getChapterList('LST', 'Ps')).toEqual([1, 2, 3, 10, 11]);
        expect(steps).not.toHaveBeenCalled();
        steps.mockRestore();
    });
});
