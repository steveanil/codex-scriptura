// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { toCommentaryEntry, type DatasetManifest } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';

// "Open commentary" from outside the rail (issue #570): the tab opens at once,
// and focus goes into the panel when its list of commentaries has been read,
// which each test decides, unless the reader has moved on by then.

const list = vi.hoisted(() => ({ read: null as null | Promise<unknown> }));
vi.mock('$lib/data-manifest', async (original) => ({ ...(await original<typeof import('$lib/data-manifest')>()), getDataManifest: () => list.read }));
vi.mock('$lib/seed', () => ({ retryDataset: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import ReaderPane from './ReaderPane.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const CATENA = {
    datasets: [{ id: 'commentary:catena-aurea', version: 'v1', contentHash: 'a'.repeat(64), recordCount: 1, files: ['c.json'], resourceId: 'catena-aurea', contentFormat: 'codex-commentary-markdown/1' }],
    resources: [{ id: 'catena-aurea', type: 'commentary', title: 'Catena Aurea', author: 'Thomas Aquinas', language: 'en', license: { spdx: 'public-domain', name: 'Public domain' }, provenance: [], version: 'v1' }],
} as unknown as DatasetManifest;
const NONE = { datasets: [], resources: [] } as unknown as DatasetManifest;

let answer: { arrives: (m: DatasetManifest) => void; fails: (why: Error) => void };
let elsewhere: HTMLInputElement;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    list.read = new Promise((arrives, fails) => { answer = { arrives, fails }; });
    elsewhere = document.createElement('input');
    document.body.append(elsewhere);
});
afterEach(() => {
    cleanup();
    elsewhere.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function mount() {
    const pane = new PaneState({ book: 'John', chapter: 3 });
    pane.verses = [{ id: 'KJV:John.3.1', translationId: 'KJV', book: 'John', chapter: 3, verse: 1, osisId: 'John.3.1', text: 'There was a man of the Pharisees' }];
    pane.loading = false;
    const { component, unmount } = render(ReaderPane, {
        pane, highlightColors: [], showVerseNumbers: true,
        onSaveAnnotation: async () => {}, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: () => {},
    });
    return { pane, unmount, ask: () => component.openCommentaryAndFocus() };
}
/** Let `ms` of the page's timers run, and everything already due. */
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const focused = () => {
    const e = document.activeElement;
    return !e || e === document.body ? 'the page' : e === elsewhere ? 'elsewhere' : (e.classList[0] ?? e.tagName);
};
const verse = () => document.querySelector<HTMLElement>('.verse[data-verse="1"]')!;

/** The window listeners now on that tell a request the reader has moved on. */
function watchListeners() {
    const live = new Set<string>();
    const add = window.addEventListener.bind(window), remove = window.removeEventListener.bind(window);
    const watched = (type: string) => type === 'pointerdown' || type === 'focusin';
    vi.spyOn(window, 'addEventListener').mockImplementation((...a: Parameters<typeof add>) => { if (watched(a[0])) live.add(a[0]); add(...a); });
    vi.spyOn(window, 'removeEventListener').mockImplementation((...a: Parameters<typeof remove>) => { if (watched(a[0])) live.delete(a[0]); remove(...a); });
    return live;
}

describe('ReaderPane tells its commentary where the reader went (issue #635)', () => {
    it('a commentary opened after going to John 3:16 begins at the passage on it', async () => {
        vi.useRealTimers();
        datasetStatus.watch();
        const entry = (verse: number) => toCommentaryEntry({ id: `fx-${verse}`, startRef: `John.3.${verse}`, endRef: `John.3.${verse}`, content: `> Verse ${verse}.\n\nA note.` }, 'catena-aurea');
        await db.commentaryEntries.bulkPut([entry(1), entry(16)]);
        await db.datasets.put({ id: 'commentary:catena-aurea', version: 'v1', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 2, resourceId: 'catena-aurea' });
        try {
            const { pane, ask } = mount();
            pane.goneTo(16);
            ask();
            answer.arrives(CATENA);
            await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.commentary-panel .entry')?.dataset.entry).toBe('fx-16'));
        } finally {
            await db.commentaryEntries.clear();
            await db.datasets.clear();
        }
    });
});

describe('ReaderPane openCommentaryAndFocus (issue #570)', () => {
    it('focuses the passage reference when the list is read, however long that takes', async () => {
        const { ask } = mount();
        ask();
        await pass(10_000);
        expect(document.querySelector('.commentary-panel')).not.toBeNull();
        expect(focused()).toBe('the page');
        answer.arrives(CATENA);
        await pass();
        expect(focused()).toBe('passage-ref');
    });

    it('does the same in a tab already open, still waiting or already read', async () => {
        const { pane, ask } = mount();
        pane.rail.show({ id: 'commentary', kind: 'commentary', title: 'Commentary' });
        await pass();
        ask();
        await pass(5_000);
        expect(focused()).toBe('the page');
        answer.arrives(CATENA);
        await pass();
        expect(focused()).toBe('passage-ref');
        elsewhere.focus();
        elsewhere.blur();
        ask();
        await pass();
        expect(focused()).toBe('passage-ref');
    });

    it.each([
        ['could not be read', () => answer.fails(new Error('no list'))],
        ['is empty', () => answer.arrives(NONE)],
    ])('with no passage bar because the list %s, focuses the rail\'s close button as soon as that is known', async (_, settle) => {
        const { ask } = mount();
        ask();
        await pass();
        settle();
        await pass();
        expect(document.querySelector('.passage-ref')).toBeNull();
        expect(focused()).toBe('rail-btn');
        expect(document.activeElement).toBe(document.querySelector('.study-rail .rail-close'));
    });

    // Each way of moving on, then the list arrives: focus stays where the reader left it
    const moves: [string, (pane: PaneState) => void | Promise<unknown>, string][] = [
        ['another control took focus', () => elsewhere.focus(), 'elsewhere'],
        ['a verse was pressed', () => fireEvent.pointerDown(verse()), 'the page'],
        ['another tab came to the front', (pane) => pane.rail.show({ id: 'entities', kind: 'entities', title: "Who's here" }), 'the page'],
    ];
    it.each(moves)('leaves focus alone when %s first', async (_, move, stays) => {
        const { pane, ask } = mount();
        ask();
        await pass(100);
        await move(pane);
        await pass(100);
        answer.arrives(CATENA);
        await pass(5_000);
        expect(focused()).toBe(stays);
    });

    it.each<[string, (pane: PaneState) => void]>([
        ['another tab came to the front', (pane) => pane.rail.show({ id: 'entities', kind: 'entities', title: "Who's here" })],
        ['the rail was closed', (pane) => pane.rail.hide()],
    ])('and does not come back for it once the commentary is in front again after %s', async (_, move) => {
        const { pane, ask } = mount();
        ask();
        await pass(100);
        move(pane);
        await pass(100);
        pane.rail.activate('commentary');
        answer.arrives(CATENA);
        await pass(5_000);
        expect(document.querySelector('.passage-ref')).not.toBeNull();
        expect(focused()).toBe('the page');
    });

    it('a key press is not moving on: a screen reader\'s own keys would be one', async () => {
        const { ask } = mount();
        ask();
        await pass(100);
        await fireEvent.keyDown(document.body, { key: 'ArrowDown' });
        await pass(5_000);
        answer.arrives(CATENA);
        await pass();
        expect(focused()).toBe('passage-ref');
    });

    it('asked twice, the first is over when the reader leaves it and the second is answered once', async () => {
        const { ask } = mount();
        ask();
        await pass(100);
        elsewhere.focus();
        await pass(4_000);
        expect(focused()).toBe('elsewhere');
        elsewhere.blur();
        ask();
        await pass(4_000);
        expect(focused()).toBe('the page');
        answer.arrives(CATENA);
        await pass();
        expect(focused()).toBe('passage-ref');
        elsewhere.focus();
        await pass(5_000);
        expect(focused()).toBe('elsewhere');
    });

    it.each([
        ['is answered', async () => { answer.arrives(CATENA); await pass(); }],
        ['is given up', async () => { elsewhere.focus(); await pass(); }],
        ['loses its pane', async (unmount: () => void) => { unmount(); await pass(); }],
    ])('listens for the reader moving on only until the request %s', async (_, end) => {
        const live = watchListeners();
        const { unmount, ask } = mount();
        await pass();
        expect([...live]).toEqual([]);
        ask();
        await pass();
        expect([...live].sort()).toEqual(['focusin', 'pointerdown']);
        await end(unmount);
        expect([...live]).toEqual([]);
        answer.arrives(CATENA);
        await pass(5_000);
        expect(focused()).not.toBe('rail-btn');
    });

    // The panel answers before the pane listens, so no focusin of its own ends this one
    it('answered at once in a tab already read, leaves nothing listening', async () => {
        const live = watchListeners();
        const { pane, ask } = mount();
        pane.rail.show({ id: 'commentary', kind: 'commentary', title: 'Commentary' });
        answer.arrives(CATENA);
        await pass();
        expect(document.querySelector('.passage-ref')).not.toBeNull();
        ask();
        await pass();
        expect(focused()).toBe('passage-ref');
        expect([...live]).toEqual([]);
    });
});
