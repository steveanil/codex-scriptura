import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
    getKv: vi.fn(),
    setKv: vi.fn(),
}));
vi.mock('@codex-scriptura/db', () => db);

import { navHistory } from './navHistory.svelte';

const chips = () => navHistory.entries.map((e) => `${e.book}.${e.chapter}`);

/** Visit each chapter in turn, the way the reader records moves. */
function walk(...keys: string[]) {
    for (const key of keys) {
        const [book, chapter] = key.split('.');
        navHistory.visit({ book, chapter: Number(chapter), scrollTop: 0 });
    }
}

beforeEach(() => {
    db.getKv.mockReset();
    db.setKv.mockReset().mockResolvedValue(undefined);
    navHistory.clear();
    db.setKv.mockClear();
});

describe('navHistory.alignTo (the browser moved the reader)', () => {
    it('one step back cuts the top off the back stack, so the next Back goes one further', () => {
        walk('Gen.1', 'Exod.2', 'Ps.3');
        navHistory.alignTo('Exod', 2);
        expect(chips()).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);
        expect(navHistory.canGoBack).toBe(true);
        expect(navHistory.goBack()).toMatchObject({ book: 'Gen', chapter: 1 });
        expect(navHistory.canGoBack).toBe(false);
    });

    it('cuts back to the last time the chapter was visited', () => {
        walk('Gen.1', 'Exod.2', 'Gen.1', 'Ps.3', 'Ps.4');
        navHistory.alignTo('Gen', 1);
        expect(chips()).toEqual(['Gen.1', 'Exod.2', 'Ps.3', 'Ps.4']);
        expect(navHistory.goBack()).toMatchObject({ book: 'Exod', chapter: 2 });
    });

    it('a chapter not in the stack goes on top, and Back returns to where the trail was', () => {
        walk('Gen.1', 'Exod.2');
        navHistory.alignTo('Ps', 5);
        expect(chips()).toEqual(['Gen.1', 'Exod.2']);
        expect(navHistory.canGoBack).toBe(true);
        expect(navHistory.goBack()).toMatchObject({ book: 'Exod', chapter: 2 });
    });

    it('a chapter put on top keeps the stack to 20', () => {
        for (let c = 1; c <= 20; c++) walk(`Ps.${c}`);
        const chipsBefore = chips();
        db.setKv.mockClear();
        navHistory.alignTo('Gen', 1);
        const { backStack } = db.setKv.mock.calls[0][1];
        expect(backStack).toHaveLength(20);
        expect(backStack[0]).toBe('Ps.2');
        expect(backStack.at(-1)).toBe('Gen.1');
        expect(chips()).toEqual(chipsBefore);
    });

    it('already on top changes nothing and writes nothing', () => {
        walk('Gen.1', 'Exod.2');
        db.setKv.mockClear();
        navHistory.alignTo('Exod', 2);
        expect(chips()).toEqual(['Gen.1', 'Exod.2']);
        expect(db.setKv).not.toHaveBeenCalled();
        expect(navHistory.goBack()).toMatchObject({ book: 'Gen', chapter: 1 });
    });

    it('a change is persisted with the chips as they were', () => {
        walk('Gen.1', 'Exod.2', 'Ps.3');
        db.setKv.mockClear();
        navHistory.alignTo('Gen', 1);
        expect(db.setKv).toHaveBeenCalledTimes(1);
        const [key, value] = db.setKv.mock.calls[0];
        expect(key).toBe('navHistory');
        expect(value.backStack).toEqual(['Gen.1']);
        expect(value.entries.map((e: { book: string; chapter: number }) => `${e.book}.${e.chapter}`)).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);
        expect(navHistory.canGoBack).toBe(false);
    });
});

describe('navHistory.peekBack (where Back would go, without going)', () => {
    it('returns what goBack would, skipping a chip that was evicted', () => {
        // Ps.1 is visited again, then Ps.7 evicts its chip: the stack ends Ps.6, Ps.1, Ps.7
        walk('Ps.1', 'Ps.2', 'Ps.3', 'Ps.4', 'Ps.5', 'Ps.6', 'Ps.1', 'Ps.7');
        expect(chips()).not.toContain('Ps.1');
        expect(navHistory.peekBack()).toMatchObject({ book: 'Ps', chapter: 6 });
        expect(navHistory.goBack()).toMatchObject({ book: 'Ps', chapter: 6 });
    });

    it('changes neither the stack, the chips nor storage', () => {
        walk('Gen.1', 'Exod.2', 'Ps.3');
        db.setKv.mockClear();
        expect(navHistory.peekBack()).toMatchObject({ book: 'Exod', chapter: 2 });
        expect(navHistory.peekBack()).toMatchObject({ book: 'Exod', chapter: 2 });
        expect(db.setKv).not.toHaveBeenCalled();
        expect(chips()).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);
        expect(navHistory.goBack()).toMatchObject({ book: 'Exod', chapter: 2 });
        expect(navHistory.goBack()).toMatchObject({ book: 'Gen', chapter: 1 });
    });

    it('is empty with nowhere to go back to', () => {
        walk('Gen.1');
        expect(navHistory.peekBack()).toBeUndefined();
    });
});

describe('the verse a keyboard reader left (issue #515)', () => {
    it('comes back with the chapter, and is the one of the last visit', () => {
        navHistory.visit({ book: 'Ps', chapter: 119, scrollTop: 900, verseId: 30 });
        walk('Ps.111');
        navHistory.visit({ book: 'Ps', chapter: 119, scrollTop: 4000, verseId: 100 });
        walk('Ps.112');
        expect(navHistory.goBack()).toEqual({ book: 'Ps', chapter: 119, scrollTop: 4000, verseId: 100 });
    });

    it('does not outlive a later visit with the mouse', () => {
        navHistory.visit({ book: 'Ps', chapter: 119, scrollTop: 900, verseId: 30 });
        navHistory.visit({ book: 'Ps', chapter: 119, scrollTop: 2000 });
        walk('Ps.111');
        expect(navHistory.goBack()!.verseId).toBeUndefined();
    });

    it('is absent from a trail saved without it, which loads all the same', async () => {
        db.getKv.mockResolvedValue({ entries: [{ book: 'Ps', chapter: 119, scrollTop: 700 }, { book: 'John', chapter: 3, scrollTop: 0 }], backStack: ['Ps.119', 'John.3'] });
        await navHistory.load();
        expect(navHistory.goBack()).toEqual({ book: 'Ps', chapter: 119, scrollTop: 700 });
    });
});
