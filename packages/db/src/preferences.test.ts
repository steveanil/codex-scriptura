import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import type { UserPreferences } from '@codex-scriptura/core';
import { db } from './database';
import { getKv, setKv, deleteKv, getSettings, normalizePreferences } from './preferences';

describe('kv store', () => {
    it('round-trips structured values', async () => {
        await setKv('t', { count: 2, locations: [{ book: 'Gen', chapter: 1 }] });
        expect(await getKv<{ count: number }>('t')).toEqual({
            count: 2,
            locations: [{ book: 'Gen', chapter: 1 }],
        });
    });

    it('overwrites on repeat set and returns undefined after delete / for missing keys', async () => {
        await setKv('t2', 1);
        await setKv('t2', 2);
        expect(await getKv<number>('t2')).toBe(2);
        await deleteKv('t2');
        expect(await getKv('t2')).toBeUndefined();
        expect(await getKv('never-set')).toBeUndefined();
    });
});

describe('normalizePreferences (issue #569)', () => {
    const WELL_FORMED: UserPreferences = {
        id: 'default',
        activeTranslation: 'WEB',
        theme: 'light',
        accentColor: '#aa3355',
        accentColorLight: '#882244',
        fonts: { ui: 'Inter', reader: 'Georgia', greek: 'Gentium', hebrew: 'Ezra', size: 21 },
        reader: { lineHeight: 1.6, columnWidth: 'wide', density: 'compact', showVerseNumbers: false, showRedLetters: false, showFootnotes: false, paragraphMode: false },
        highlightPresets: [{ id: 'a', name: 'A', color: '#000000' }],
        readingSpeed: 250,
        startup: { mode: 'fixed', book: 'John', chapter: 3 },
        studyRailWidth: 400,
        lastBook: 'Ps',
        lastChapter: 23,
    };
    const defaults = async () => {
        await db.settings.delete('default');
        return getSettings();
    };
    const withField = (path: string, value: unknown) => {
        const rec = structuredClone(WELL_FORMED) as unknown as Record<string, Record<string, unknown>>;
        const [a, b] = path.split('.');
        if (b === undefined) (rec as Record<string, unknown>)[a] = value;
        else rec[a][b] = value;
        return rec;
    };

    it('returns a well-formed record unchanged', () => {
        expect(normalizePreferences(structuredClone(WELL_FORMED))).toStrictEqual(WELL_FORMED);
    });

    it('leaves the optional fields of an older record absent', () => {
        const old = { id: 'default', activeTranslation: 'KJV', theme: 'system', accentColor: '#3b82f6', fonts: WELL_FORMED.fonts, reader: { ...WELL_FORMED.reader, showFootnotes: undefined }, highlightPresets: [] };
        delete old.reader.showFootnotes;
        expect(normalizePreferences(structuredClone(old))).toStrictEqual(old);
    });

    it('fills a record holding only the id and translation from the defaults', async () => {
        const d = await defaults();
        const p = normalizePreferences({ id: 'default', activeTranslation: 'KJV' });
        expect(p.activeTranslation).toBe('KJV');
        expect(p.theme).toBe(d.theme);
        expect(p.fonts).toEqual(d.fonts);
        expect(p.reader).toEqual(d.reader);
        expect(p.highlightPresets).toEqual(d.highlightPresets);
    });

    it.each(['fonts', 'reader', 'highlightPresets'])('fills a missing or null %s section', async (key) => {
        const d = (await defaults()) as unknown as Record<string, unknown>;
        const missing = structuredClone(WELL_FORMED) as unknown as Record<string, unknown>;
        delete missing[key];
        expect((normalizePreferences(missing) as unknown as Record<string, unknown>)[key]).toEqual(d[key]);
        expect((normalizePreferences(withField(key, null)) as unknown as Record<string, unknown>)[key]).toEqual(d[key]);
    });

    it('fills a missing field inside a section and keeps the others', async () => {
        const d = await defaults();
        const rec = structuredClone(WELL_FORMED) as unknown as { reader: Record<string, unknown> };
        delete rec.reader.showRedLetters;
        const p = normalizePreferences(rec);
        expect(p.reader.showRedLetters).toBe(d.reader.showRedLetters);
        expect(p.reader.columnWidth).toBe('wide');
    });

    it.each([
        ['fonts.size', '19', 'fonts'],
        ['reader.lineHeight', 'tall', 'reader'],
        ['reader.columnWidth', 'huge', 'reader'],
        ['reader.density', 7, 'reader'],
        ['reader.showRedLetters', 'no', 'reader'],
        ['theme', 'neon', null],
        ['accentColor', 5, null],
        ['activeTranslation', 7, null],
        ['activeTranslation', '', null],
    ])('puts %s = %j back to its default', async (path, value, section) => {
        const d = (await defaults()) as unknown as Record<string, Record<string, unknown>>;
        const p = normalizePreferences(withField(path, value)) as unknown as Record<string, Record<string, unknown>>;
        const [a, b] = path.split('.');
        expect(section ? p[a][b] : p[a]).toEqual(section ? d[a][b] : d[a]);
    });

    it.each([
        ['readingSpeed', 'fast'],
        ['readingSpeed', 0],
        ['studyRailWidth', 'wide'],
        ['lastChapter', '3'],
        ['lastBook', 4],
        ['accentColorLight', null],
        ['startup', null],
        ['startup', { mode: 'sometimes', book: 'Gen', chapter: 1 }],
        ['reader.showFootnotes', 'yes'],
    ])('drops an optional %s = %j so it reads as absent', (path, value) => {
        const p = normalizePreferences(withField(path, value)) as unknown as Record<string, Record<string, unknown>>;
        const [a, b] = path.split('.');
        expect(b === undefined ? a in p : b in p[a]).toBe(false);
    });

    it('keeps only the well-formed highlight presets', () => {
        const p = normalizePreferences(withField('highlightPresets', [{ id: 'a', name: 'A', color: '#000' }, 'yellow', { id: 'b' }]));
        expect(p.highlightPresets).toEqual([{ id: 'a', name: 'A', color: '#000' }]);
    });

    it('puts a list with no usable preset back to the default presets', async () => {
        const d = await defaults();
        expect(normalizePreferences(withField('highlightPresets', ['x'])).highlightPresets).toEqual(d.highlightPresets);
        expect(normalizePreferences(withField('highlightPresets', [{ id: 'b' }, null])).highlightPresets).toEqual(d.highlightPresets);
    });

    it('keeps an empty preset list, which is what deleting every preset leaves', () => {
        expect(normalizePreferences(withField('highlightPresets', [])).highlightPresets).toEqual([]);
    });

    it('keeps fields it does not know, at the top and inside a section', () => {
        const p = normalizePreferences({ ...structuredClone(WELL_FORMED), futureThing: { a: 1 }, fonts: { ...WELL_FORMED.fonts, ligatures: true } }) as unknown as Record<string, unknown>;
        expect(p.futureThing).toEqual({ a: 1 });
        expect((p.fonts as Record<string, unknown>).ligatures).toBe(true);
    });

    it('treats a value that is not a record as the defaults, without throwing', async () => {
        const d = await defaults();
        for (const raw of ['default', 42, null, [], undefined]) {
            const p = normalizePreferences(raw);
            expect(p.fonts).toEqual(d.fonts);
            expect(p.reader).toEqual(d.reader);
            expect(p.activeTranslation).toBe(d.activeTranslation);
        }
    });

    it('getSettings completes a partial record on read without writing it back', async () => {
        await db.settings.put({ id: 'default', activeTranslation: 'KJV' } as unknown as UserPreferences);
        const p = await getSettings();
        expect(p.reader.showRedLetters).toBe(true);
        expect(p.fonts.size).toBe(19);
        expect(await db.settings.get('default')).toEqual({ id: 'default', activeTranslation: 'KJV' });
    });
});
