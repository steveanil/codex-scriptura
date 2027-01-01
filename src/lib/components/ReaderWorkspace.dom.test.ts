// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import type { VerseRecord } from '@codex-scriptura/core';
import { tick } from 'svelte';

// Pins how the workspace routes "go to this passage" (issue #362): which
// moves record history, which persist settings and the URL, which pane
// moves and which verse flashes. Every move of pane 0 ends with the URL
// and the saved location on the chapter shown (issues #471, #520). ReaderPane, the sidebar and the preview
// card are stubs that only raise the callbacks; PaneState and navHistory
// are real.

const CANON: Record<string, Record<string, number[]>> = {
    KJV: { Gen: [1, 2, 3], Exod: [1, 2], Ps: [1, 2, 3, 4, 5] },
    WEB: { Gen: [1, 2, 3], Exod: [1, 2], Ps: [1, 2, 3, 4, 5] },
};

const kv = vi.hoisted(() => new Map<string, unknown>());
const db = vi.hoisted(() => ({
    getChapter: vi.fn(),
    getBookList: vi.fn(),
    getChapterList: vi.fn(),
    observeAnnotationsForBook: vi.fn(),
    getEntitiesForChapter: vi.fn(),
    getKv: vi.fn(),
    setKv: vi.fn(),
    saveAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@codex-scriptura/db')>()),
    ...db,
}));

type AfterNav = (nav: { to: { url: URL } | null; type: string }) => Promise<void>;
const routing = vi.hoisted(() => ({
    afterNavigate: undefined as undefined | AfterNav,
    onNavigate: undefined as undefined | ((nav: { to: { url: URL; route: { id: string | null } } | null }) => void),
}));
vi.mock('$app/navigation', () => ({
    goto: vi.fn(),
    afterNavigate: (fn: AfterNav) => { routing.afterNavigate = fn; },
    onNavigate: (fn: NonNullable<typeof routing.onNavigate>) => { routing.onNavigate = fn; },
}));

const prefs = vi.hoisted(() => ({
    value: { activeTranslation: 'KJV', lastBook: 'Gen', lastChapter: 1, reader: {}, highlightPresets: [] } as Record<string, unknown>,
    update: vi.fn(),
}));
vi.mock('$lib/stores/preferences.svelte', () => ({ preferences: prefs }));

const library = vi.hoisted(() => {
    const catalog = [
        { id: 'KJV', abbreviation: 'KJV', name: 'King James Version' },
        { id: 'WEB', abbreviation: 'WEB', name: 'World English Bible' },
    ];
    return {
        translationLibrary: {
            catalog,
            isInstalled: () => true,
            state: () => ({}),
            refresh: async () => {},
            installedCoverage: async () => catalog.map((t) => ({ ...t, books: ['Gen', 'Exod', 'Ps'] })),
        },
        requestPaneTranslation: vi.fn(),
    };
});
vi.mock('$lib/stores/translationLibrary.svelte', () => library);

vi.mock('$lib/components/ReaderPane.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/ReaderPaneStub.svelte')).default }));
vi.mock('$lib/components/AnnotationSidebar.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/AnnotationSidebarStub.svelte')).default }));
vi.mock('$lib/components/VersePreviewCard.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/VersePreviewCardStub.svelte')).default }));
vi.mock('$lib/components/PaneHeader.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/PaneHeaderStub.svelte')).default }));
vi.mock('$lib/components/PassagePicker.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));
vi.mock('$lib/components/ScratchPad.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));

import ReaderWorkspace from './ReaderWorkspace.svelte';
import { navHistory } from '$lib/stores/navHistory.svelte';
import { ui } from '$lib/stores/ui.svelte';
import { toast } from '$lib/stores/toast.svelte';
import { announcer } from '$lib/stores/announcer.svelte';
import { readerOpened } from '$lib/reader/opening';
import { stubLog } from '../../../tests/stubs/reader/log';

// bind:clientWidth needs one; jsdom has none.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

function verse(t: string, b: string, c: number): VerseRecord {
    return { id: `${t}:${b}.${c}.1`, translationId: t, book: b, chapter: c, verse: 1, osisId: `${b}.${c}.1`, text: 'x' };
}

beforeEach(() => {
    vi.clearAllMocks();
    kv.clear();
    stubLog.flashes = [];
    stubLog.scrolls = [];
    stubLog.resumes = [];
    stubLog.reading = undefined;
    navHistory.clear();
    ui.annotationSidebarOpen = false;
    window.history.replaceState(null, '', '/read?book=Gen&chapter=1');
    db.getBookList.mockImplementation(async (t: string) => Object.keys(CANON[t] ?? {}));
    db.getChapterList.mockImplementation(async (t: string, b: string) => CANON[t]?.[b] ?? []);
    db.getChapter.mockImplementation(async (t: string, b: string, c: number) =>
        (CANON[t]?.[b] ?? []).includes(c) ? [verse(t, b, c)] : []);
    db.getEntitiesForChapter.mockResolvedValue({ persons: [], places: [], events: [] });
    db.observeAnnotationsForBook.mockImplementation(() => ({
        subscribe: (obs: { next: (a: unknown[]) => void }) => {
            obs.next([]);
            return { unsubscribe: () => {} };
        },
    }));
    db.getKv.mockImplementation(async (k: string) => kv.get(k));
    db.setKv.mockResolvedValue(undefined);
});
afterEach(cleanup);

const panes = () => screen.getAllByTestId('pane');
const locations = () => panes().map((p) => p.dataset.loc);
const visited = () => navHistory.entries.map((e) => `${e.book}.${e.chapter}`);
const splitWrites = () => db.setKv.mock.calls.filter(([k]) => k === 'splitPanes').map(([, v]) => v);

/** Wait until pane 0 has fully loaded Genesis 1 again, hooks and all. */
async function backAtGenesis1() {
    await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Gen', 1));
    await waitFor(() => expect(panes()[0].dataset.loading).toBe('false'));
    await new Promise((r) => setTimeout(r, 0));
    expect(locations()).toEqual(['KJV:Gen.1']);
}

/** Mount the workspace and wait for boot (pane 0 and any restored panes) to finish. */
async function boot(expected: string[]) {
    render(ReaderWorkspace);
    await waitFor(() => expect(db.getKv).toHaveBeenCalledWith('splitPanes'));
    await waitFor(() => expect(locations()).toEqual(expected));
    await waitFor(() => expect(panes().map((p) => p.dataset.loading)).toEqual(expected.map(() => 'false')));
    // Boot persists nothing it navigates to; start counting from here.
    db.setKv.mockClear();
    prefs.update.mockClear();
}

/** Hold the next chapter read of book.chapter until released. */
function holdChapter(book: string, chapter: number) {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const real = db.getChapter.getMockImplementation()!;
    db.getChapter.mockImplementation(async (t: string, b: string, c: number) => {
        if (b === book && c === chapter) {
            db.getChapter.mockImplementation(real);
            await held;
        }
        return real(t, b, c);
    });
    return release;
}
const settle = async () => {
    for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => setTimeout(r, 120));
};

describe('what waits for the reader to open (issue #562)', () => {
    /** Whether the background installs, which the layout starts after this, may begin. */
    async function mayInstall() {
        let opened = false;
        void readerOpened().then(() => { opened = true; });
        await settle();
        return opened;
    }

    it('the background installs, until every restored pane shows its chapter', async () => {
        kv.set('splitPanes', { count: 2, locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 2, translation: 'WEB' }] });
        const releaseLead = holdChapter('Gen', 1);
        render(ReaderWorkspace);
        expect(await mayInstall()).toBe(false);
        const releaseSecond = holdChapter('Ps', 2);
        releaseLead();
        expect(await mayInstall()).toBe(false);
        releaseSecond();
        expect(await mayInstall()).toBe(true);
        expect(locations()).toEqual(['KJV:Gen.1', 'WEB:Ps.2']);
    });

    it('not a reader whose first chapter cannot be read, nor one that is gone', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        render(ReaderWorkspace);
        expect(await mayInstall()).toBe(true);
        error.mockRestore();
        cleanup();

        const release = holdChapter('Gen', 1);
        const { unmount } = render(ReaderWorkspace);
        expect(await mayInstall()).toBe(false);
        unmount();
        expect(await mayInstall()).toBe(true);
        release();
    });
});

describe('ReaderWorkspace navigation (issue #362)', () => {
    it('a cross-reference in pane 0 records both ends, persists settings and the URL, and flashes the verse', async () => {
        await boot(['KJV:Gen.1']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(stubLog.flashes).toEqual(['KJV:Exod.2:3']));
        expect(locations()).toEqual(['KJV:Exod.2']);
        expect(visited()).toEqual(['Gen.1', 'Exod.2']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Exod', lastChapter: 2 });
        expect(window.location.search).toBe('?book=Exod&chapter=2');
        expect(splitWrites()).toHaveLength(1);
    });

    it('a cross-reference whose chapter read fails leaves pane 0 where it was, persists nothing and says so', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
        toast.items = [];
        try {
            await boot(['KJV:Gen.1']);
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await fireEvent.click(within(panes()[0]).getByText('xref'));
            await waitFor(() => expect(toast.items.map((t) => t.message)).toContain('That passage could not be loaded'));
            expect(locations()).toEqual(['KJV:Gen.1']);
            expect(panes()[0].dataset.loading).toBe('false');
            expect(prefs.update).not.toHaveBeenCalled();
            expect(window.location.search).toBe('?book=Gen&chapter=1');
            expect(splitWrites()).toEqual([]);
            await nextFrame();
            expect(stubLog.flashes).toEqual([]);
        } finally {
            error.mockRestore();
        }
    });

    it('a Back whose chapter read fails stays put and applies none of the entry\'s scroll', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
        toast.items = [];
        try {
            await boot(['KJV:Gen.1']);
            const scrollEl = () => panes()[0] as HTMLElement;
            scrollEl().scrollTop = 120;
            await fireEvent.click(within(panes()[0]).getByText('xref'));
            await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
            expect(navHistory.entries[0].scrollTop).toBe(120);
            scrollEl().scrollTop = 0;
            await nextFrame();

            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(toast.items.map((t) => t.message)).toContain('That passage could not be loaded'));
            await nextFrame();
            expect(locations()).toEqual(['KJV:Exod.2']);
            expect(scrollEl().scrollTop).toBe(0);
        } finally {
            error.mockRestore();
        }
    });

    it('a cross-reference in an extra pane moves that pane and persists only the split layout, byte for byte', async () => {
        kv.set('splitPanes', {
            count: 2,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 1, translation: 'WEB' }],
        });
        await boot(['KJV:Gen.1', 'WEB:Ps.1']);
        await fireEvent.click(within(panes()[1]).getByText('xref'));
        await waitFor(() => expect(stubLog.flashes).toEqual(['WEB:Exod.2:3']));
        expect(locations()).toEqual(['KJV:Gen.1', 'WEB:Exod.2']);
        expect(visited()).toEqual([]);
        expect(prefs.update).not.toHaveBeenCalled();
        expect(splitWrites().map((v) => JSON.stringify(v))).toEqual([JSON.stringify({
            count: 2,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Exod', chapter: 2, translation: 'WEB' }],
            weights: [1, 1],
            syncScroll: false,
            scrolls: [0, 0],
            showRefs: false,
            showDivergence: true,
            mapOpen: false,
            showEntities: false,
        })]);
    });

    it('going back records nothing but brings settings and the URL along', async () => {
        await boot(['KJV:Gen.1']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
        prefs.update.mockClear();
        db.setKv.mockClear();
        db.getChapter.mockClear();

        await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
        await backAtGenesis1();
        expect(visited()).toEqual(['Gen.1', 'Exod.2']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Gen', lastChapter: 1 });
        expect(splitWrites()).toHaveLength(1);
        expect(window.location.search).toBe('?book=Gen&chapter=1');
    });

    it('a breadcrumb jump records both ends and brings settings and the URL along', async () => {
        await boot(['KJV:Gen.1']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
        prefs.update.mockClear();
        db.setKv.mockClear();
        db.getChapter.mockClear();

        await fireEvent.click(screen.getByRole('button', { name: 'Genesis 1' }));
        await backAtGenesis1();
        expect(visited()).toEqual(['Gen.1', 'Exod.2']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Gen', lastChapter: 1 });
        expect(splitWrites()).toHaveLength(1);
        expect(window.location.search).toBe('?book=Gen&chapter=1');
        // Both ends were visited: going back from here lands on Exodus 2
        expect(navHistory.goBack()).toMatchObject({ book: 'Exod', chapter: 2 });
    });

    it('Back and the trail go on at the verse a keyboard reader left, and at the scroll place for anyone else (issue #515)', async () => {
        await boot(['KJV:Gen.1']);
        stubLog.reading = 24;
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
        stubLog.reading = undefined;
        await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
        await backAtGenesis1();
        await waitFor(() => expect(stubLog.resumes).toEqual(['KJV:Gen.1:24']));

        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(locations()).toEqual(['KJV:Exod.2']));
        await fireEvent.click(await screen.findByRole('button', { name: 'Genesis 1' }));
        await backAtGenesis1();
        await waitFor(() => expect(stubLog.resumes).toEqual(['KJV:Gen.1:24', 'KJV:Gen.1:scroll place']));
    });

    it("the browser's Back or Forward moves pane 0 without recording, saves the location, and flashes the #verse- anchor", async () => {
        await boot(['KJV:Gen.1']);
        window.history.replaceState(null, '', '/read?book=Ps&chapter=3#verse-7');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-7') }, type: 'popstate' });
        expect(locations()).toEqual(['KJV:Ps.3']);
        expect(visited()).toEqual([]);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Ps', lastChapter: 3 });
        expect(window.location.search + window.location.hash).toBe('?book=Ps&chapter=3#verse-7');
        await waitFor(() => expect(stubLog.flashes).toEqual(['KJV:Ps.3:7']));
    });

    it('a goto to a reader URL (the command palette) is a move: it records both ends and saves the location', async () => {
        await boot(['KJV:Gen.1']);
        window.history.pushState(null, '', '/read?book=Ps&chapter=3#verse-7');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-7') }, type: 'goto' });
        expect(locations()).toEqual(['KJV:Ps.3']);
        expect(visited()).toEqual(['Gen.1', 'Ps.3']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Ps', lastChapter: 3 });
        await waitFor(() => expect(stubLog.flashes).toEqual(['KJV:Ps.3:7']));
    });

    // SvelteKit's route announcer reads document.title one tick after a
    // navigation, before pane 0 has moved, so the title has to name the
    // passage the address asks for by then.
    describe('the title names the passage the address asks for (issue #520)', () => {
        const savedPrefs = { ...prefs.value };
        const realRefresh = library.translationLibrary.refresh;
        afterEach(() => {
            prefs.value = { ...savedPrefs };
            library.translationLibrary.refresh = realRefresh;
        });

        const title = () => document.title;
        function announce(path: string) {
            const url = new URL(`http://localhost${path}`);
            routing.onNavigate?.({ to: { url, route: { id: url.pathname } } });
        }
        /** Keep the boot from starting pane 0 until released, as a slow first read does. */
        function holdBoot() {
            let release!: () => void;
            const held = new Promise<void>((r) => { release = r; });
            library.translationLibrary.refresh = () => held;
            return release;
        }
        async function bootOn(path: string, expected: string) {
            window.history.replaceState(null, '', path);
            const release = holdBoot();
            render(ReaderWorkspace);
            await tick();
            expect(panes()[0].dataset.loading).toBe('true');
            const before = title();
            release();
            await waitFor(() => expect(locations()).toEqual([expected]));
            await waitFor(() => expect(panes()[0].dataset.loading).toBe('false'));
            return before;
        }
        async function jumpTo(path: string) {
            window.history.pushState(null, '', path);
            await routing.afterNavigate!({ to: { url: new URL(`http://localhost${path}`) }, type: 'goto' });
        }

        it('a reader opened on an address is titled with that passage before it has loaded', async () => {
            expect(await bootOn('/read?book=Exod&chapter=2', 'KJV:Exod.2')).toBe('Exodus 2 - Codex Scriptura');
            expect(title()).toBe('Exodus 2 - Codex Scriptura');
        });

        it('a reader opened on a bare address is titled with the last location before it has loaded', async () => {
            prefs.value = { ...savedPrefs, lastBook: 'Gen', lastChapter: 2 };
            expect(await bootOn('/read', 'KJV:Gen.2')).toBe('Genesis 2 - Codex Scriptura');
            expect(title()).toBe('Genesis 2 - Codex Scriptura');
        });

        it('a reader opened on a bare address is titled with the fixed startup passage before it has loaded', async () => {
            prefs.value = { ...savedPrefs, startup: { mode: 'fixed', book: 'Ps', chapter: 4 } };
            expect(await bootOn('/read', 'KJV:Ps.4')).toBe('Psalms 4 - Codex Scriptura');
            expect(title()).toBe('Psalms 4 - Codex Scriptura');
        });

        it('a palette jump is titled with its passage as soon as the navigation starts, and stays so once it lands', async () => {
            await boot(['KJV:Gen.1']);
            await jumpTo('/read?book=Gen&chapter=2');
            expect(title()).toBe('Genesis 2 - Codex Scriptura');

            const release = holdChapter('Ps', 3);
            announce('/read?book=Ps&chapter=3#verse-4');
            await tick();
            expect(locations()).toEqual(['KJV:Gen.2']);
            expect(title()).toBe('Psalms 3 - Codex Scriptura');

            window.history.pushState(null, '', '/read?book=Ps&chapter=3#verse-4');
            const landing = routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-4') }, type: 'goto' });
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Ps', 3));
            expect(title()).toBe('Psalms 3 - Codex Scriptura');
            release();
            await landing;
            await settle();
            expect(locations()).toEqual(['KJV:Ps.3']);
            expect(title()).toBe('Psalms 3 - Codex Scriptura');
        });

        it('a palette jump whose read fails is titled with the chapter still shown once it has failed', async () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                await boot(['KJV:Gen.1']);
                await jumpTo('/read?book=Gen&chapter=2');
                db.getChapter.mockRejectedValueOnce(new Error('disk'));
                announce('/read?book=Ps&chapter=3');
                await tick();
                expect(title()).toBe('Psalms 3 - Codex Scriptura');
                await jumpTo('/read?book=Ps&chapter=3');
                await settle();
                expect(locations()).toEqual(['KJV:Gen.2']);
                expect(title()).toBe('Genesis 2 - Codex Scriptura');
            } finally {
                error.mockRestore();
            }
        });

        it('a navigation to another page whose address has a book leaves the title alone', async () => {
            await boot(['KJV:Gen.1']);
            announce('/graph?book=Exod&chapter=2');
            await tick();
            expect(title()).toBe('Genesis 1 - Codex Scriptura');
        });

        it('a next-chapter move after a palette jump is titled with the chapter it goes to, while loading and after', async () => {
            await boot(['KJV:Gen.1']);
            announce('/read?book=Ps&chapter=3');
            await jumpTo('/read?book=Ps&chapter=3');
            await settle();
            expect(title()).toBe('Psalms 3 - Codex Scriptura');

            const release = holdChapter('Ps', 4);
            await fireEvent.click(screen.getByRole('button', { name: 'Next chapter' }));
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Ps', 4));
            expect(panes()[0].dataset.loading).toBe('true');
            expect(title()).toBe('Psalms 4 - Codex Scriptura');
            release();
            await settle();
            expect(locations()).toEqual(['KJV:Ps.4']);
            expect(title()).toBe('Psalms 4 - Codex Scriptura');
        });
    });

    describe('a history step that did not land writes nothing', () => {
        async function leaveForSearchWhileHeld(start: () => Promise<unknown>) {
            await boot(['KJV:Gen.1']);
            await fireEvent.click(within(panes()[0]).getByText('xref'));
            await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
            db.getChapter.mockClear();
            const release = holdChapter('Gen', 1);
            await start();
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Gen', 1));
            cleanup();
            window.history.replaceState(null, '', '/search?q=love&mode=topics');
            prefs.update.mockClear();
            db.setKv.mockClear();
            release();
            await settle();
            expect(window.location.pathname + window.location.search + window.location.hash).toBe('/search?q=love&mode=topics');
            expect(prefs.update).not.toHaveBeenCalled();
            expect(splitWrites()).toEqual([]);
        }

        it('Back, then the reader is left before its chapter is read', async () => {
            await leaveForSearchWhileHeld(() => fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true }));
        });

        it('a breadcrumb, then the reader is left before its chapter is read', async () => {
            await leaveForSearchWhileHeld(() => fireEvent.click(screen.getByRole('button', { name: 'Genesis 1' })));
        });

        it("the browser's Back, then the reader is left before its chapter is read", async () => {
            await leaveForSearchWhileHeld(async () => {
                window.history.replaceState(null, '', '/read?book=Gen&chapter=1');
                void routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Gen&chapter=1') }, type: 'popstate' });
            });
        });

        it('Back overtaken by another move writes only the move that landed and restores no scroll', async () => {
            await boot(['KJV:Gen.1']);
            const scrollEl = () => panes()[0] as HTMLElement;
            scrollEl().scrollTop = 120;
            await fireEvent.click(within(panes()[0]).getByText('xref'));
            await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
            expect(navHistory.entries[0].scrollTop).toBe(120);
            scrollEl().scrollTop = 0;

            db.getChapter.mockClear();
            const release = holdChapter('Gen', 1);
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Gen', 1));
            prefs.update.mockClear();
            db.setKv.mockClear();
            window.history.pushState(null, '', '/read?book=Ps&chapter=3');
            await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3') }, type: 'goto' });
            expect(locations()).toEqual(['KJV:Ps.3']);
            release();
            await settle();

            expect(locations()).toEqual(['KJV:Ps.3']);
            expect(prefs.update).toHaveBeenCalledTimes(1);
            expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Ps', lastChapter: 3 });
            expect(window.location.search + window.location.hash).toBe('?book=Ps&chapter=3');
            expect(splitWrites().map((v) => (v as { locations: unknown[] }).locations[0])).toEqual([{ book: 'Ps', chapter: 3, translation: 'KJV' }]);
            expect(scrollEl().scrollTop).toBe(0);
        });

        it('the passage an overtaken Back was loading never enters the trail, so the next Back lands where the reader was', async () => {
            await boot(['KJV:Gen.1']);
            const scrollEl = () => panes()[0] as HTMLElement;
            scrollEl().scrollTop = 120;
            await fireEvent.click(within(panes()[0]).getByText('xref'));
            await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
            scrollEl().scrollTop = 0;

            db.getChapter.mockClear();
            const release = holdChapter('Gen', 1);
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Gen', 1));
            window.history.pushState(null, '', '/read?book=Ps&chapter=3');
            await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3') }, type: 'goto' });
            expect(locations()).toEqual(['KJV:Ps.3']);
            release();
            await settle();

            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(panes()[0].dataset.loading).toBe('false'));
            await settle();
            expect(locations()).toEqual(['KJV:Exod.2']);
            expect(visited()).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);
            expect(navHistory.entries[0].scrollTop).toBe(120);
        });

        it('a navigation that arrives after the reader is gone is ignored', async () => {
            await boot(['KJV:Gen.1']);
            cleanup();
            db.setKv.mockClear();
            window.history.pushState(null, '', '/read?book=Ps&chapter=3');
            await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3') }, type: 'goto' });
            await settle();
            expect(db.setKv).not.toHaveBeenCalled();
            expect(prefs.update).not.toHaveBeenCalled();
            expect(visited()).toEqual([]);
        });
    });

    it('a step back drops the #verse- anchor of the chapter it leaves', async () => {
        await boot(['KJV:Gen.1']);
        window.history.pushState(null, '', '/read?book=Ps&chapter=3#verse-7');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-7') }, type: 'goto' });
        expect(locations()).toEqual(['KJV:Ps.3']);
        await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
        await backAtGenesis1();
        expect(window.location.pathname + window.location.search + window.location.hash).toBe('/read?book=Gen&chapter=1');
    });

    it("after the browser's Back, the reader's Back steps on from where the pane is", async () => {
        await boot(['KJV:Gen.1']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await waitFor(() => expect(visited()).toEqual(['Gen.1', 'Exod.2']));
        window.history.pushState(null, '', '/read?book=Ps&chapter=3');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3') }, type: 'goto' });
        expect(visited()).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);

        window.history.replaceState(null, '', '/read?book=Exod&chapter=2');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Exod&chapter=2') }, type: 'popstate' });
        expect(locations()).toEqual(['KJV:Exod.2']);
        db.getChapter.mockClear();
        await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
        await backAtGenesis1();
        expect(visited()).toEqual(['Gen.1', 'Exod.2', 'Ps.3']);
    });

    describe('the verse a pane was taken to, which a commentary opened there begins at (issue #635)', () => {
        const wentTo = (pane = 0) => panes()[pane].dataset.wentTo;
        const router = (path: string, type = 'goto') => routing.afterNavigate!({ to: { url: new URL(`http://localhost/read${path}`) }, type });
        const xref = (pane = 0) => fireEvent.click(within(panes()[pane]).getByText('xref'));

        it('is the one the address opens on, and goes with the chapter', async () => {
            window.history.replaceState(null, '', '/read?book=Ps&chapter=3#verse-7');
            await boot(['KJV:Ps.3']);
            expect(wentTo()).toBe('7 asked 1');
            await router('?book=Ps&chapter=4');
            expect(wentTo()).toBeUndefined();
        });

        it('a palette jump and a link are asked for, in the chapter on show too, and each time anew', async () => {
            await boot(['KJV:Gen.1']);
            await router('?book=Ps&chapter=3#verse-7');
            expect(wentTo()).toBe('7 asked 1');
            await router('?book=Ps&chapter=3#verse-7', 'link');
            expect(wentTo()).toBe('7 asked 2');
        });

        it("the browser's Back to an address with a verse in it is a return, not a request", async () => {
            await boot(['KJV:Gen.1']);
            await router('?book=Ps&chapter=3#verse-7', 'popstate');
            expect(wentTo()).toBe('7 in passing 1');
        });

        it('a cross-reference is asked for in another chapter, and only followed inside the one on show', async () => {
            await boot(['KJV:Gen.1']);
            await xref();
            await waitFor(() => expect(wentTo()).toBe('3 asked 1'));
            await xref();
            await waitFor(() => expect(wentTo()).toBe('3 in passing 2'));
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(locations()).toEqual(['KJV:Gen.1']));
            await waitFor(() => expect(wentTo()).toBeUndefined());
        });

        it('belongs to its pane: a reference and a picker verse in the second leave the first alone', async () => {
            kv.set('splitPanes', { count: 2, locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 1, translation: 'WEB' }] });
            await boot(['KJV:Gen.1', 'WEB:Ps.1']);
            await xref(1);
            await waitFor(() => expect(wentTo(1)).toBe('3 asked 1'));
            await fireEvent.click(within(screen.getAllByTestId('pane-header')[1]).getByText('picker verse'));
            expect(wentTo(1)).toBe('3 asked 2');
            expect(wentTo(0)).toBeUndefined();
        });

        it('is not noted for a chapter the pane fell back from, when the reader opens either', async () => {
            await boot(['KJV:Gen.1']);
            await router('?book=Ps&chapter=9#verse-7');
            expect(locations()).toEqual(['KJV:Ps.1']);
            expect(wentTo()).toBeUndefined();
            cleanup();
            window.history.replaceState(null, '', '/read?book=Ps&chapter=9#verse-7');
            await boot(['KJV:Ps.1']);
            await settle();
            expect(wentTo()).toBeUndefined();
        });

        it.each(['abc', '14-18', '', '0'])('an address made by hand with #verse-%s names none', async (made) => {
            window.history.replaceState(null, '', `/read?book=Ps&chapter=3#verse-${made}`);
            await boot(['KJV:Ps.3']);
            await settle();
            expect(wentTo()).toBeUndefined();
        });
    });

    it('a verse whose chapter is not the one the pane fell back to is not flashed', async () => {
        await boot(['KJV:Gen.1']);
        window.history.pushState(null, '', '/read?book=Ps&chapter=9#verse-7');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=9#verse-7') }, type: 'goto' });
        expect(locations()).toEqual(['KJV:Ps.1']);
        await new Promise((r) => setTimeout(r, 120));
        expect(stubLog.flashes).toEqual([]);
    });

    it('a flash still waiting when the pane moves on is dropped', async () => {
        await boot(['KJV:Gen.1']);
        window.history.replaceState(null, '', '/read?book=Ps&chapter=3#verse-7');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-7') }, type: 'popstate' });
        expect(locations()).toEqual(['KJV:Ps.3']);
        window.history.pushState(null, '', '/read?book=Gen&chapter=2');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Gen&chapter=2') }, type: 'goto' });
        expect(locations()).toEqual(['KJV:Gen.2']);
        await new Promise((r) => setTimeout(r, 150));
        expect(stubLog.flashes).toEqual([]);
    });

    describe('a move whose read fails', () => {
        const address = () => window.location.pathname + window.location.search + window.location.hash;
        const toasts = () => toast.items.map((t) => t.message);
        let error: ReturnType<typeof vi.spyOn>;
        beforeEach(() => {
            error = vi.spyOn(console, 'error').mockImplementation(() => {});
            toast.items = [];
        });
        afterEach(() => error.mockRestore());

        async function gotoReader(book: string, chapter: number, type = 'goto') {
            const path = `/read?book=${book}&chapter=${chapter}`;
            if (type === 'goto') window.history.pushState(null, '', path);
            else window.history.replaceState(null, '', path);
            await routing.afterNavigate!({ to: { url: new URL(`http://localhost${path}`) }, type });
        }

        /** Genesis 1, 2, 3 through goto navigations: the back stack is [Gen.1, Gen.2, Gen.3]. */
        async function atGenesis3() {
            await boot(['KJV:Gen.1']);
            await gotoReader('Gen', 2);
            await gotoReader('Gen', 3);
            expect(locations()).toEqual(['KJV:Gen.3']);
        }

        it('a failed Back keeps its history step: the next Back lands on the chapter it missed', async () => {
            await atGenesis3();
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(toasts()).toContain('That passage could not be loaded'));
            await settle();
            expect(locations()).toEqual(['KJV:Gen.3']);

            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(panes()[0].dataset.loading).toBe('false'));
            await settle();
            expect(locations()).toEqual(['KJV:Gen.2']);
        });

        it('two Backs pressed while the first is loading go back one step, and the next Back one further', async () => {
            await atGenesis3();
            db.getChapter.mockClear();
            const release = holdChapter('Gen', 2);
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await waitFor(() => expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Gen', 2));
            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            release();
            await settle();
            expect(locations()).toEqual(['KJV:Gen.2']);

            await fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });
            await backAtGenesis1();
        });

        it('a palette jump whose read fails gives the address back to the chapter shown', async () => {
            await boot(['KJV:Gen.1']);
            await gotoReader('Gen', 2);
            prefs.update.mockClear();
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            window.history.pushState(null, '', '/read?book=Ps&chapter=3#verse-4');
            await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-4') }, type: 'goto' });
            await settle();
            expect(locations()).toEqual(['KJV:Gen.2']);
            expect(address()).toBe('/read?book=Gen&chapter=2');
            expect(prefs.update).not.toHaveBeenCalled();
            expect(toasts()).toContain('That passage could not be loaded');
        });

        it("the browser's Back whose read fails gives the address back to the chapter shown", async () => {
            await boot(['KJV:Gen.1']);
            await gotoReader('Gen', 2);
            prefs.update.mockClear();
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            window.history.replaceState(null, '', '/read?book=Ps&chapter=3#verse-4');
            await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3#verse-4') }, type: 'popstate' });
            await settle();
            expect(locations()).toEqual(['KJV:Gen.2']);
            expect(address()).toBe('/read?book=Gen&chapter=2');
            expect(prefs.update).not.toHaveBeenCalled();
            expect(toasts()).toContain('That passage could not be loaded');
        });

        it('a jump overtaken by one that lands, whose own read then fails, leaves the newer address alone', async () => {
            await boot(['KJV:Gen.1']);
            let fail!: (err: Error) => void;
            const real = db.getChapter.getMockImplementation()!;
            db.getChapter.mockImplementation(async (t: string, b: string, c: number) => {
                if (b === 'Ps' && c === 3) {
                    db.getChapter.mockImplementation(real);
                    return new Promise((_, reject) => { fail = reject; });
                }
                return real(t, b, c);
            });
            window.history.pushState(null, '', '/read?book=Ps&chapter=3');
            const held = routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Ps&chapter=3') }, type: 'goto' });
            await waitFor(() => expect(fail).toBeDefined());
            await gotoReader('Exod', 1);
            expect(locations()).toEqual(['KJV:Exod.1']);
            fail(new Error('disk'));
            await held;
            await settle();
            expect(locations()).toEqual(['KJV:Exod.1']);
            expect(address()).toBe('/read?book=Exod&chapter=1');
            expect(toasts()).toEqual([]);
        });
    });

    it('a sidebar link moves the pane the sidebar is bound to, closes the sidebar and flashes there', async () => {
        kv.set('splitPanes', {
            count: 2,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Exod', chapter: 1, translation: 'WEB' }],
        });
        await boot(['KJV:Gen.1', 'WEB:Exod.1']);
        await fireEvent.click(within(panes()[1]).getByText('notes'));
        expect(ui.annotationSidebarOpen).toBe(true);

        await fireEvent.click(screen.getByText('sidebar note'));
        await waitFor(() => expect(stubLog.flashes).toEqual(['WEB:Ps.5:2']));
        expect(locations()).toEqual(['KJV:Gen.1', 'WEB:Ps.5']);
        expect(ui.annotationSidebarOpen).toBe(false);
        expect(visited()).toEqual([]);
        expect(prefs.update).not.toHaveBeenCalled();
    });

    it('a picker verse in a pane closed before the next frame flashes nowhere', async () => {
        kv.set('splitPanes', {
            count: 3,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Exod', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 1, translation: 'KJV' }],
        });
        await boot(['KJV:Gen.1', 'KJV:Exod.1', 'KJV:Ps.1']);
        const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        const middle = screen.getAllByTestId('pane-header')[1];
        await fireEvent.click(within(middle).getByText('picker verse'));
        await fireEvent.click(within(middle).getByText('close pane'));
        await nextFrame();
        await nextFrame();
        expect(locations()).toEqual(['KJV:Gen.1', 'KJV:Ps.1']);
        expect(stubLog.flashes).toEqual([]);
    });

    it('a picker verse flashes in its own pane', async () => {
        kv.set('splitPanes', {
            count: 3,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Exod', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 1, translation: 'KJV' }],
        });
        await boot(['KJV:Gen.1', 'KJV:Exod.1', 'KJV:Ps.1']);
        await fireEvent.click(within(screen.getAllByTestId('pane-header')[2]).getByText('picker verse'));
        await waitFor(() => expect(stubLog.flashes).toEqual(['KJV:Ps.1:3']));
    });

    it('a picker verse is not flashed in a pane that moves on before the next frame', async () => {
        kv.set('splitPanes', {
            count: 3,
            locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Exod', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 1, translation: 'KJV' }],
        });
        await boot(['KJV:Gen.1', 'KJV:Exod.1', 'KJV:Ps.1']);
        const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
        await fireEvent.click(within(screen.getAllByTestId('pane-header')[2]).getByText('picker verse'));
        await fireEvent.click(within(panes()[2]).getByText('xref'));
        await waitFor(() => expect(locations()).toEqual(['KJV:Gen.1', 'KJV:Exod.1', 'KJV:Exod.2']));
        await nextFrame();
        await nextFrame();
        // Only the cross-reference's own flash; the picker's verse 3 was for Psalms 1
        expect(stubLog.flashes).toEqual(['KJV:Exod.2:3']);
    });

    it('a verse-preview link moves pane 0 like a cross-reference and closes the sidebar', async () => {
        await boot(['KJV:Gen.1']);
        ui.annotationSidebarOpen = true;
        await fireEvent.click(screen.getByText('preview link'));
        await waitFor(() => expect(stubLog.flashes).toEqual(['KJV:Exod.1:4']));
        expect(ui.annotationSidebarOpen).toBe(false);
        expect(visited()).toEqual(['Gen.1', 'Exod.1']);
        expect(prefs.update).toHaveBeenCalledWith({ activeTranslation: 'KJV', lastBook: 'Exod', lastChapter: 1 });
    });

    it('"open in split" adds a pane at the passage without moving or recording pane 0', async () => {
        await boot(['KJV:Gen.1']);
        await fireEvent.click(within(panes()[0]).getByText('open in split'));
        await waitFor(() => expect(locations()).toEqual(['KJV:Gen.1', 'KJV:Ps.3']));
        expect(visited()).toEqual([]);
        expect(prefs.update).not.toHaveBeenCalled();
        expect(stubLog.flashes).toEqual([]);
    });
});

describe('ReaderWorkspace saves a passage the address names as the last location (issue #531)', () => {
    const saved = { ...prefs.value };
    beforeEach(() => {
        prefs.value = { ...saved, lastBook: 'Gen', lastChapter: 2 };
    });
    afterEach(() => {
        prefs.value = { ...saved };
    });

    /** Mount and wait for boot like `boot`, but keep the writes boot made. */
    async function mount(path: string, expected: string[]) {
        window.history.replaceState(null, '', path);
        render(ReaderWorkspace);
        await waitFor(() => expect(db.getKv).toHaveBeenCalledWith('splitPanes'));
        await waitFor(() => expect(locations()).toEqual(expected));
        await waitFor(() => expect(panes().map((p) => p.dataset.loading)).toEqual(expected.map(() => 'false')));
        await settle();
    }

    it('a linked chapter is saved once it lands, and nothing else is written', async () => {
        await mount('/read?book=Ps&chapter=3', ['KJV:Ps.3']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ lastBook: 'Ps', lastChapter: 3 });
    });

    it('a bare /read opens the last location and writes nothing', async () => {
        await mount('/read', ['KJV:Gen.2']);
        expect(prefs.update).not.toHaveBeenCalled();
    });

    it('a bare /read with a fixed startup passage writes nothing', async () => {
        const startup = { mode: 'fixed', book: 'Ps', chapter: 1 };
        prefs.value = { ...prefs.value, startup };
        await mount('/read', ['KJV:Ps.1']);
        expect(prefs.update).not.toHaveBeenCalled();
        expect(prefs.value.startup).toBe(startup);
    });

    it('a linked chapter whose read fails is not saved', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        db.getChapter.mockRejectedValueOnce(new Error('disk'));
        await mount('/read?book=Ps&chapter=3', ['KJV:Ps.3']);
        expect(prefs.update).not.toHaveBeenCalled();
        error.mockRestore();
    });

    it('a saved two-pane layout survives a linked chapter being saved', async () => {
        kv.set('splitPanes', {
            count: 2,
            locations: [{ book: 'Gen', chapter: 2, translation: 'KJV' }, { book: 'Exod', chapter: 1, translation: 'WEB' }],
        });
        await mount('/read?book=Ps&chapter=3', ['KJV:Ps.3', 'WEB:Exod.1']);
        expect(prefs.update).toHaveBeenCalledWith({ lastBook: 'Ps', lastChapter: 3 });
        expect(splitWrites()).toEqual([]);
    });

    it('a chapter the book does not have saves the chapter that landed', async () => {
        await mount('/read?book=Exod&chapter=9', ['KJV:Exod.1']);
        expect(prefs.update).toHaveBeenCalledTimes(1);
        expect(prefs.update).toHaveBeenCalledWith({ lastBook: 'Exod', lastChapter: 1 });
    });

    it('a linked book the translation does not have is shown empty and not saved', async () => {
        await mount('/read?book=Matt&chapter=5', ['KJV:Matt.5']);
        expect(db.getChapter).toHaveBeenCalledWith('KJV', 'Matt', 5);
        expect(prefs.update).not.toHaveBeenCalled();
    });

    it('a link followed inside the reader to a book the translation does not have keeps the saved location', async () => {
        await mount('/read', ['KJV:Gen.2']);
        window.history.pushState(null, '', '/read?book=Matt&chapter=5');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Matt&chapter=5') }, type: 'link' });
        await settle();
        expect(locations()).toEqual(['KJV:Matt.5']);
        expect(prefs.update).toHaveBeenCalled();
        for (const [partial] of prefs.update.mock.calls) expect(partial).not.toHaveProperty('lastBook');
    });
});

describe('ReaderWorkspace restores a saved scroll only on its own chapter (issue #511)', () => {
    const lead = { book: 'Ps', chapter: 3, translation: 'KJV' };

    /** The restore runs two animation frames after boot; wait those out and a little more. */
    const afterRestore = () => new Promise<void>((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20)))));

    it('opening another chapter starts pane 0 at the top and does not carry the old scroll over', async () => {
        kv.set('splitPanes', { count: 1, locations: [lead], scrolls: [0.72] });
        window.history.replaceState(null, '', '/read?book=Exod&chapter=1');
        await boot(['KJV:Exod.1']);
        await afterRestore();
        expect(stubLog.scrolls).toEqual([]);

        await fireEvent.click(within(panes()[0]).getByText('open in split'));
        await waitFor(() => expect(splitWrites()).toHaveLength(1));
        expect((splitWrites()[0] as { scrolls: number[] }).scrolls[0]).toBe(0);
    });

    it('reopening the saved chapter resumes its scroll', async () => {
        kv.set('splitPanes', { count: 1, locations: [lead], scrolls: [0.72] });
        window.history.replaceState(null, '', '/read?book=Ps&chapter=3');
        await boot(['KJV:Ps.3']);
        await afterRestore();
        expect(stubLog.scrolls).toEqual(['KJV:Ps.3:0.72']);
    });

    it('a #verse- hash on the saved chapter flashes the verse instead of restoring the scroll', async () => {
        kv.set('splitPanes', { count: 1, locations: [lead], scrolls: [0.72] });
        window.history.replaceState(null, '', '/read?book=Ps&chapter=3#verse-2');
        await boot(['KJV:Ps.3']);
        await afterRestore();
        expect(stubLog.flashes).toEqual(['KJV:Ps.3:2']);
        expect(stubLog.scrolls).toEqual([]);
    });

    it('an extra pane still gets its saved scroll when pane 0 opens elsewhere', async () => {
        kv.set('splitPanes', {
            count: 2,
            locations: [lead, { book: 'Exod', chapter: 1, translation: 'WEB' }],
            scrolls: [0.72, 0.4],
        });
        window.history.replaceState(null, '', '/read?book=Gen&chapter=2');
        await boot(['KJV:Gen.2', 'WEB:Exod.1']);
        await afterRestore();
        expect(stubLog.scrolls).toEqual(['WEB:Exod.1:0.4']);
    });
});

describe('the split layout saves the passage each pane landed on (issue #534)', () => {
    type Saved = { locations: Array<{ book: string; chapter: number; translation: string }>; syncScroll: boolean };
    const lastSave = () => splitWrites().at(-1) as Saved;
    const syncScrollToggle = () => document.getElementById('sync-scroll-toggle')!;
    const genesis1 = { book: 'Gen', chapter: 1, translation: 'KJV' };
    const psalm1 = { book: 'Ps', chapter: 1, translation: 'WEB' };

    for (const [idx, landed] of [[0, genesis1], [1, psalm1]] as const) {
        it(`a save while pane ${idx} is still loading a cross-reference keeps the passage it is on`, async () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                kv.set('splitPanes', { count: 2, locations: [genesis1, psalm1] });
                await boot(['KJV:Gen.1', 'WEB:Ps.1']);
                let rejectRead!: (err: Error) => void;
                db.getChapter.mockImplementationOnce(() => new Promise((_, reject) => { rejectRead = reject; }));
                await fireEvent.click(within(panes()[idx]).getByText('xref'));
                // The pane already names Exodus 2 while its chapter is still being read
                await waitFor(() => expect(locations()[idx]).toBe(`${landed.translation}:Exod.2`));

                await fireEvent.click(syncScrollToggle());
                expect(lastSave().syncScroll).toBe(true);
                expect(lastSave().locations[idx]).toEqual(landed);

                rejectRead(new Error('disk'));
                await waitFor(() => expect(panes()[idx].dataset.loading).toBe('false'));
                await fireEvent.click(syncScrollToggle());
                expect(lastSave().syncScroll).toBe(false);
                expect(lastSave().locations[idx]).toEqual(landed);
            } finally {
                error.mockRestore();
            }
        });
    }

    it('a save after pane 0 lands on a book its translation does not have keeps the passage it had shown', async () => {
        kv.set('splitPanes', { count: 2, locations: [genesis1, psalm1] });
        await boot(['KJV:Gen.1', 'WEB:Ps.1']);
        window.history.pushState(null, '', '/read?book=Matt&chapter=5');
        await routing.afterNavigate!({ to: { url: new URL('http://localhost/read?book=Matt&chapter=5') }, type: 'link' });
        await settle();
        expect(locations()).toEqual(['KJV:Matt.5', 'WEB:Ps.1']);
        await fireEvent.click(syncScrollToggle());
        expect(lastSave().syncScroll).toBe(true);
        expect(lastSave().locations).toEqual([genesis1, psalm1]);
    });
});

describe('a move made inside the reader is announced (issue #557)', () => {
    beforeEach(() => { announcer.items = []; });
    afterEach(() => {
        vi.useRealTimers();
        document.getElementById('svelte-announcer')?.remove();
    });

    /** Boot, then take over the clock: every wait below is the test's own. */
    async function open(expected: string[]) {
        await boot(expected);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    }
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    /** What has been announced since last asked, once every pane has had time to settle. */
    async function heard() {
        await pass(1200);
        expect(panes().map((p) => p.dataset.loading)).not.toContain('true');
        return announcer.items.splice(0).map((a) => a.text);
    }
    /** The pane is on this chapter, a moment after it was asked to be. */
    async function shows(loc: string, idx = 0) {
        await pass(50);
        expect(locations()[idx]).toBe(loc);
        expect(panes()[idx].dataset.loading).toBe('false');
    }
    const button = (name: string) => screen.getByRole('button', { name });
    const press = (name: string) => fireEvent.click(button(name));
    const altLeft = () => fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true });

    /** SvelteKit's announcer: it holds the title it read last, and is heard only when that changes. */
    function routeAnnouncer(text = '') {
        const el = document.createElement('div');
        el.id = 'svelte-announcer';
        el.textContent = text;
        document.body.append(el);
        return el;
    }
    /** A navigation through the router, the way SvelteKit runs one. */
    async function route(path: string, type = 'goto') {
        const url = new URL(`http://localhost${path}`);
        routing.onNavigate?.({ to: { url, route: { id: '/read' } } });
        await tick();
        const region = document.getElementById('svelte-announcer');
        if (region) region.textContent = document.title;
        window.history.pushState(null, '', path);
        await routing.afterNavigate!({ to: { url }, type });
    }

    it('opening the reader announces nothing, restored panes included', async () => {
        kv.set('splitPanes', { count: 2, locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 2, translation: 'WEB' }] });
        await boot(['KJV:Gen.1', 'WEB:Ps.2']);
        // On the real clock, which anything said at boot would be waiting for
        await new Promise((r) => setTimeout(r, 700));
        expect(announcer.items).toEqual([]);
    });

    it('Next and Previous, once each, and focus stays on the button', async () => {
        await open(['KJV:Gen.1']);
        button('Next chapter').focus();
        await press('Next chapter');
        expect(await heard()).toEqual(['Genesis 2']);
        expect(document.activeElement).toBe(button('Next chapter'));
        await press('Previous chapter');
        expect(await heard()).toEqual(['Genesis 1']);
    });

    it('Alt+Left, the trail\'s Back button and a crumb', async () => {
        await open(['KJV:Gen.1']);
        await press('Next chapter');
        await shows('KJV:Gen.2');
        await press('Next chapter');
        await shows('KJV:Gen.3');
        await heard();
        await altLeft();
        expect(await heard()).toEqual(['Genesis 2']);
        button('Go back').focus();
        await press('Go back');
        expect(await heard()).toEqual(['Genesis 1']);
        // The trail has nothing further back now, and the button still has focus
        expect(button('Go back').getAttribute('aria-disabled')).toBe('true');
        expect(document.activeElement).toBe(button('Go back'));
        await press('Go back');
        expect(await heard()).toEqual([]);
        expect(locations()).toEqual(['KJV:Gen.1']);

        const crumb = button('Genesis 3');
        crumb.focus();
        await fireEvent.click(crumb);
        expect(await heard()).toEqual(['Genesis 3']);
        expect(document.activeElement).toBe(crumb);
        expect(crumb.textContent).toBe('Genesis 3');
        expect(crumb.getAttribute('aria-current')).toBe('true');
        expect(button('Genesis 1').getAttribute('aria-current')).toBeNull();
        // It goes nowhere now, and is plain text again once focus has left it
        await fireEvent.click(crumb);
        expect(await heard()).toEqual([]);
        crumb.blur();
        await tick();
        const trail = document.querySelector('.breadcrumb-trail') as HTMLElement;
        expect(within(trail).getByText('Genesis 3').tagName).toBe('SPAN');
        expect(within(trail).getAllByRole('button').map((b) => b.textContent)).toEqual(['Genesis 1', 'Genesis 2']);
    });

    it('a passage link in the text, in the notes and in a preview', async () => {
        await open(['KJV:Gen.1']);
        await fireEvent.click(screen.getByText('xref'));
        expect(await heard()).toEqual(['Exodus 2']);
        await fireEvent.click(screen.getByText('sidebar note'));
        expect(await heard()).toEqual(['Psalms 5']);
        await fireEvent.click(screen.getByText('preview link'));
        expect(await heard()).toEqual(['Exodus 1']);
    });

    it('a quick walk through five chapters is told where it ended', async () => {
        await open(['KJV:Gen.1']);
        for (const loc of ['KJV:Gen.2', 'KJV:Gen.3', 'KJV:Exod.1', 'KJV:Exod.2', 'KJV:Ps.1']) {
            await press('Next chapter');
            await shows(loc);
        }
        expect(announcer.items).toEqual([]);
        expect(await heard()).toEqual(['Psalms 1']);
    });

    it('a chapter that is not on screen yet is not named', async () => {
        await open(['KJV:Gen.1']);
        const release = holdChapter('Gen', 2);
        await press('Next chapter');
        await pass(1200);
        expect(announcer.items).toEqual([]);
        release();
        expect(await heard()).toEqual(['Genesis 2']);
    });

    it('a chapter that was on screen while the next one loads slowly is not named late', async () => {
        await open(['KJV:Gen.1']);
        await press('Next chapter');
        await shows('KJV:Gen.2');
        const release = holdChapter('Gen', 3);
        await press('Next chapter');
        await pass(1200);
        expect(announcer.items).toEqual([]);
        release();
        expect(await heard()).toEqual(['Genesis 3']);
    });

    it('a move whose read fails is not named, and a walk it ends is told where it stopped', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await open(['KJV:Gen.1']);
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await press('Next chapter');
            expect(await heard()).toEqual([]);
            expect(locations()).toEqual(['KJV:Gen.1']);

            await press('Next chapter');
            await shows('KJV:Gen.2');
            db.getChapter.mockRejectedValueOnce(new Error('disk'));
            await press('Next chapter');
            expect(await heard()).toEqual(['Genesis 2']);
            expect(locations()).toEqual(['KJV:Gen.2']);
        } finally {
            error.mockRestore();
        }
    });

    it('a move that goes through the router is left to the route announcer', async () => {
        const region = routeAnnouncer();
        await open(['KJV:Gen.1']);
        await route('/read?book=Ps&chapter=3#verse-1');
        expect(region.textContent).toBe('Psalms 3 - Codex Scriptura');
        expect(await heard()).toEqual([]);
        await route('/read?book=Gen&chapter=1', 'popstate');
        expect(region.textContent).toBe('Genesis 1 - Codex Scriptura');
        expect(await heard()).toEqual([]);
        // The next move of the reader's own is the reader's to announce, even to where the router last went
        await press('Next chapter');
        expect(await heard()).toEqual(['Genesis 2']);
        await press('Previous chapter');
        expect(await heard()).toEqual(['Genesis 1']);
    });

    it('a router move to the passage the route announcer named last is announced by the reader', async () => {
        const region = routeAnnouncer();
        await open(['KJV:Gen.1']);
        await route('/read?book=Ps&chapter=3');
        await press('Next chapter');
        expect(await heard()).toEqual(['Psalms 4']);
        const before = region.textContent;
        await route('/read?book=Ps&chapter=3');
        expect(region.textContent).toBe(before);
        expect(await heard()).toEqual(['Psalms 3']);
    });

    it('a router move just after one of the reader\'s own leaves only the router\'s words', async () => {
        routeAnnouncer();
        await open(['KJV:Gen.1']);
        await press('Next chapter');
        await shows('KJV:Gen.2');
        await route('/read?book=Ps&chapter=3');
        expect(await heard()).toEqual([]);
    });

    it('a router move that lands somewhere else than the router said is corrected', async () => {
        const region = routeAnnouncer();
        await open(['KJV:Gen.1']);
        await route('/read?book=Ps&chapter=9');
        expect(region.textContent).toBe('Psalms 9 - Codex Scriptura');
        expect(locations()).toEqual(['KJV:Ps.1']);
        expect(await heard()).toEqual(['Psalms 1']);
    });

    it('a router move overtaken by one of the reader\'s own is corrected', async () => {
        routeAnnouncer();
        await open(['KJV:Gen.1']);
        const release = holdChapter('Ps', 3);
        const overtaken = route('/read?book=Ps&chapter=3');
        await pass(50);
        expect(panes()[0].dataset.loading).toBe('true');
        await press('Next chapter');
        release();
        await overtaken;
        expect(locations()).toEqual(['KJV:Ps.4']);
        expect(await heard()).toEqual(['Psalms 4']);
    });

    it('a move in another pane says which pane, and a pane closed meanwhile says nothing', async () => {
        kv.set('splitPanes', { count: 3, locations: [
            { book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 2, translation: 'WEB' }, { book: 'Ps', chapter: 4, translation: 'WEB' },
        ] });
        await open(['KJV:Gen.1', 'WEB:Ps.2', 'WEB:Ps.4']);
        await fireEvent.click(within(panes()[1]).getByText('xref'));
        expect(await heard()).toEqual(['Exodus 2, second pane']);
        await fireEvent.click(within(panes()[2]).getByText('xref'));
        expect(await heard()).toEqual(['Exodus 2, third pane']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        expect(await heard()).toEqual(['Exodus 2']);

        await fireEvent.click(within(panes()[2]).getByText('xref'));
        await shows('WEB:Exod.2', 2);
        await fireEvent.click(screen.getAllByText('close pane')[2]);
        expect(await heard()).toEqual([]);
    });

    it('two panes moved together are both told', async () => {
        kv.set('splitPanes', { count: 2, locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 2, translation: 'WEB' }] });
        await open(['KJV:Gen.1', 'WEB:Ps.2']);
        await fireEvent.click(within(panes()[0]).getByText('xref'));
        await fireEvent.click(within(panes()[1]).getByText('xref'));
        expect((await heard()).sort()).toEqual(['Exodus 2', 'Exodus 2, second pane']);
    });

    it('a book the translation does not have is not named as if its text were there', async () => {
        CANON.WEB = { Gen: [1, 2, 3], Ps: [1, 2, 3, 4, 5] };
        try {
            kv.set('splitPanes', { count: 2, locations: [{ book: 'Gen', chapter: 1, translation: 'KJV' }, { book: 'Ps', chapter: 2, translation: 'WEB' }] });
            await open(['KJV:Gen.1', 'WEB:Ps.2']);
            await fireEvent.click(within(panes()[1]).getByText('xref'));
            expect(await heard()).toEqual(['Exodus 2, no text in WEB, second pane']);
        } finally {
            CANON.WEB = { Gen: [1, 2, 3], Exod: [1, 2], Ps: [1, 2, 3, 4, 5] };
        }
    });

    it('another translation of the same chapter is left to the picker, one without the book is told where it went', async () => {
        const moved = CANON.WEB;
        library.requestPaneTranslation.mockImplementation((pane: { switchTranslation(id: string): Promise<void> }, id: string) => pane.switchTranslation(id));
        try {
            await open(['KJV:Gen.1']);
            const picker = () => screen.getByRole('combobox', { name: 'Translation' });
            await fireEvent.change(picker(), { target: { value: 'WEB' } });
            await shows('WEB:Gen.1');
            expect(await heard()).toEqual([]);
            await fireEvent.change(picker(), { target: { value: 'KJV' } });
            await shows('KJV:Gen.1');
            CANON.WEB = { Ps: [1, 2] };
            await fireEvent.change(picker(), { target: { value: 'WEB' } });
            await shows('WEB:Ps.1');
            expect(await heard()).toEqual(['Psalms 1']);
        } finally {
            CANON.WEB = moved;
            library.requestPaneTranslation.mockReset();
        }
    });

    it('a reader left before its move settles says nothing on the next page', async () => {
        await open(['KJV:Gen.1']);
        await press('Next chapter');
        await shows('KJV:Gen.2');
        cleanup();
        await pass(1200);
        expect(announcer.items).toEqual([]);
    });
});
