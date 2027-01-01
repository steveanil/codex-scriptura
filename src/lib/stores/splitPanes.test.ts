import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerseRecord } from '@codex-scriptura/core';

// PaneState talks to Dexie through @codex-scriptura/db - mock the whole
// module so the store logic runs against an in-memory canon fixture.
const db = vi.hoisted(() => ({
    getChapter: vi.fn(),
    getBookList: vi.fn(),
    getChapterList: vi.fn(),
    observeAnnotationsForBook: vi.fn(),
    getEntitiesForChapter: vi.fn(),
    getKv: vi.fn(),
    setKv: vi.fn(),
}));
vi.mock('@codex-scriptura/db', () => db);

import { PaneState, persistSplitPanes, restoreSplitLayout, getSplitToggles, updateSplitToggles, type PaneLocation } from './splitPanes.svelte';
import { emptyChapterReason } from '$lib/utils/chapterAvailability';
import { rankTranslationsForBook } from '$lib/utils/translationSelection';

// node has no localStorage; restoreSplitLayout's legacy migration needs one.
const backing = new Map<string, string>();
globalThis.localStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => void backing.set(k, v),
    removeItem: (k: string) => void backing.delete(k),
} as unknown as Storage;

function verse(translation: string, book: string, chapter: number): VerseRecord {
    return {
        id: `${translation}:${book}.${chapter}.1`,
        translationId: translation,
        book,
        chapter,
        verse: 1,
        osisId: `${book}.${chapter}.1`,
        text: `${book} ${chapter}:1`,
    };
}

/** translation → book → chapter list. Ps skips even chapters (sparse list). */
const CANON: Record<string, Record<string, number[]>> = {
    KJV: { Gen: [1, 2, 3], Ps: [1, 3, 5], Exod: [1, 2] },
    OEB: { Exod: [1, 2] },            // partial canon: no Gen
    ASV: { Gen: [2, 3], Exod: [1] },  // Gen exists but chapter 1 does not
    WEB: { Deut: [7], Exod: [1] },    // the only fixture translation with Deuteronomy
};

const unsubscribe = vi.fn();

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

beforeEach(() => {
    vi.clearAllMocks();
    backing.clear();
    db.getBookList.mockImplementation(async (t: string) => Object.keys(CANON[t] ?? {}));
    db.getChapterList.mockImplementation(async (t: string, b: string) => CANON[t]?.[b] ?? []);
    db.getChapter.mockImplementation(async (t: string, b: string, c: number) =>
        (CANON[t]?.[b] ?? []).includes(c) ? [verse(t, b, c)] : []);
    db.getEntitiesForChapter.mockResolvedValue({ persons: [], places: [], events: [] });
    db.observeAnnotationsForBook.mockImplementation(() => ({
        subscribe: (obs: { next: (a: unknown[]) => void }) => {
            obs.next([]);
            return { unsubscribe };
        },
    }));
    db.getKv.mockResolvedValue(undefined);
    db.setKv.mockResolvedValue(undefined);
});

async function makePane(loc: Partial<PaneLocation> = {}): Promise<PaneState> {
    const pane = new PaneState(loc);
    await pane.load();
    return pane;
}

function trackHooks(pane: PaneState): string[] {
    const events: string[] = [];
    pane.onBeforeNavigate = () => events.push(`before:${pane.book}.${pane.chapter}`);
    pane.onAfterNavigate = () => events.push(`after:${pane.book}.${pane.chapter}`);
    return events;
}

describe('PaneState chapter navigation', () => {
    it('nextChapter moves within the book', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await pane.nextChapter();
        expect([pane.book, pane.chapter]).toEqual(['Gen', 2]);
        expect(pane.verses[0]?.osisId).toBe('Gen.2.1');
    });

    it('nextChapter at the last chapter falls into the next book at chapter 1', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 3 });
        await pane.nextChapter();
        expect([pane.book, pane.chapter]).toEqual(['Ps', 1]);
    });

    it('prevChapter at chapter 1 falls into the previous book at its LAST chapter', async () => {
        const pane = await makePane({ book: 'Ps', chapter: 1 });
        await pane.prevChapter();
        expect([pane.book, pane.chapter]).toEqual(['Gen', 3]);
    });

    it('no-ops at the canon edges without firing hooks', async () => {
        const first = await makePane({ book: 'Gen', chapter: 1 });
        const firstEvents = trackHooks(first);
        await first.prevChapter();
        expect([first.book, first.chapter]).toEqual(['Gen', 1]);
        expect(firstEvents).toEqual([]);

        const last = await makePane({ book: 'Exod', chapter: 2 });
        const lastEvents = trackHooks(last);
        await last.nextChapter();
        expect([last.book, last.chapter]).toEqual(['Exod', 2]);
        expect(lastEvents).toEqual([]);
    });

    it('skips chapters missing from the translation (sparse chapter list)', async () => {
        const pane = await makePane({ book: 'Ps', chapter: 3 });
        await pane.nextChapter();
        expect(pane.chapter).toBe(5);
        await pane.prevChapter();
        expect(pane.chapter).toBe(3);
    });

    it('recovers when the current chapter is not in the list at all', async () => {
        const pane = await makePane({ book: 'Ps', chapter: 3 });
        pane.chapter = 4; // e.g. arrived via a stale deep link
        await pane.prevChapter();
        expect(pane.chapter).toBe(3);
        pane.chapter = 4;
        await pane.nextChapter();
        expect(pane.chapter).toBe(5);
    });

    it('fires before/after hooks around a navigation, in order', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const events = trackHooks(pane);
        await pane.nextChapter();
        expect(events).toEqual(['before:Gen.1', 'after:Gen.2']);
    });

    it('a silent goTo fires no hooks and reloads navigation across books', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const events = trackHooks(pane);
        await pane.goTo({ book: 'Exod', chapter: 2 }, { silent: true });
        expect([pane.book, pane.chapter]).toEqual(['Exod', 2]);
        expect(pane.availableChapters).toEqual([1, 2]);
        expect(events).toEqual([]);
    });
});

describe('PaneState goTo', () => {
    it('fires before on the old location and after on the new one', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const events = trackHooks(pane);
        await pane.goTo({ book: 'Exod', chapter: 2, verse: 5 });
        expect(events).toEqual(['before:Gen.1', 'after:Exod.2']);
    });

    it('onto the chapter already on screen still reloads it and clears the selection', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        pane.selectedVerses = [1];
        db.getChapter.mockClear();
        const events = trackHooks(pane);
        await pane.goTo({ book: 'Gen', chapter: 2, verse: 1 });
        expect(db.getChapter).toHaveBeenCalledTimes(1);
        expect(pane.selectedVerses).toEqual([]);
        expect(events).toEqual(['before:Gen.2', 'after:Gen.2']);
    });

    it('within the same book leaves the book and chapter lists alone', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        db.getBookList.mockClear();
        db.getChapterList.mockClear();
        await pane.goTo({ book: 'Gen', chapter: 3 });
        expect(pane.chapter).toBe(3);
        expect(db.getBookList).not.toHaveBeenCalled();
        expect(db.getChapterList).not.toHaveBeenCalled();
    });
});

describe('refreshText: the translation on screen was replaced behind the reader (issue #562)', () => {
    /** From here on the canon answers with a new copy: other words, and Genesis with a fourth chapter. */
    function replaceCopy() {
        db.getChapter.mockImplementation(async (t: string, b: string, c: number) => [{ ...verse(t, b, c), text: 'new words' }]);
        db.getChapterList.mockImplementation(async () => [1, 2, 3, 4]);
    }

    it('shows the new text without a loading state, keeping the place and the selection', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const events = trackHooks(pane);
        pane.selectedVerses = [1];
        replaceCopy();
        const seen: unknown[] = [];
        const refreshed = pane.refreshText(() => seen.push(pane.verses[0].text));
        expect([pane.loading, pane.verses[0].text]).toEqual([false, 'Gen 2:1']);
        await refreshed;

        expect(seen).toEqual(['Gen 2:1']);
        expect(pane.verses[0].text).toBe('new words');
        expect([pane.book, pane.chapter, pane.selectedVerses, pane.availableChapters]).toEqual(['Gen', 2, [1], [1, 2, 3, 4]]);
        expect(events).toEqual([]);
        expect(db.getEntitiesForChapter).toHaveBeenCalledTimes(2);
    });

    it('gives way to a move that starts while it reads, and that move reads the lists again', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        replaceCopy();
        const slow = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slow.promise);
        const refreshed = pane.refreshText();
        await pane.navigateToChapter(2);
        slow.resolve([{ ...verse('KJV', 'Gen', 1), text: 'late' }]);
        await refreshed;

        expect([pane.chapter, pane.verses[0].osisId, pane.availableChapters]).toEqual([2, 'Gen.2.1', [1, 2, 3, 4]]);
    });

    it('leaves a chapter the new copy lacks on screen until the next move', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 3 });
        db.getChapter.mockImplementation(async (t: string, b: string, c: number) => c === 3 ? [] : [verse(t, b, c)]);
        await pane.refreshText();
        expect(pane.verses.map((v) => v.osisId)).toEqual(['Gen.3.1']);
    });
});

describe('PaneState start', () => {
    it('sets the whole location and loads it without firing hooks', async () => {
        const pane = new PaneState();
        const events = trackHooks(pane);
        await pane.start({ book: 'Exod', chapter: 2, translation: 'OEB' });
        expect(pane.toLocation()).toEqual({ book: 'Exod', chapter: 2, translation: 'OEB' });
        expect(pane.verses[0]?.id).toBe('OEB:Exod.2.1');
        expect(pane.availableBooks).toEqual(['Exod']);
        expect(events).toEqual([]);
    });
});

describe('PaneState no-op moves', () => {
    it('moving to where the pane already is fires nothing and loads nothing', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const events = trackHooks(pane);
        db.getChapter.mockClear();
        await pane.navigateToChapter(2);
        await pane.navigateToBook('Gen');
        await pane.navigateTo('Gen', 2);
        expect(events).toEqual([]);
        expect(db.getChapter).not.toHaveBeenCalled();
    });
});

describe('PaneState empty-chapter fallback', () => {
    it('falls forward to the next non-empty chapter', async () => {
        db.getChapter.mockImplementation(async (t: string, b: string, c: number) =>
            c === 3 ? [verse(t, b, c)] : []);
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        expect(pane.chapter).toBe(3);
        expect(pane.verses[0]?.osisId).toBe('Gen.3.1');
    });

    it('falls backward when nothing later has verses', async () => {
        db.getChapter.mockImplementation(async (t: string, b: string, c: number) =>
            c === 1 ? [verse(t, b, c)] : []);
        const pane = await makePane({ book: 'Gen', chapter: 3 });
        expect(pane.chapter).toBe(1);
    });
});

describe('PaneState switchTranslation', () => {
    it('same id is a no-op', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const events = trackHooks(pane);
        await pane.switchTranslation('KJV');
        expect(events).toEqual([]);
    });

    it('falls back to the first available book when the canon lacks the current one', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        await pane.switchTranslation('OEB');
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['OEB', 'Exod', 1]);
        expect(pane.verses[0]?.id).toBe('OEB:Exod.1.1');
        expect(pane.availableChapters).toEqual([1, 2]);
    });

    it('falls back to the first available chapter when the book keeps fewer chapters', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await pane.switchTranslation('ASV'); // ASV Gen starts at chapter 2
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['ASV', 'Gen', 2]);
    });
});

describe('deep link into a book the active translation lacks (issue #400)', () => {
    // A topic reference (Nave's "Covenant" cites Deut 7:9) arrives through
    // the URL, a silent goTo: no hooks, no chapter fallback, because the
    // book itself is absent.
    it('lands empty, and the empty state reads as a coverage gap with the covering translations offered', async () => {
        const pane = await makePane({ book: 'Exod', chapter: 1, translation: 'OEB' });
        await pane.goTo({ book: 'Deut', chapter: 7 }, { silent: true });
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['OEB', 'Deut', 7]);
        expect(pane.verses).toEqual([]);
        expect(pane.loading).toBe(false);
        expect(emptyChapterReason(pane.availableBooks, pane.book)).toBe('book-not-covered');

        const installed = await Promise.all(['OEB', 'KJV', 'ASV', 'WEB'].map(async (id) => ({ id, books: await db.getBookList(id) })));
        expect(rankTranslationsForBook(pane.book, installed, { excludeIds: [pane.translation] }).map((t) => t.id)).toEqual(['WEB']);

        // Taking the offer keeps the passage: the switch lands on Deut 7 in WEB
        await pane.switchTranslation('WEB');
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['WEB', 'Deut', 7]);
        expect(pane.verses[0]?.id).toBe('WEB:Deut.7.1');
    });

    it('a translation with no verses on the device reads as missing, not as a coverage gap', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1, translation: 'YLT' });
        expect(pane.verses).toEqual([]);
        expect(emptyChapterReason(pane.availableBooks, pane.book)).toBe('translation-missing');
    });
});

describe('PaneState load-generation race guard', () => {
    it('a slower book list for an earlier translation never overwrites the current one', async () => {
        // The reader used to load navigation twice on mount: once on the
        // default KJV, then on the persisted OEB. KJV's larger index scan
        // resolved last and left an OEB pane claiming KJV's books (#400).
        const kjvBooks = deferred<string[]>();
        db.getBookList.mockImplementation(async (t: string) =>
            t === 'KJV' ? kjvBooks.promise : Object.keys(CANON[t] ?? {}));
        const pane = new PaneState({ book: 'Deut', chapter: 7, translation: 'KJV' });
        const first = pane.load();
        pane.translation = 'OEB';
        const second = pane.load();
        await second;
        kjvBooks.resolve(['Gen', 'Exod', 'Deut']);
        await first;
        expect(pane.availableBooks).toEqual(['Exod']);
        expect(pane.availableChapters).toEqual([]);
    });

    it('a slower older load must not overwrite a newer one', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const slow = deferred<VerseRecord[]>();
        const fast = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slow.promise).mockImplementationOnce(() => fast.promise);

        const nav2 = pane.navigateToChapter(2);
        const nav3 = pane.navigateToChapter(3);

        fast.resolve([verse('KJV', 'Gen', 3)]);
        await nav3;
        slow.resolve([verse('KJV', 'Gen', 2)]); // stale response arrives late
        await nav2;

        expect(pane.chapter).toBe(3);
        expect(pane.verses[0]?.osisId).toBe('Gen.3.1');
        expect(pane.loading).toBe(false);
    });
});

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The pane is loading, or its text and both lists belong to the passage it names. */
function expectConsistent(pane: PaneState) {
    if (pane.loading) return;
    for (const v of pane.verses) {
        expect([v.translationId, v.book, v.chapter]).toEqual([pane.translation, pane.book, pane.chapter]);
    }
    expect(pane.availableBooks).toEqual(Object.keys(CANON[pane.translation] ?? {}));
    expect(pane.availableChapters).toEqual(CANON[pane.translation]?.[pane.book] ?? []);
}

describe('a move never labels one passage with another\'s name (issue #512)', () => {
    /**
     * Holds every list and chapter read open and releases them one at a
     * time, checking the pane after each. Returns every location the pane
     * named along the way.
     */
    async function stepThrough(pane: PaneState, start: () => Promise<unknown>): Promise<string[]> {
        const held: Array<() => void> = [];
        for (const fn of [db.getBookList, db.getChapterList, db.getChapter]) {
            const impl = fn.getMockImplementation()!;
            fn.mockImplementation((...args: unknown[]) =>
                new Promise((resolve) => held.push(() => resolve(impl(...args)))));
        }
        const seen = new Set<string>();
        const look = () => {
            expectConsistent(pane);
            seen.add(`${pane.translation}:${pane.book}.${pane.chapter}`);
        };
        let done = false;
        const move = start().then(() => { done = true; });
        look();
        expect(pane.loading).toBe(true);
        for (let step = 0; !done; step++) {
            if (step > 20) throw new Error('the move never finished');
            await flush();
            look();
            held.shift()?.();
        }
        await move;
        look();
        return [...seen];
    }

    it('navigateTo into another book', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        expect(await stepThrough(pane, () => pane.navigateTo('Exod', 2))).toEqual(['KJV:Gen.1', 'KJV:Exod.2']);
        expect(pane.verses[0]?.id).toBe('KJV:Exod.2.1');
    });

    it('goTo into another book', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        expect(await stepThrough(pane, () => pane.goTo({ book: 'Ps', chapter: 3 }))).toEqual(['KJV:Gen.1', 'KJV:Ps.3']);
    });

    it('navigateToBook', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 3 });
        expect(await stepThrough(pane, () => pane.navigateToBook('Ps'))).toEqual(['KJV:Gen.3', 'KJV:Ps.1']);
    });

    it('nextChapter across a book boundary', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 3 });
        expect(await stepThrough(pane, () => pane.nextChapter())).toEqual(['KJV:Gen.3', 'KJV:Ps.1']);
    });

    it('prevChapter across a book boundary', async () => {
        const pane = await makePane({ book: 'Ps', chapter: 1 });
        expect(await stepThrough(pane, () => pane.prevChapter())).toEqual(['KJV:Ps.1', 'KJV:Gen.3']);
    });

    it('switchTranslation into a translation that lacks the current book', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        expect(await stepThrough(pane, () => pane.switchTranslation('OEB'))).toEqual(['KJV:Gen.2', 'OEB:Exod.1']);
    });

    it('shows the loading state before the first read resolves', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const books = deferred<string[]>();
        db.getBookList.mockImplementationOnce(() => books.promise);
        const nav = pane.navigateToBook('Exod');
        await flush();
        expect(pane.loading).toBe(true);
        books.resolve(Object.keys(CANON.KJV));
        await nav;
        expect(pane.loading).toBe(false);
    });

    describe('a slower earlier move never lands over a later one', () => {
        const later: Array<[string, (pane: PaneState) => Promise<unknown>, string]> = [
            ['navigateTo', (p) => p.navigateTo('Ps', 3), 'KJV:Ps.3'],
            ['navigateToChapter', (p) => p.navigateToChapter(2), 'KJV:Gen.2'],
            ['switchTranslation', (p) => p.switchTranslation('ASV'), 'ASV:Gen.2'],
        ];
        for (const [name, move, landing] of later) {
            it(`superseded by ${name}`, async () => {
                const pane = await makePane({ book: 'Gen', chapter: 1 });
                const events = trackHooks(pane);
                const books = deferred<string[]>();
                db.getBookList.mockImplementationOnce(() => books.promise);
                const first = pane.navigateToBook('Exod');
                await flush();
                await move(pane);
                books.resolve(Object.keys(CANON.KJV));
                await first;
                await flush();

                expect(`${pane.translation}:${pane.book}.${pane.chapter}`).toBe(landing);
                expect(pane.loading).toBe(false);
                expectConsistent(pane);
                const [, , chapter] = landing.split(/[:.]/);
                const at = landing.slice(landing.indexOf(':') + 1);
                expect(events).toEqual(['before:Gen.1', 'before:Gen.1', `after:${at}`]);
                expect(pane.verses[0]?.chapter).toBe(Number(chapter));
            });
        }
    });

    it('a move that turns out to be a no-op never leaves loading stuck', async () => {
        const first = await makePane({ book: 'Gen', chapter: 1 });
        db.getBookList.mockClear();
        db.getChapterList.mockClear();
        db.getChapter.mockClear();
        await first.prevChapter();
        await first.navigateTo('Gen', 1);
        await first.navigateToChapter(1);
        await first.navigateToBook('Gen');
        await first.switchTranslation('KJV');
        expect(first.loading).toBe(false);

        const last = await makePane({ book: 'Exod', chapter: 2 });
        await last.nextChapter();
        expect(last.loading).toBe(false);
        expect([last.book, last.chapter]).toEqual(['Exod', 2]);
        expect(db.getBookList).toHaveBeenCalledTimes(1); // the second pane's own load
        expect(db.getChapter).toHaveBeenCalledTimes(1);
    });
});

/** The pane is settled on `loc` ("KJV:Gen.3"): it names it, shows its verses and holds its lists. */
function expectShowing(pane: PaneState, loc: string) {
    expect(`${pane.translation}:${pane.book}.${pane.chapter}`).toBe(loc);
    expect(pane.loading).toBe(false);
    expect(pane.verses.map((v) => v.id)).toEqual([`${loc}.1`]);
    expectConsistent(pane);
}

describe('a jump during startup keeps the book and chapter lists (issue #512)', () => {
    const jumps: Array<[string, (pane: PaneState) => Promise<unknown>]> = [
        ['goTo', (p) => p.goTo({ book: 'Gen', chapter: 3 })],
        ['navigateToChapter', (p) => p.navigateToChapter(3)],
        ['navigateTo', (p) => p.navigateTo('Gen', 3)],
    ];
    for (const [name, jump] of jumps) {
        it(`${name} while the first book list is still being read`, async () => {
            const books = deferred<string[]>();
            db.getBookList.mockImplementationOnce(() => books.promise);
            const pane = new PaneState({ book: 'Gen', chapter: 2 });
            const boot = pane.load();
            await flush();
            await jump(pane);
            books.resolve(Object.keys(CANON.KJV));
            await boot;
            await flush();

            expectShowing(pane, 'KJV:Gen.3');
            expect(pane.availableBooks).toEqual(['Gen', 'Ps', 'Exod']);
            expect(pane.availableChapters).toEqual([1, 2, 3]);

            // The passage picker offers a book only when availableBooks has it
            await pane.navigateTo('Exod', 2);
            expectShowing(pane, 'KJV:Exod.2');
            expect(pane.availableChapters).toEqual([1, 2]);
        });
    }

    it('goTo while the first chapter list is still being read', async () => {
        const chapters = deferred<number[]>();
        db.getChapterList.mockImplementationOnce(() => chapters.promise);
        const pane = new PaneState({ book: 'Gen', chapter: 2 });
        const boot = pane.load();
        await flush();
        await pane.goTo({ book: 'Gen', chapter: 3 });
        chapters.resolve(CANON.KJV.Gen);
        await boot;
        await flush();

        expectShowing(pane, 'KJV:Gen.3');
        expect(pane.availableBooks).toEqual(['Gen', 'Ps', 'Exod']);
        expect(pane.availableChapters).toEqual([1, 2, 3]);
    });
});

describe('choosing what is on screen cancels a pending move (issue #512)', () => {
    it('switchTranslation back to the translation on screen', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const events = trackHooks(pane);
        const web = deferred<string[]>();
        db.getBookList.mockImplementationOnce(() => web.promise);
        const first = pane.switchTranslation('WEB');
        await flush();
        await pane.switchTranslation('KJV');
        web.resolve(Object.keys(CANON.WEB));
        await first;
        await flush();

        expectShowing(pane, 'KJV:Gen.1');
        expect(events).toEqual(['before:Gen.1', 'before:Gen.1', 'after:Gen.1']);
    });

    const back: Array<[string, (pane: PaneState) => Promise<unknown>]> = [
        ['navigateTo', (p) => p.navigateTo('Gen', 2)],
        ['navigateToBook', (p) => p.navigateToBook('Gen')],
        ['navigateToChapter', (p) => p.navigateToChapter(2)],
    ];
    for (const [name, move] of back) {
        it(`${name} back to the passage on screen while another book is loading`, async () => {
            const pane = await makePane({ book: 'Gen', chapter: 2 });
            const events = trackHooks(pane);
            const books = deferred<string[]>();
            db.getBookList.mockImplementationOnce(() => books.promise);
            const first = pane.navigateToBook('Exod');
            await flush();
            await move(pane);
            books.resolve(Object.keys(CANON.KJV));
            await first;
            await flush();

            expectShowing(pane, 'KJV:Gen.2');
            expect(events).toEqual(['before:Gen.2', 'before:Gen.2', 'after:Gen.2']);
        });
    }
});

describe('a failed read never rejects a move and never leaves it loading (issue #512)', () => {
    let errorSpy: ReturnType<typeof vi.spyOn>;
    let warnSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        return () => {
            errorSpy.mockRestore();
            warnSpy.mockRestore();
        };
    });

    async function paneWithErrors(loc: Partial<PaneLocation>) {
        const pane = await makePane(loc);
        const events = trackHooks(pane);
        const failures: string[] = [];
        pane.onLoadError = () => failures.push(`${pane.book}.${pane.chapter}`);
        return { pane, events, failures };
    }

    /** The failed move left the pane on `loc` with its own lists, flagged and reported once, and a next move still works. */
    async function expectRecovered(
        pane: PaneState, loc: string, events: string[], failures: string[],
    ) {
        expectShowing(pane, loc);
        expect(pane.loadError).toBe(true);
        expect(failures).toHaveLength(1);
        expect(events.filter((e) => e.startsWith('after:'))).toEqual([]);
        expect(errorSpy).toHaveBeenCalledTimes(1);

        await pane.navigateTo('Ps', 3);
        expectShowing(pane, 'KJV:Ps.3');
        expect(pane.loadError).toBe(false);
    }

    it('the book list rejects during a cross-book navigateTo', async () => {
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        db.getBookList.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateTo('Exod', 2)).resolves.toBe(false);
        await expectRecovered(pane, 'KJV:Gen.2', events, failures);
    });

    it('the chapter list rejects during a cross-book goTo', async () => {
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        db.getChapterList.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.goTo({ book: 'Exod', chapter: 2 })).resolves.toBe(false);
        await expectRecovered(pane, 'KJV:Gen.2', events, failures);
    });

    it('the chapter read rejects after a cross-book move has flipped the location', async () => {
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateToBook('Exod')).resolves.toBeUndefined();
        expect(failures).toEqual(['Gen.2']);
        await expectRecovered(pane, 'KJV:Gen.2', events, failures);
    });

    it('the chapter read rejects on a same-book navigateToChapter, and the chapter goes back', async () => {
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateToChapter(3)).resolves.toBeUndefined();
        await expectRecovered(pane, 'KJV:Gen.2', events, failures);
    });

    it('the first load fails, and loading again succeeds', async () => {
        db.getBookList.mockRejectedValueOnce(new Error('disk'));
        const pane = new PaneState({ book: 'Gen', chapter: 2 });
        let failures = 0;
        pane.onLoadError = () => failures++;
        await expect(pane.load()).resolves.toBeUndefined();
        expect(pane.loading).toBe(false);
        expect(pane.loadError).toBe(true);
        expect(pane.verses).toEqual([]);
        expect(failures).toBe(1);
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['KJV', 'Gen', 2]);

        await pane.load();
        expectShowing(pane, 'KJV:Gen.2');
        expect(pane.loadError).toBe(false);
    });

    it('a superseded request\'s rejection changes nothing', async () => {
        const { pane, failures } = await paneWithErrors({ book: 'Gen', chapter: 1 });
        let rejectBooks!: (err: Error) => void;
        db.getBookList.mockImplementationOnce(() => new Promise((_, reject) => { rejectBooks = reject; }));
        const first = pane.navigateToBook('Exod');
        await flush();
        const chapter = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => chapter.promise);
        const second = pane.navigateToChapter(2);
        rejectBooks(new Error('disk'));
        await expect(first).resolves.toBeUndefined();

        expect(pane.loading).toBe(true);
        expect(pane.loadError).toBe(false);
        expect(failures).toEqual([]);
        expect(warnSpy).toHaveBeenCalledTimes(1);

        chapter.resolve([verse('KJV', 'Gen', 2)]);
        await second;
        expectShowing(pane, 'KJV:Gen.2');
        expect(pane.loadError).toBe(false);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    /**
     * Each book's notes are `[{ id: '<book>-note' }]`. `hold(book)` keeps the
     * next subscription to that book from emitting until `release(book)`.
     */
    function annotationsPerBook() {
        const holding = new Set<string>();
        const waiting = new Map<string, () => void>();
        db.observeAnnotationsForBook.mockImplementation((book: string) => ({
            subscribe: (obs: { next: (a: unknown[]) => void }) => {
                const emit = () => obs.next([{ id: `${book}-note` }]);
                if (holding.delete(book)) waiting.set(book, emit);
                else emit();
                return { unsubscribe };
            },
        }));
        return {
            hold: (book: string) => void holding.add(book),
            release: (book: string) => {
                waiting.get(book)!();
                waiting.delete(book);
            },
        };
    }
    const notesOf = (pane: PaneState) => pane.allBookAnnotations.map((a) => a.id);
    const subscribedTo = (book: string) =>
        vi.waitFor(() => expect(db.observeAnnotationsForBook).toHaveBeenLastCalledWith(book));

    it('a move left at the annotations gate is not what a later failure goes back to', async () => {
        const notes = annotationsPerBook();
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        expect(notesOf(pane)).toEqual(['Gen-note']);

        notes.hold('Exod');
        const exodus = pane.navigateTo('Exod', 1);
        await subscribedTo('Exod');
        db.getChapterList.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateTo('Ps', 3)).resolves.toBe(false);

        expectShowing(pane, 'KJV:Gen.2');
        expect(notesOf(pane)).toEqual(['Gen-note']);
        expect(pane.loadError).toBe(true);
        expect(failures).toHaveLength(1);
        await expect(exodus).resolves.toBe(false);
        expect(events.filter((e) => e.startsWith('after:'))).toEqual([]);
    });

    it('while a move waits at its annotations gate the verses on screen stay the old passage\'s', async () => {
        const notes = annotationsPerBook();
        const { pane } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        notes.hold('Exod');
        const exodus = pane.navigateTo('Exod', 1);
        await subscribedTo('Exod');
        expect(pane.loading).toBe(true);
        expect(pane.verses.map((v) => v.id)).toEqual(['KJV:Gen.2.1']);
        notes.release('Exod');
        await expect(exodus).resolves.toBe(true);
        expectShowing(pane, 'KJV:Exod.1');
        expect(notesOf(pane)).toEqual(['Exod-note']);
    });

    it('the restore waits for the restored book\'s notes before it reports the failure', async () => {
        const notes = annotationsPerBook();
        const { pane, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        notes.hold('Exod');
        void pane.navigateTo('Exod', 1);
        await subscribedTo('Exod');
        notes.hold('Gen');
        db.getChapterList.mockRejectedValueOnce(new Error('disk'));
        const failed = pane.navigateTo('Ps', 3);
        await subscribedTo('Gen');
        await flush();
        expect(pane.loading).toBe(true);
        expect(pane.loadError).toBe(false);
        expect(failures).toEqual([]);

        notes.release('Gen');
        await expect(failed).resolves.toBe(false);
        expect(pane.loading).toBe(false);
        expect(pane.loadError).toBe(true);
        expect(failures).toHaveLength(1);
        expectShowing(pane, 'KJV:Gen.2');
        expect(notesOf(pane)).toEqual(['Gen-note']);
    });

    it('a newer move started while the restore waits for notes wins', async () => {
        const notes = annotationsPerBook();
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        notes.hold('Exod');
        void pane.navigateTo('Exod', 1);
        await subscribedTo('Exod');
        notes.hold('Gen');
        db.getChapterList.mockRejectedValueOnce(new Error('disk'));
        const failed = pane.navigateTo('Ps', 3);
        await subscribedTo('Gen');

        await expect(pane.navigateTo('Exod', 2)).resolves.toBe(true);
        await expect(failed).resolves.toBe(false);
        expectShowing(pane, 'KJV:Exod.2');
        expect(notesOf(pane)).toEqual(['Exod-note']);
        expect(pane.loadError).toBe(false);
        expect(failures).toEqual([]);
        expect(events.filter((e) => e.startsWith('after:'))).toEqual(['after:Exod.2']);
    });

    it('a second move into a book whose notes are still on their way waits for them too', async () => {
        const notes = annotationsPerBook();
        const { pane, events } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        notes.hold('Exod');
        const first = pane.navigateTo('Exod', 1);
        await subscribedTo('Exod');
        const second = pane.navigateTo('Exod', 2);
        await flush();

        expect(pane.loading).toBe(true);
        expect(pane.verses.map((v) => v.id)).toEqual(['KJV:Gen.2.1']);
        expect(notesOf(pane)).toEqual(['Gen-note']);
        expect(events.filter((e) => e.startsWith('after:'))).toEqual([]);

        notes.release('Exod');
        await expect(second).resolves.toBe(true);
        await expect(first).resolves.toBe(false);
        expectShowing(pane, 'KJV:Exod.2');
        expect(notesOf(pane)).toEqual(['Exod-note']);
        expect(events.filter((e) => e.startsWith('after:'))).toEqual(['after:Exod.2']);
    });

    it('after a restore the people and places are the restored chapter\'s', async () => {
        const held = deferred<{ persons: { id: string }[]; places: never[]; events: never[] }>();
        db.getEntitiesForChapter.mockImplementationOnce(() => held.promise);
        const { pane } = await paneWithErrors({ book: 'Gen', chapter: 2 });
        db.getEntitiesForChapter.mockImplementation(async (ids: string[]) =>
            ({ persons: [{ id: ids[0] }], places: [], events: [] }));

        db.getBookList.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateTo('Exod', 1)).resolves.toBe(false);
        held.resolve({ persons: [{ id: 'dropped' }], places: [], events: [] });
        expectShowing(pane, 'KJV:Gen.2');
        await vi.waitFor(() => expect(pane.enrichment).toEqual({ persons: [{ id: 'Gen.2.1' }], places: [], events: [] }));
        expect(db.getEntitiesForChapter).toHaveBeenCalledTimes(2);
    });

    it('a rejected enrichment read does not fail the move', async () => {
        const { pane, events, failures } = await paneWithErrors({ book: 'Gen', chapter: 1 });
        db.getEntitiesForChapter.mockRejectedValueOnce(new Error('disk'));
        await expect(pane.navigateToChapter(2)).resolves.toBeUndefined();
        expectShowing(pane, 'KJV:Gen.2');
        expect(pane.loadError).toBe(false);
        expect(failures).toEqual([]);
        expect(events).toEqual(['before:Gen.1', 'after:Gen.2']);
        await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1));
    });
});

describe('goTo and navigateTo report whether they landed', () => {
    it('resolve true on a normal landing', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        expect(await pane.goTo({ book: 'Exod', chapter: 2 })).toBe(true);
        expect(await pane.navigateTo('Gen', 3)).toBe(true);
        expectShowing(pane, 'KJV:Gen.3');
    });

    it('resolve false when a later move overtakes them', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const slow = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slow.promise);
        const first = pane.goTo({ book: 'Gen', chapter: 2 });
        const second = pane.navigateTo('Gen', 3);
        expect(await second).toBe(true);
        slow.resolve([verse('KJV', 'Gen', 2)]);
        expect(await first).toBe(false);

        const slower = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slower.promise);
        const third = pane.navigateTo('Exod', 1);
        await flush();
        const fourth = pane.goTo({ book: 'Ps', chapter: 5 });
        expect(await fourth).toBe(true);
        slower.resolve([verse('KJV', 'Exod', 1)]);
        expect(await third).toBe(false);
        expectShowing(pane, 'KJV:Ps.5');
    });

    it('resolve false when the pane is disposed mid-load', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const slow = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slow.promise).mockImplementationOnce(() => slow.promise);
        const jump = pane.goTo({ book: 'Gen', chapter: 2 });
        const pick = pane.navigateTo('Gen', 3);
        pane.dispose();
        slow.resolve([verse('KJV', 'Gen', 2)]);
        expect(await jump).toBe(false);
        expect(await pick).toBe(false);
    });

    it('land when the chapter is on screen, without waiting for its people and places', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const events = trackHooks(pane);
        const first = deferred<{ persons: { id: string }[]; places: never[]; events: never[] }>();
        db.getEntitiesForChapter.mockImplementationOnce(() => first.promise);
        const jump = pane.goTo({ book: 'Gen', chapter: 2 });
        expect(await Promise.race([jump, flush().then(() => 'still pending')])).toBe(true);
        expect(events).toEqual(['before:Gen.1', 'after:Gen.2']);

        db.getEntitiesForChapter.mockResolvedValueOnce({ persons: [{ id: 'enoch' }], places: [], events: [] });
        expect(await Promise.race([pane.navigateTo('Gen', 3), flush().then(() => 'still pending')])).toBe(true);
        await vi.waitFor(() => expect(pane.enrichment).toEqual({ persons: [{ id: 'enoch' }], places: [], events: [] }));
        first.resolve({ persons: [{ id: 'cain' }], places: [], events: [] });
        await flush();
        expect(pane.enrichment).toEqual({ persons: [{ id: 'enoch' }], places: [], events: [] });
        expectShowing(pane, 'KJV:Gen.3');
        expect(events).toEqual(['before:Gen.1', 'after:Gen.2', 'before:Gen.2', 'after:Gen.3']);
    });

    it('the after hook has fired when loading clears, with the people and places still being read', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const seen: Array<[string, boolean]> = [];
        pane.onAfterNavigate = () => seen.push([`${pane.book}.${pane.chapter}`, pane.loading]);
        const held = deferred<{ persons: never[]; places: never[]; events: never[] }>();
        db.getEntitiesForChapter.mockImplementationOnce(() => held.promise);
        const move = pane.navigateToChapter(3);
        await vi.waitFor(() => expect(db.getEntitiesForChapter).toHaveBeenCalledTimes(2));
        expect(pane.loading).toBe(false);
        expect(await Promise.race([move.then(() => 'resolved'), flush().then(() => 'still pending')])).toBe('resolved');
        expect(seen).toEqual([['Gen.3', false]]);
        held.resolve({ persons: [], places: [], events: [] });
    });

    it('navigateTo onto the passage on screen, with nothing in flight, resolves true without reading', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        db.getBookList.mockClear();
        db.getChapterList.mockClear();
        db.getChapter.mockClear();
        expect(await pane.navigateTo('Gen', 2)).toBe(true);
        expect(db.getBookList).not.toHaveBeenCalled();
        expect(db.getChapterList).not.toHaveBeenCalled();
        expect(db.getChapter).not.toHaveBeenCalled();
    });
});

describe('toLocation is the passage that landed (issue #534)', () => {
    const at = (book: string, chapter: number, translation = 'KJV') => ({ book, chapter, translation });

    it('while a same-book move is held', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const read = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => read.promise);
        const move = pane.navigateToChapter(3);
        expect(pane.chapter).toBe(3);
        expect(pane.toLocation()).toEqual(at('Gen', 2));
        read.resolve([verse('KJV', 'Gen', 3)]);
        await move;
        expect(pane.toLocation()).toEqual(at('Gen', 3));
    });

    it('while a move to another book is held after its lists arrived', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const read = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => read.promise);
        const move = pane.navigateTo('Exod', 1);
        await vi.waitFor(() => expect(pane.book).toBe('Exod'));
        expect(pane.toLocation()).toEqual(at('Gen', 2));
        read.resolve([verse('KJV', 'Exod', 1)]);
        await move;
        expect(pane.toLocation()).toEqual(at('Exod', 1));
    });

    it('after that move\'s read fails', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const pane = await makePane({ book: 'Gen', chapter: 2 });
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await pane.navigateTo('Exod', 1);
            expect(pane.toLocation()).toEqual(at('Gen', 2));
        } finally {
            error.mockRestore();
        }
    });

    it('after a move overtaken by another that lands', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const read = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => read.promise);
        const first = pane.navigateTo('Exod', 1);
        await vi.waitFor(() => expect(pane.book).toBe('Exod'));
        await pane.navigateTo('Ps', 3);
        read.resolve([verse('KJV', 'Exod', 1)]);
        await first;
        expect(pane.toLocation()).toEqual(at('Ps', 3));
    });

    it('before the first load lands, and after it fails, is the passage asked for', async () => {
        const read = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => read.promise);
        const pane = new PaneState({ book: 'Exod', chapter: 2, translation: 'OEB' });
        const boot = pane.load();
        expect(pane.toLocation()).toEqual(at('Exod', 2, 'OEB'));
        read.resolve([verse('OEB', 'Exod', 2)]);
        await boot;

        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            db.getBookList.mockRejectedValueOnce(new Error('disk'));
            const failed = new PaneState({ book: 'Ps', chapter: 3 });
            await failed.load();
            expect(failed.toLocation()).toEqual(at('Ps', 3));
        } finally {
            error.mockRestore();
        }
    });

    it('is a plain object that shares nothing with later state', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        const saved = pane.toLocation();
        expect(Object.getPrototypeOf(saved)).toBe(Object.prototype);
        expect(pane.toLocation()).not.toBe(saved);
        await pane.navigateTo('Exod', 1);
        expect(saved).toEqual(at('Gen', 2));
        expect(structuredClone(pane.toLocation())).toEqual(at('Exod', 1));
    });

    it('after a move that landed on a book the translation does not have', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 2 });
        await pane.goTo({ book: 'Xyz', chapter: 1 });
        expect(pane.loading).toBe(false);
        expect(pane.verses).toEqual([]);
        expect(pane.toLocation()).toEqual(at('Gen', 2));
    });
});

describe('PaneState loading gate and enrichment', () => {
    const ents = (personId: string) => ({ persons: [{ id: personId }], places: [], events: [] });

    it('loading stays true until the first annotation emission for the new book', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        let emit: ((a: unknown[]) => void) | undefined;
        db.observeAnnotationsForBook.mockImplementationOnce(() => ({
            subscribe: (obs: { next: (a: unknown[]) => void }) => {
                emit = obs.next;
                return { unsubscribe };
            },
        }));
        const nav = pane.navigateToBook('Exod');
        await vi.waitFor(() => expect(emit).toBeDefined());
        expect(pane.loading).toBe(true);
        emit!([]);
        await nav;
        expect(pane.loading).toBe(false);
    });

    it('a new chapter shows none of the old chapter\'s people while its own are read', async () => {
        db.getEntitiesForChapter.mockResolvedValueOnce(ents('adam'));
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('adam')));

        const next = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => next.promise);
        await pane.navigateToChapter(2);
        await vi.waitFor(() => expect(db.getEntitiesForChapter).toHaveBeenCalledTimes(2));
        expect(pane.loading).toBe(false);
        expect(pane.enrichment).toBeNull();
        next.resolve(ents('cain'));
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('cain')));
    });

    it('an enrichment result for a superseded load is discarded', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        db.getEntitiesForChapter.mockClear();
        const stale = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => stale.promise).mockResolvedValueOnce(ents('seth'));
        const nav2 = pane.navigateToChapter(2);
        await vi.waitFor(() => expect(db.getEntitiesForChapter).toHaveBeenCalledTimes(1));
        await nav2;
        await pane.navigateToChapter(3);
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('seth')));
        stale.resolve(ents('abel'));
        await flush();
        expect(pane.enrichment).toEqual(ents('seth'));
    });

    it('refreshEnrichment commits for the chapter on screen, and not after a newer load began', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        db.getEntitiesForChapter.mockResolvedValueOnce(ents('noah'));
        await pane.refreshEnrichment();
        expect(pane.enrichment).toEqual(ents('noah'));

        const stale = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => stale.promise);
        const refresh = pane.refreshEnrichment();
        await pane.navigateToChapter(2);
        stale.resolve(ents('ham'));
        await refresh;
        expect(pane.enrichment).not.toEqual(ents('ham'));
    });

    it('refreshEnrichment called mid-move does not commit the old chapter over the new one', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        // A dataset lands while the move to chapter 2 is still reading
        const chapter2 = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => chapter2.promise);
        const move = pane.navigateToChapter(2);
        const oldQuery = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => oldQuery.promise);
        const refresh = pane.refreshEnrichment();
        expect(db.getEntitiesForChapter).toHaveBeenLastCalledWith(['Gen.1.1']);

        db.getEntitiesForChapter.mockResolvedValueOnce(ents('ham'));
        chapter2.resolve([verse('KJV', 'Gen', 2)]);
        await move;
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('ham')));
        expect(db.getEntitiesForChapter).toHaveBeenLastCalledWith(['Gen.2.1']);

        oldQuery.resolve(ents('noah'));
        await refresh;
        expect(pane.enrichment).toEqual(ents('ham'));
    });

    // Each chapter's people are named after its first verse
    const perChapter = () => db.getEntitiesForChapter.mockImplementation(async (ids: string[]) => ents(ids[0]));

    it('when the new chapter\'s people cannot be read, the old chapter\'s are not shown under it', async () => {
        perChapter();
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // Nor on the second try
        db.getEntitiesForChapter.mockRejectedValueOnce(new Error('disk')).mockRejectedValueOnce(new Error('disk'));
        await pane.navigateTo('Exod', 1);
        expectShowing(pane, 'KJV:Exod.1');
        await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
        warn.mockRestore();
        expect(pane.enrichment).toBeNull();
    });

    it('a read of the chapter\'s people that fails once is made again, and they arrive', async () => {
        perChapter();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        db.getEntitiesForChapter.mockRejectedValueOnce(new Error('aborted'));
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    it('a failed read is not made again for a chapter the reader has left', async () => {
        perChapter();
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));

        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        let fail!: (err: Error) => void;
        db.getEntitiesForChapter.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
        await pane.navigateToChapter(2);
        await pane.navigateToChapter(3);
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.3.1')));
        db.getEntitiesForChapter.mockClear();
        fail(new Error('aborted'));
        await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
        warn.mockRestore();
        expect(db.getEntitiesForChapter).not.toHaveBeenCalled();
        expect(pane.enrichment).toEqual(ents('Gen.3.1'));
    });

    it('while the datasets land one by one, a read that began earlier and ends last does not take people away', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        // The people are in and the places are not: this read finds only the first, and is slow
        const early = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => early.promise);
        const first = pane.refreshEnrichment();
        const whole = { persons: [{ id: 'adam' }], places: [{ id: 'eden' }], events: [{ id: 'fall' }] };
        db.getEntitiesForChapter.mockResolvedValueOnce(whole);
        await pane.refreshEnrichment();
        expect(pane.enrichment).toEqual(whole);
        early.resolve(ents('adam'));
        await first;
        expect(pane.enrichment).toEqual(whole);
    });

    it('how the newest read went is what counts, however late an earlier one fails', async () => {
        perChapter();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        db.getEntitiesForChapter.mockRejectedValueOnce(new Error('aborted'));
        let failAgain!: (err: Error) => void;
        db.getEntitiesForChapter.mockImplementationOnce(() => new Promise((_, reject) => { failAgain = reject; }));
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(failAgain).toBeDefined());
        expect(pane.enrichmentRead).toBe('reading');
        await pane.refreshEnrichment();
        expect(pane.enrichmentRead).toBe('done');
        failAgain(new Error('aborted'));
        await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
        expect(pane.enrichmentRead).toBe('done');

        db.getEntitiesForChapter.mockRejectedValueOnce(new Error('disk')).mockRejectedValueOnce(new Error('disk'));
        await expect(pane.refreshEnrichment()).rejects.toThrow('disk');
        expect(pane.enrichmentRead).toBe('failed');
        // The next chapter starts afresh
        await pane.navigateToChapter(2);
        await vi.waitFor(() => expect(pane.enrichmentRead).toBe('done'));
        warn.mockRestore();
    });

    it('an empty chapter shows none of the previous chapter\'s people', async () => {
        perChapter();
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));

        await pane.goTo({ book: 'Deut', chapter: 7 }, { silent: true });
        expect(pane.verses).toEqual([]);
        expect(pane.enrichment).toBeNull();
    });

    it('a move that fails keeps the chapter on screen and its people', async () => {
        perChapter();
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));

        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        await pane.navigateTo('Exod', 1);
        error.mockRestore();
        expectShowing(pane, 'KJV:Gen.1');
        expect(pane.loadError).toBe(true);
        expect(pane.enrichment).toEqual(ents('Gen.1.1'));
        await flush();
        expect(pane.enrichment).toEqual(ents('Gen.1.1'));
    });

    it('the same chapter read again keeps its people until the new read lands', async () => {
        perChapter();
        const pane = await makePane({ book: 'Exod', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Exod.1.1')));

        const reread = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => reread.promise);
        await pane.goTo({ book: 'Exod', chapter: 1 });
        expect(pane.enrichment).toEqual(ents('Exod.1.1'));
        reread.resolve(ents('again'));
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('again')));

        const other = deferred<ReturnType<typeof ents>>();
        db.getEntitiesForChapter.mockImplementationOnce(() => other.promise);
        await pane.switchTranslation('OEB');
        expectShowing(pane, 'OEB:Exod.1');
        expect(pane.enrichment).toEqual(ents('again'));
        other.resolve(ents('oeb'));
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('oeb')));
    });

    it('the same chapter read again with no verses keeps none of its people', async () => {
        perChapter();
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await vi.waitFor(() => expect(pane.enrichment).toEqual(ents('Gen.1.1')));

        // YLT has no verses on the device: the switch lands on Gen 1, empty
        await pane.switchTranslation('YLT');
        expect([pane.translation, pane.book, pane.chapter]).toEqual(['YLT', 'Gen', 1]);
        expect(pane.verses).toEqual([]);
        expect(pane.enrichment).toBeNull();
    });
});

describe('PaneState annotation subscription', () => {
    it('subscribes once per book, not per chapter', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        await pane.navigateToChapter(2);
        await pane.navigateToChapter(3);
        expect(db.observeAnnotationsForBook).toHaveBeenCalledTimes(1);
        await pane.navigateToBook('Exod');
        expect(db.observeAnnotationsForBook).toHaveBeenCalledTimes(2);
        expect(unsubscribe).toHaveBeenCalledTimes(1); // old book's sub torn down
    });

    it('dispose tears the subscription down', async () => {
        const pane = await makePane();
        unsubscribe.mockClear();
        pane.dispose();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('closing a pane mid-load must not resurrect the subscription (#186)', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const slow = deferred<VerseRecord[]>();
        db.getChapter.mockImplementationOnce(() => slow.promise);
        const nav = pane.navigateToChapter(2); // now awaiting getChapter
        pane.dispose();
        db.observeAnnotationsForBook.mockClear();

        slow.resolve([verse('KJV', 'Gen', 2)]);
        await nav;

        expect(db.observeAnnotationsForBook).not.toHaveBeenCalled();
        expect(pane.loading).toBe(true); // the load was abandoned, not completed
    });

    it('a load started after dispose never subscribes either', async () => {
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        pane.dispose();
        db.observeAnnotationsForBook.mockClear();
        db.getChapter.mockClear();
        await pane.navigateToBook('Exod');
        expect(db.getChapter).not.toHaveBeenCalled();
        expect(db.observeAnnotationsForBook).not.toHaveBeenCalled();
    });
});

describe('restoreSplitLayout migration matrix', () => {
    const loc = (book: string): PaneLocation => ({ book, chapter: 1, translation: 'KJV' });

    it('returns defaults when nothing is persisted anywhere', async () => {
        expect(await restoreSplitLayout()).toEqual({
            extraLocations: [], leadLocation: null, weights: [], syncScroll: false, scrolls: [],
            showRefs: false, showDivergence: true, mapOpen: false, showEntities: false,
        });
    });

    it('reads a full modern payload, excluding pane 0 from extraLocations', async () => {
        db.getKv.mockResolvedValue({
            count: 3,
            locations: [loc('Gen'), loc('Exod'), loc('Ps')],
            weights: [1, 2, 1], syncScroll: true, scrolls: [0, 0.5, 1],
            showRefs: false, showDivergence: false, mapOpen: true,
        });
        const r = await restoreSplitLayout();
        expect(r.extraLocations.map((l) => l.book)).toEqual(['Exod', 'Ps']);
        expect(r.leadLocation).toEqual(loc('Gen'));
        expect(r.weights).toEqual([1, 2, 1]);
        expect(r.syncScroll).toBe(true);
        expect(r.scrolls).toEqual([0, 0.5, 1]);
        expect(r.showRefs).toBe(false);
        expect(r.showDivergence).toBe(false);
        expect(r.mapOpen).toBe(true);
    });

    it('caps restored panes at 3 even if the payload claims more', async () => {
        db.getKv.mockResolvedValue({
            count: 5,
            locations: [loc('Gen'), loc('Exod'), loc('Ps'), loc('Isa'), loc('Mal')],
        });
        const r = await restoreSplitLayout();
        expect(r.extraLocations.map((l) => l.book)).toEqual(['Exod', 'Ps']);
    });

    it('fills defaults for pre-split-completion payloads (no weights/toggles)', async () => {
        db.getKv.mockResolvedValue({ count: 2, locations: [loc('Gen'), loc('Exod')] });
        const r = await restoreSplitLayout();
        expect(r.extraLocations.map((l) => l.book)).toEqual(['Exod']);
        expect(r.weights).toEqual([]);
        expect(r.syncScroll).toBe(false);
        expect(r.showRefs).toBe(false);
        expect(r.showDivergence).toBe(true);
        expect(r.mapOpen).toBe(false);
    });

    it('migrates the pre-v18 localStorage payload into kv exactly once', async () => {
        const legacy = { count: 2, locations: [loc('Gen'), loc('Ps')] };
        backing.set('codex:splitPanes', JSON.stringify(legacy));
        const r = await restoreSplitLayout();
        expect(r.extraLocations.map((l) => l.book)).toEqual(['Ps']);
        expect(db.setKv).toHaveBeenCalledWith('splitPanes', legacy);
        expect(backing.has('codex:splitPanes')).toBe(false);
    });

    it('kv wins over a lingering legacy payload', async () => {
        db.getKv.mockResolvedValue({ count: 1, locations: [loc('Gen')] });
        backing.set('codex:splitPanes', JSON.stringify({ count: 2, locations: [loc('Gen'), loc('Ps')] }));
        const r = await restoreSplitLayout();
        expect(r.extraLocations).toEqual([]);
        expect(backing.has('codex:splitPanes')).toBe(true); // untouched
    });

    it('a corrupt legacy payload degrades to defaults instead of throwing', async () => {
        backing.set('codex:splitPanes', '{not json');
        expect((await restoreSplitLayout()).extraLocations).toEqual([]);
    });

    it('a rejecting kv read degrades to defaults instead of throwing', async () => {
        db.getKv.mockRejectedValue(new Error('quota'));
        const r = await restoreSplitLayout();
        expect(r.extraLocations).toEqual([]);
        expect(r.leadLocation).toBeNull();
    });

    it('a toggles-only stub has no lead location to resume', async () => {
        db.getKv.mockResolvedValue({ count: 1, locations: [], syncScroll: true });
        expect((await restoreSplitLayout()).leadLocation).toBeNull();
    });

    it('persistSplitPanes derives count and warns on write failures instead of throwing', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const quota = new Error('quota');
        db.setKv.mockRejectedValue(quota);
        persistSplitPanes({
            locations: [loc('Gen'), loc('Exod')], weights: [1, 1], syncScroll: false,
            scrolls: [0, 0], showRefs: true, showDivergence: true, mapOpen: false, showEntities: false,
        });
        expect(db.setKv).toHaveBeenCalledWith('splitPanes', expect.objectContaining({ count: 2 }));
        await Promise.resolve(); // the rejection must be handled, not unhandled
        await Promise.resolve();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('[split]'), quota);
        warn.mockRestore();
    });
});

describe('split toggles (Settings surface)', () => {
    const loc = (book: string): PaneLocation => ({ book, chapter: 1, translation: 'KJV' });

    it('getSplitToggles returns just the three toggles, with defaults', async () => {
        expect(await getSplitToggles()).toEqual({ syncScroll: false, showRefs: false, showDivergence: true });
    });

    it('updateSplitToggles merges into an existing payload without touching layout', async () => {
        const existing = {
            count: 2, locations: [loc('Gen'), loc('Exod')],
            weights: [1, 2], syncScroll: false, scrolls: [0, 0.5],
            showRefs: true, showDivergence: true, mapOpen: true,
        };
        db.getKv.mockResolvedValue(existing);
        await updateSplitToggles({ showRefs: false });
        expect(db.setKv).toHaveBeenCalledWith('splitPanes', { ...existing, showRefs: false });
    });

    it('updateSplitToggles writes a locations-free stub when nothing is persisted yet', async () => {
        await updateSplitToggles({ syncScroll: true });
        expect(db.setKv).toHaveBeenCalledWith('splitPanes', { count: 1, locations: [], syncScroll: true });
    });

    it('a stub payload restores as an empty layout with the saved toggle', async () => {
        db.getKv.mockResolvedValue({ count: 1, locations: [], syncScroll: true });
        const r = await restoreSplitLayout();
        expect(r.extraLocations).toEqual([]);
        expect(r.syncScroll).toBe(true);
    });

    it('updateSplitToggles swallows read and write failures', async () => {
        db.getKv.mockRejectedValue(new Error('quota'));
        await expect(updateSplitToggles({ showDivergence: false })).resolves.toBeUndefined();
        db.getKv.mockResolvedValue(undefined);
        db.setKv.mockRejectedValue(new Error('quota'));
        await expect(updateSplitToggles({ showDivergence: false })).resolves.toBeUndefined();
    });
});

describe('PaneState says when a move has landed (issue #557)', () => {
    /** `book.chapter`, with `=` for a landing that kept the passage. */
    function trackArrivals(pane: PaneState): string[] {
        const seen: string[] = [];
        pane.onArrive = (moved) => {
            expect(pane.loading).toBe(false);
            seen.push(`${moved ? '' : '='}${pane.book}.${pane.chapter}`);
        };
        return seen;
    }

    it('every kind of move, a silent one too, and not opening a pane', async () => {
        const pane = new PaneState({ book: 'Gen', chapter: 1 });
        const seen = trackArrivals(pane);
        await pane.load();
        await pane.start({ book: 'Gen', chapter: 1, translation: 'KJV' });
        expect(seen).toEqual([]);
        await pane.nextChapter();
        await pane.prevChapter();
        await pane.navigateToChapter(3);
        await pane.navigateToBook('Exod');
        await pane.navigateTo('Ps', 5);
        await pane.goTo({ book: 'Gen', chapter: 2 });
        await pane.goTo({ book: 'Exod', chapter: 2 }, { silent: true });
        expect(seen).toEqual(['Gen.2', 'Gen.1', 'Gen.3', 'Exod.1', 'Ps.5', 'Gen.2', 'Exod.2']);
    });

    it('a translation switch is a move only when it leaves the passage', async () => {
        const pane = await makePane({ book: 'Exod', chapter: 2 });
        const seen = trackArrivals(pane);
        await pane.switchTranslation('OEB');
        expect(seen).toEqual(['=Exod.2']);
        await pane.switchTranslation('WEB');
        expect(seen).toEqual(['=Exod.2', 'Exod.1']);
        await pane.goTo({ book: 'Deut', chapter: 7 });
        await pane.switchTranslation('KJV');
        expect(seen).toEqual(['=Exod.2', 'Exod.1', 'Deut.7', 'Gen.1']);
    });

    it('a translation switch that overtakes a move and lands on its chapter counts as that move', async () => {
        const pane = await makePane({ book: 'Exod', chapter: 1 });
        const seen = trackArrivals(pane);
        const overtaken = pane.nextChapter();
        await Promise.all([overtaken, pane.switchTranslation('OEB')]);
        expect(pane.toLocation()).toEqual({ book: 'Exod', chapter: 2, translation: 'OEB' });
        expect(seen).toEqual(['Exod.2']);
    });

    it('not a move that fails, nor one that is overtaken', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const pane = await makePane({ book: 'Gen', chapter: 1 });
        const seen = trackArrivals(pane);
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        await pane.nextChapter();
        expect(seen).toEqual([]);
        await Promise.all([pane.navigateToChapter(2), pane.navigateToChapter(3)]);
        expect(seen).toEqual(['Gen.3']);
        error.mockRestore();
    });
});
