// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { Annotation } from '@codex-scriptura/core';

const prefs = vi.hoisted(() => ({ value: { activeTranslation: 'KJV' } }));
const manager = vi.hoisted(() => ({
    getOrBuildIndex: vi.fn(async () => ({ search: () => [] })),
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
    verses: { bulkGet: async () => [] },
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
    getInstalledCommentaries: async () => installed.list,
}));
const installed = vi.hoisted(() => ({ list: [] as Array<{ datasetId: string; resource: { title: string } }> }));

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
    beforeEach(() => {
        appState.page.url = new URL('http://localhost/read?book=Gen&chapter=1');
        installed.list = [{ datasetId: 'commentary:catena-aurea', resource: { title: 'Catena Aurea' } }];
        nav.goto.mockClear();
    });

    async function typeQuery(value: string) {
        render(CommandPalette);
        await toggle();
        const input = await screen.findByPlaceholderText(/Search verses, books, or notes/);
        await new Promise((r) => setTimeout(r, 0)); // the installed titles load on open
        await fireEvent.input(input, { target: { value } });
        return input;
    }
    const offered = () => screen.queryByText('Open commentary') !== null;

    it.each(['commentary', 'Commentary', 'comm', 'open comm', 'catena', 'aurea', 'catena aurea'])('offers it for "%s" in the reader', async (q) => {
        await typeQuery(q);
        await waitFor(() => expect(offered()).toBe(true));
    });

    it.each(['co', 'commentator', 'catenary', 'genesis', 'open book'])('does not offer it for "%s"', async (q) => {
        await typeQuery(q);
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
    });

    it('finds no commentary title when none is installed', async () => {
        installed.list = [];
        await typeQuery('catena');
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
    });

    it('is not offered away from the reader, where the rail menu does not exist either', async () => {
        appState.page.url = new URL('http://localhost/search?q=love');
        await typeQuery('commentary');
        await new Promise((r) => setTimeout(r, 150));
        expect(offered()).toBe(false);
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
