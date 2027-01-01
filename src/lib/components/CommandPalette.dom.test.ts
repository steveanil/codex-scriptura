// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { Annotation } from '@codex-scriptura/core';

const prefs = vi.hoisted(() => ({ value: { activeTranslation: 'KJV' } }));
// Verse ids the fake index answers every query with (none unless a test sets them)
const verseHits = vi.hoisted(() => ({ ids: [] as string[] }));
const manager = vi.hoisted(() => ({
    getOrBuildIndex: vi.fn(async () => ({ search: () => verseHits.ids.map((id) => ({ id })) })),
    releaseIndex: vi.fn(),
}));

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const appState = vi.hoisted(() => ({ page: { url: new URL('http://localhost/read?book=Gen&chapter=1') } }));
vi.mock('$app/state', () => appState);
vi.mock('$lib/stores/preferences.svelte', () => ({ preferences: prefs }));
vi.mock('$lib/search/index-manager', () => manager);
// Just the query chain the note lookup uses
const notes = vi.hoisted(() => ({ rows: [] as Annotation[] }));
const fakeDb = vi.hoisted(() => ({
    verses: { bulkGet: async (ids: string[]) => ids.map((id) => { const [book, chapter, verse] = id.split('.'); return { book, chapter: +chapter, verse: +verse, text: `text of ${id}` }; }) },
    annotations: {
        where: () => ({
            equals: (type: string) => ({
                filter: (keep: (a: Annotation) => boolean) => ({
                    limit: (n: number) => ({ toArray: async () => notes.rows.filter((a) => a.type === type && keep(a)).slice(0, n) }),
                }),
            }),
        }),
    },
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@codex-scriptura/db')>()),
    db: fakeDb,
    getInstalledCommentaries: () => installed.load(),
}));
const installed = vi.hoisted(() => {
    const state = {
        list: [] as Array<{ datasetId: string; resource: { title: string } }>,
        load: async () => state.list,
    };
    return state;
});

import CommandPalette from './CommandPalette.svelte';
import { ui } from '$lib/stores/ui.svelte';

beforeEach(() => {
    prefs.value.activeTranslation = 'KJV';
    manager.getOrBuildIndex.mockClear();
    manager.releaseIndex.mockClear();
});
afterEach(cleanup);

const toggle = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

describe('CommandPalette index ownership (issue #164)', () => {
    it('releases the previous translation\'s index when the active translation changes', async () => {
        render(CommandPalette);

        await toggle(); // open on KJV
        await waitFor(() => expect(manager.getOrBuildIndex).toHaveBeenCalledWith('KJV'));
        await toggle(); // close

        prefs.value.activeTranslation = 'WEB';
        await toggle();
        await waitFor(() => expect(manager.getOrBuildIndex).toHaveBeenCalledWith('WEB'));

        expect(manager.releaseIndex).toHaveBeenCalledTimes(1);
        expect(manager.releaseIndex).toHaveBeenCalledWith('KJV');
    });

    it('releases nothing when it reopens on the same translation', async () => {
        render(CommandPalette);

        await toggle();
        await waitFor(() => expect(manager.getOrBuildIndex).toHaveBeenCalledTimes(1));
        await toggle();
        await toggle();
        await waitFor(() => expect(manager.getOrBuildIndex).toHaveBeenCalledTimes(2));

        expect(manager.releaseIndex).not.toHaveBeenCalled();
    });
});

describe('CommandPalette verse search after a change of translation', () => {
    const indexOf = (id: string) => ({ search: () => [{ id }] });
    const found = () => [...document.querySelectorAll('.verse-icon')].map((i) => i.closest('.result-item')!.querySelector('.result-sublabel')!.textContent);

    it('answers from the new translation, though the index of the one before is still being built', async () => {
        let built!: () => void;
        const [kjv, web] = [indexOf('John.3.16.KJV'), indexOf('John.3.16.WEB')];
        (manager.getOrBuildIndex as ReturnType<typeof vi.fn>).mockImplementation((id: string) => (id === 'KJV' ? new Promise((r) => { built = () => r(kjv); }) : Promise.resolve(web)));
        try {
            render(CommandPalette);
            await toggle();
            await waitFor(() => expect(built).toBeTypeOf('function'));
            await toggle();
            prefs.value.activeTranslation = 'WEB';
            await toggle();
            await fireEvent.input(await screen.findByPlaceholderText(/Search verses, books, or notes/), { target: { value: 'world' } });
            await waitFor(() => expect(found()).toEqual(['text of John.3.16.WEB']));

            built();
            await new Promise((r) => setTimeout(r, 20));
            await fireEvent.input(screen.getByPlaceholderText(/Search verses, books, or notes/), { target: { value: 'the world' } });
            await new Promise((r) => setTimeout(r, 200));
            expect(found()).toEqual(['text of John.3.16.WEB']);
            expect(manager.releaseIndex.mock.calls).toEqual([['KJV']]);
        } finally {
            manager.getOrBuildIndex.mockImplementation(async () => ({ search: () => verseHits.ids.map((id) => ({ id })) }));
        }
    });
});

describe('CommandPalette note search (issue #47)', () => {
    const note = (id: string, verseStart: string, data: string, tags: string[] = []): Annotation => ({
        id, type: 'note', book: verseStart.split('.')[0], verseStart, verseEnd: verseStart, data, tags, created: 1, modified: 1, synced: false,
    });

    it('uses the Annotations search matcher: tag names, every word, at most three', async () => {
        notes.rows = [
            note('1', 'John.3.16', 'loved the world', ['Gospel']),
            note('2', 'Rom.5.8', 'loved us first'),
            note('3', 'Gen.1.1', 'in the beginning', ['gospel']),
            note('4', 'Eph.2.8', 'grace, gospel'),
            note('5', 'Ps.23.1', 'the gospel shepherd'),
        ];
        render(CommandPalette);
        await toggle();
        const input = await screen.findByPlaceholderText(/Search verses, books, or notes/);

        await fireEvent.input(input, { target: { value: 'gospel' } });
        await waitFor(() => expect(document.querySelectorAll('.note-icon')).toHaveLength(3));

        await fireEvent.input(input, { target: { value: 'loved world' } });
        await waitFor(() => expect(document.querySelectorAll('.note-icon')).toHaveLength(1));
        expect(screen.getByText('loved the world')).toBeTruthy();
    });
});

describe('CommandPalette Open commentary (issue #570)', () => {
    const CATENA = [{ datasetId: 'commentary:catena-aurea', resource: { title: 'Catena Aurea' } }];
    beforeEach(() => {
        ui.annotationSidebarOpen = false;
        appState.page.url = new URL('http://localhost/read?book=John&chapter=3');
        installed.list = CATENA;
        installed.load = async () => installed.list;
        verseHits.ids = [];
        ui.splitRail = false;
        nav.goto.mockClear();
    });
    afterEach(() => { verseHits.ids = []; ui.splitRail = false; ui.annotationSidebarOpen = false; });

    async function typeQuery(value: string) {
        render(CommandPalette);
        await toggle();
        const input = await screen.findByPlaceholderText(/Search verses, books, or notes/);
        await new Promise((r) => setTimeout(r, 0)); // the installed titles load on open
        await fireEvent.input(input, { target: { value } });
        return input;
    }
    const offered = () => screen.queryByText('Open commentary') !== null;
    const first = () => document.querySelector('.result-item .result-label')?.textContent ?? null;

    it.each(['comme', 'commentary', 'Commentary', 'open commentary', 'caten', 'catena', 'aurea', 'catena aurea'])('offers it for "%s" in the reader', async (q) => {
        await typeQuery(q);
        await waitFor(() => expect(offered()).toBe(true));
    });

    // What index 0 was before the entry existed: a verse hit for the short words, the reference or book otherwise
    it.each([
        ['com', 'Genesis 1:1'],
        ['cat', 'Genesis 1:1'],
        ['ope', 'Genesis 1:1'],
        ['open', 'Genesis 1:1'],
        ['the', 'Genesis 1:1'],
        ['John 3:16', 'John 3:16'],
        ['Col', 'Colossians'],
        ['Cor', 'Genesis 1:1'],
        ['commentator', 'Genesis 1:1'],
        ['catenary', 'Genesis 1:1'],
        ['open book', 'Genesis 1:1'],
    ])('does not offer it for "%s", and index 0 stays %s', async (q, top) => {
        verseHits.ids = ['Gen.1.1'];
        await typeQuery(q);
        await waitFor(() => expect(first()).toBe(top));
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
        expect(first()).toBe(top);
    });

    it('a title word shorter than five letters finds nothing', async () => {
        installed.list = [{ datasetId: 'commentary:x', resource: { title: 'Commentary on the Gospel of Matthew' } }];
        for (const q of ['the', 'gos', 'mat']) {
            cleanup();
            await typeQuery(q);
            await new Promise((r) => setTimeout(r, 150));
            expect(offered(), q).toBe(false);
        }
        cleanup();
        await typeQuery('matth');
        await waitFor(() => expect(offered()).toBe(true));
    });

    it('finds no commentary title when none is installed', async () => {
        installed.list = [];
        await typeQuery('catena');
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
    });

    it('offers it once the installed titles arrive after the query was typed', async () => {
        let release!: () => void;
        installed.load = () => new Promise((resolve) => { release = () => resolve(CATENA); });
        await typeQuery('catena');
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
        release();
        await waitFor(() => expect(offered()).toBe(true));
    });

    it('is not offered away from the reader, where the rail menu does not exist either', async () => {
        appState.page.url = new URL('http://localhost/search?q=love');
        await typeQuery('commentary');
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
    });

    it('is not offered with the annotation drawer over the rail, where index 0 is what it was without the entry, and is once it is closed', async () => {
        verseHits.ids = ['Gen.1.1'];
        ui.annotationSidebarOpen = true;
        await typeQuery('commentary');
        await waitFor(() => expect(first()).toBe('Genesis 1:1'));
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
        expect(first()).toBe('Genesis 1:1');
        cleanup();
        ui.annotationSidebarOpen = false;
        await typeQuery('commentary');
        await waitFor(() => expect(first()).toBe('Open commentary'));
    });

    // A tab already open keeps its own place, so no passage is promised, whatever the address says
    it.each(['?book=John&chapter=3', '?book=Matt&chapter=5&verse=3', ''])('says where it opens and names no passage, at /read%s', async (query) => {
        const sublabel = () => screen.getByText('Open commentary').closest('.result-item')!.querySelector('.result-sublabel')!.textContent;
        appState.page.url = new URL(`http://localhost/read${query}`);
        await typeQuery('commentary');
        await waitFor(() => expect(offered()).toBe(true));
        expect(sublabel()).toBe('In the Study rail');
        cleanup();
        ui.splitRail = true;
        await typeQuery('commentary');
        await waitFor(() => expect(offered()).toBe(true));
        expect(sublabel()).toBe("In the first pane's Study rail");
    });

    it('Enter asks the reader to open the Commentary tab and navigates nowhere', async () => {
        const before = ui.commentaryRequest;
        const input = await typeQuery('commentary');
        await waitFor(() => expect(offered()).toBe(true));
        await fireEvent.keyDown(input, { key: 'Enter' });
        expect(ui.commentaryRequest).toBe(before + 1);
        expect(nav.goto).not.toHaveBeenCalled();
        expect(screen.queryByPlaceholderText(/Search verses, books, or notes/)).toBeNull();
    });
});

describe('CommandPalette focus when it closes (issue #515)', () => {
    async function openFrom(opener: HTMLElement) {
        document.body.append(opener);
        opener.focus();
        render(CommandPalette);
        await toggle();
        await waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        return opener;
    }
    const opener = () => document.createElement('button');

    it('goes back to what had it, on Escape and on the shortcut', async () => {
        const button = await openFrom(opener());
        await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(document.querySelector('.palette')).toBeNull();
        expect(document.activeElement).toBe(button);
        await toggle();
        await waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        await toggle();
        expect(document.activeElement).toBe(button);
        button.remove();
    });

    it('does not after a jump, which goes somewhere itself', async () => {
        const button = await openFrom(opener());
        await fireEvent.input(document.activeElement!, { target: { value: 'John 3:16' } });
        await waitFor(() => expect(screen.getByText('Jump to reference')).toBeTruthy());
        await fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
        expect(nav.goto).toHaveBeenCalled();
        expect(document.activeElement).not.toBe(button);
        button.remove();
    });
});
