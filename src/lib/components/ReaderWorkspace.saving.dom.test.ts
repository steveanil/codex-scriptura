// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { VerseRecord } from '@codex-scriptura/core';

// The reader goes on while something is still being saved: another verse is
// selected, the chapter is left, the pane is closed, the button is pressed
// again. The workspace, the panes, the toolbar, the notes drawer and the
// database are real. Only the write waits until the test lets it through.

const writes = vi.hoisted(() => ({
    /** Null: a write goes straight through. Otherwise those waiting, in order. */
    waiting: null as null | { go: () => void; fail: () => void }[],
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => {
    const real = await importOriginal<typeof import('@codex-scriptura/db')>();
    const held = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A) => {
        const { waiting } = writes;
        if (waiting) await new Promise<void>((go, no) => waiting.push({ go, fail: () => no(new Error('disk full')) }));
        return write(...args);
    };
    return { ...real, saveAnnotation: held(real.saveAnnotation), deleteAnnotation: held(real.deleteAnnotation) };
});

const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto, afterNavigate: () => {}, onNavigate: () => {} }));
vi.mock('$lib/stores/preferences.svelte', () => ({
    preferences: {
        value: { activeTranslation: 'KJV', reader: {}, highlightPresets: [{ name: 'Yellow', id: 'y', color: '#facc15' }, { name: 'Green', id: 'g', color: '#22c55e' }] },
        update: () => {},
    },
}));
vi.mock('$lib/stores/translationLibrary.svelte', () => {
    const catalog = ['KJV', 'BSB'].map((id) => ({ id, abbreviation: id, name: id }));
    return {
        translationLibrary: { catalog, isInstalled: () => true, state: () => ({}), refresh: async () => {}, installedCoverage: async () => catalog.map((t) => ({ ...t, books: ['Matt'] })) },
        requestPaneTranslation: async (pane: PaneState, id: string) => pane.switchTranslation(id),
    };
});

import ReaderWorkspace from './ReaderWorkspace.svelte';
import { db, setKv } from '@codex-scriptura/db';
import type { PaneState } from '$lib/stores/splitPanes.svelte';
import { navHistory } from '$lib/stores/navHistory.svelte';
import { announcer } from '$lib/stores/announcer.svelte';
import { scratchPad } from '$lib/stores/scratchPad.svelte';
import { toast } from '$lib/stores/toast.svelte';
import { ui } from '$lib/stores/ui.svelte';

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;
globalThis.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof matchMedia;

// Matthew 17 has no verse 21 in the BSB, as in the real one. No edition the
// app ships joins verses, though the importers and the reader allow for it:
// here the BSB has 18:2 and 3 as one.
const CHAPTERS: Record<string, Record<number, (number | [number, number])[]>> = {
    KJV: { 17: [19, 20, 21, 22, 23], 18: [1, 2, 3] },
    BSB: { 17: [19, 20, 22, 23], 18: [1, [2, 3], 4] },
};
const record = (t: string, chapter: number, row: number | [number, number]): VerseRecord => {
    const [verse, verseEnd] = [row].flat();
    return {
        id: `${t}.Matt.${chapter}.${verse}`, translationId: t, book: 'Matt', chapter, verse, osisId: `Matt.${chapter}.${verse}`, text: `${t} words of verse ${verse}.`,
        ...(verseEnd ? { verseEnd } : {}),
    };
};

const root = (pane: number) => document.querySelectorAll<HTMLElement>('.pane-wrapper')[pane];
const verse = (pane: number, n: number) => root(pane).querySelector<HTMLElement>(`.verse[data-verse="${n}"]`)!;
const selected = (pane: number) => [...root(pane).querySelectorAll<HTMLElement>('.verse.selected')].map((v) => Number(v.dataset.verse));
const named = (at: ParentNode, name: string) => [...at.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;
const button = (pane: number, name: string) => named(root(pane).querySelector('.selection-toolbar')!, name);
const said = () => announcer.items.map((i) => i.text).filter((t) => !/ selected$/.test(t));
const toasts = () => toast.items.map((t) => t.message);
const stored = async () => (await db.annotations.toArray()).map((a) => `${a.type} ${a.verseStart} ${a.verseEnd}`).sort();
const settle = () => new Promise((r) => setTimeout(r, 30));

async function select(pane: number, ...verses: number[]) {
    for (const n of verses) await fireEvent.click(verse(pane, n), { detail: 1 });
}
async function letThrough(how: 'go' | 'fail' = 'go') {
    const { waiting } = writes;
    writes.waiting = null;
    for (const w of waiting ?? []) w[how]();
    await settle();
}

async function boot(panes: number, chapter = 17) {
    await db.verses.bulkPut(Object.entries(CHAPTERS).flatMap(([t, chapters]) => Object.entries(chapters).flatMap(([c, vs]) => vs.map((v) => record(t, Number(c), v)))));
    const at = (translation: string) => ({ book: 'Matt', chapter, translation });
    await setKv('splitPanes', { count: panes, locations: [at('KJV'), at('BSB')].slice(0, panes) });
    window.history.replaceState(null, '', `/read?book=Matt&chapter=${chapter}`);
    render(ReaderWorkspace);
    await waitFor(() => {
        expect(document.querySelectorAll('.pane-wrapper')).toHaveLength(panes);
        for (let i = 0; i < panes; i++) expect(root(i).querySelector('.verse')?.getAttribute('data-osis')).toMatch(`Matt.${chapter}.`);
    });
    await settle();
}

beforeEach(() => {
    announcer.items = [];
    toast.items = [];
    navHistory.clear();
    ui.annotationSidebarOpen = false;
    goto.mockClear();
});
afterEach(async () => {
    await letThrough();
    cleanup();
    scratchPad.close();
    await scratchPad.clear();
    await Promise.all([db.annotations.clear(), db.verses.clear(), db.kv.clear()]);
    vi.restoreAllMocks();
});

/** Select verse 19 and give the action, `times` in one go, with every write held from there on. */
async function start(pane: number, action: string, times = 1) {
    const press = (el: HTMLElement) => { for (let i = 0; i < times; i++) el.click(); };
    if (action === 'remove') {
        await select(pane, 19);
        await fireEvent.click(button(pane, 'Highlight Yellow'));
        await waitFor(() => expect(verse(pane, 19).getAttribute('style')).toContain('background'));
        await waitFor(() => expect(said()).toHaveLength(1));
        announcer.items = [];
    }
    await select(pane, 19);
    writes.waiting = [];
    if (action === 'highlight') press(button(pane, 'Highlight Yellow'));
    if (action === 'remove') press(button(pane, 'Remove highlight'));
    if (action === 'theme') {
        await fireEvent.click(button(pane, 'Theme'));
        await waitFor(() => expect(root(pane).querySelector('.theme-input')).not.toBeNull());
        await fireEvent.input(root(pane).querySelector('.theme-input')!, { target: { value: 'Faith' } });
        await waitFor(() => expect(named(root(pane), 'Tag').disabled).toBe(false));
        press(named(root(pane), 'Tag'));
    }
    if (action === 'note') {
        await fireEvent.click(button(pane, 'Note'));
        await waitFor(() => expect(document.querySelector('.note-editor textarea')).not.toBeNull());
        await fireEvent.input(document.querySelector('.note-editor textarea')!, { target: { value: 'My words' } });
        press(named(document.querySelector('.note-editor')!, 'Save Note'));
    }
    await waitFor(() => expect(writes.waiting?.length).toBeGreaterThan(0));
    await settle();
}
/** Leave whatever is still selected, and select these instead. */
const goOnTo = (pane: number, ...verses: number[]) => select(pane, ...selected(pane), ...verses);

const ENDS: [action: string, left: string[], heard: string[], shown: string[]][] = [
    ['highlight', ['highlight Matt.17.19 Matt.17.19'], ['Verse 19 highlighted'], []],
    ['remove', [], [], ['Highlight deleted']],
    ['theme', ['theme Matt.17.19 Matt.17.19'], [], ['Tagged with "Faith"']],
    ['note', ['note Matt.17.19 Matt.17.19'], [], ['Note saved']],
];
const CASES = [0, 1].flatMap((pane) => ENDS.map(([action, ...end]) => [action, pane, ...end] as const));

describe.each(CASES)('%s on verse 19 in pane %i while the write is slow', (action, pane, left, heard, shown) => {
    beforeEach(() => boot(pane + 1));

    it('ends the selection it was given for, once it is written', async () => {
        await start(pane, action);
        expect(said()).toEqual([]);
        expect(toasts()).toEqual([]);
        await letThrough();
        await waitFor(async () => expect(await stored()).toEqual(left));
        await waitFor(() => expect([said(), toasts()]).toEqual([heard, shown]));
        expect(selected(pane)).toEqual([]);
    });

    it('is still for verse 19 when the reader has gone on to verse 22, which stays selected', async () => {
        await start(pane, action);
        await goOnTo(pane, 22);
        await letThrough();
        await waitFor(async () => expect(await stored()).toEqual(left));
        await waitFor(() => expect([said(), toasts()]).toEqual([heard, shown]));
        expect(selected(pane)).toEqual([22]);
    });

    it('leaves the next chapter and what is selected there alone', async () => {
        await start(pane, action);
        await fireEvent.click(pane === 0 ? document.querySelector('#next-chapter')! : named(root(pane), 'Next chapter'));
        await waitFor(() => expect(verse(pane, 1)).toBeTruthy());
        await select(pane, 2);
        await letThrough();
        await waitFor(async () => expect(await stored()).toEqual(left));
        await waitFor(() => expect([said(), toasts()]).toEqual([heard.map(() => 'Verse 19 of Matthew 17 highlighted'), shown]));
        expect(selected(pane)).toEqual([2]);
    });

    it('that fails is never said to be done, says so, and keeps the selection for another try', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const before = await stored();
        await start(pane, action);
        await letThrough('fail');
        await waitFor(async () => expect(await stored()).toEqual(action === 'remove' ? ['highlight Matt.17.19 Matt.17.19'] : before));
        expect(said()).toEqual([]);
        const alert = () => [document.querySelector('.note-editor [role="alert"]')?.textContent];
        await waitFor(() => expect(action === 'note' ? alert() : toasts()).toEqual([expect.stringMatching(/could not be/)]));
        expect(said()).toEqual([]);
        expect(selected(pane)).toEqual([19]);
        if (action === 'note') expect(document.querySelector<HTMLTextAreaElement>('.note-editor textarea')!.value).toBe('My words');
    });

    it('that fails does not take the reader back from verse 22', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await start(pane, action);
        await goOnTo(pane, 22);
        await letThrough('fail');
        if (action !== 'note') await waitFor(() => expect(toasts()).toHaveLength(1));
        expect(selected(pane)).toEqual([22]);
    });
});

describe('while the write is slow', () => {
    it('leaving with nothing selected in the new chapter does not say "Selection cleared"', async () => {
        await boot(1);
        await start(0, 'highlight');
        await fireEvent.click(document.querySelector('#next-chapter')!);
        await waitFor(() => expect(verse(0, 1)).toBeTruthy());
        await letThrough();
        await waitFor(() => expect(said()).toEqual(['Verse 19 of Matthew 17 highlighted']));
    });

    it.each(['highlight', 'theme', 'remove', 'note'])('%s pressed twice is done once', async (action) => {
        await boot(1);
        await start(0, action, 2);
        expect(writes.waiting).toHaveLength(1);
        await letThrough();
        await waitFor(async () => expect(await stored()).toHaveLength(action === 'remove' ? 0 : 1));
        await waitFor(() => expect([...said(), ...toasts()]).toHaveLength(1));
        expect(selected(0)).toEqual([]);
    });

    it('a note begun on other verses is not wiped when the first one is written', async () => {
        await boot(1);
        await start(0, 'note');
        await goOnTo(0, 22);
        const field = () => document.querySelector<HTMLTextAreaElement>('.note-editor textarea')!;
        expect(field().value).toBe('');
        await fireEvent.input(field(), { target: { value: 'The next note' } });
        await letThrough();
        expect(field().value).toBe('The next note');
    });

    it('a highlight in two parts is written whole though its pane is closed after the first', async () => {
        await boot(2);
        await select(1, 19, 23);
        writes.waiting = [];
        await fireEvent.click(button(1, 'Highlight Yellow'));
        await waitFor(() => expect(writes.waiting).toHaveLength(1));
        await fireEvent.click(named(root(1), 'Close pane'));
        await waitFor(() => expect(document.querySelectorAll('.pane-wrapper')).toHaveLength(1));
        await letThrough();
        await waitFor(() => expect(said()).toEqual(['Verses 19 and 23 highlighted']));
        expect((await db.annotations.toArray()).map((a) => [a.verseStart, a.translation]).sort()).toEqual([['Matt.17.19', 'BSB'], ['Matt.17.23', 'BSB']]);
    });

    it('a highlight keeps the translation it was made in when another is chosen', async () => {
        await boot(1);
        await start(0, 'highlight');
        await fireEvent.change(document.querySelector('#translation-picker')!, { target: { value: 'BSB' } });
        await waitFor(() => expect(verse(0, 19).textContent).toContain('BSB'));
        await letThrough();
        expect((await db.annotations.toArray()).map((a) => [a.verseStart, a.translation])).toEqual([['Matt.17.19', 'KJV']]);
        expect(verse(0, 19).getAttribute('style')).toBe('');
        // Nothing on screen is highlighted, so the message says where it is
        expect(said()).toEqual(['Verse 19 of Matthew 17 in KJV highlighted']);
    });
});

describe.each([0, 1])('what does not write annotations, in pane %i', (pane) => {
    const words = (n: number) => `${pane ? 'BSB' : 'KJV'} words of verse ${n}.`;
    beforeEach(() => boot(pane + 1));

    it('Copy takes the verses it was pressed for, says how many, and leaves the newer selection', async () => {
        let copied = '';
        let done = () => {};
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: (t: string) => new Promise<void>((r) => { copied = t; done = r; }) } });
        await select(pane, 19);
        await fireEvent.click(button(pane, 'Copy'));
        await select(pane, 19, 22, 23);
        expect(toasts()).toEqual([]);
        done();
        await settle();
        vi.unstubAllGlobals();
        expect(copied).toBe(`${words(19)}\nMatthew 17:19 (${pane ? 'BSB' : 'KJV'})`);
        expect(toasts()).toEqual(['Copied 1 verse']);
        expect(selected(pane)).toEqual([22, 23]);
    });

    it('Scratch quotes them, and Graph opens at the first', async () => {
        await select(pane, 19);
        const quoted = fireEvent.click(button(pane, 'Scratch'));
        await quoted;
        await select(pane, 19, 22);
        await fireEvent.click(button(pane, 'Graph'));
        await settle();
        expect(scratchPad.content).toBe(`> ${words(19)}\n> - Matt 17:19 (${pane ? 'BSB' : 'KJV'})\n`);
        expect(goto).toHaveBeenCalledWith('/graph?verse=Matt.17.22');
        expect(selected(pane)).toEqual([22]);
    });
});

describe('verses on both sides of one the translation leaves out (Matthew 17:21 in the BSB)', () => {
    beforeEach(() => boot(2));
    const number = (n: number) => verse(1, n).querySelector<HTMLElement>('.verse-num')!;
    const range: Record<string, () => Promise<void>> = {
        'Shift+Down': async () => {
            number(20).focus();
            await fireEvent.keyDown(number(20), { key: ' ' });
            await fireEvent.keyDown(number(20), { key: 'ArrowDown', shiftKey: true });
            await fireEvent.keyUp(number(22), { key: 'ArrowDown' });
        },
        'Shift+click': async () => {
            await select(1, 20);
            await fireEvent.click(verse(1, 22), { shiftKey: true, detail: 1 });
        },
        'two clicks': () => select(1, 20, 22),
    };

    it.each(Object.keys(range))('by %s: the toolbar, the message, the copy, the highlight, the tag and the note are all of 20 and 22', async (how) => {
        let copied = '';
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied = t; } } });
        await range[how]();
        await waitFor(() => expect(announcer.items.map((i) => i.text)).toEqual(['Verses 20 and 22 selected']));
        expect(root(1).querySelector('.selection-count')!.textContent).toBe('2 verses selected');
        await fireEvent.click(button(1, 'Copy'));
        await settle();
        vi.unstubAllGlobals();
        expect(copied).toBe('BSB words of verse 20.\nMatthew 17:20 (BSB)\n\nBSB words of verse 22.\nMatthew 17:22 (BSB)');
        expect(toasts()).toEqual(['Copied 2 verses']);
        await fireEvent.click(button(1, 'Highlight Yellow'));
        await waitFor(() => expect(said()).toEqual(['Verses 20 and 22 highlighted']));
        await waitFor(async () => expect(await stored()).toEqual(['highlight Matt.17.20 Matt.17.20', 'highlight Matt.17.22 Matt.17.22']));
        await range[how]();
        await fireEvent.click(button(1, 'Note'));
        await waitFor(() => expect(document.querySelector('.note-editor .selection-indicator')?.textContent).toMatch(/Matt 17:20, 22/));
        await fireEvent.input(document.querySelector('.note-editor textarea')!, { target: { value: 'My words' } });
        await fireEvent.click(named(document.querySelector('.note-editor')!, 'Save Note'));
        await waitFor(() => expect(selected(1)).toEqual([]));
        await range[how]();
        await fireEvent.click(button(1, 'Theme'));
        await waitFor(() => expect(root(1).querySelector('.theme-input')).not.toBeNull());
        await fireEvent.input(root(1).querySelector('.theme-input')!, { target: { value: 'Faith' } });
        await fireEvent.keyDown(root(1).querySelector('.theme-input')!, { key: 'Enter' });
        await settle();
        await waitFor(async () => expect(await stored()).toEqual(['highlight', 'note', 'theme'].flatMap((t) => [`${t} Matt.17.20 Matt.17.20`, `${t} Matt.17.22 Matt.17.22`])));
    });

    it('nothing is left selected once both are deselected', async () => {
        await range['Shift+Down']();
        await select(1, 20, 22);
        expect(root(1).querySelector('.selection-toolbar')).toBeNull();
    });
});

describe('verses the edition joins (Matthew 18:2 and 3 here)', () => {
    const sayings = () => announcer.items.map((i) => i.text);
    const step = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key, shiftKey }).then(() => fireEvent.keyUp(document.activeElement!, { key, shiftKey }));
    beforeEach(() => boot(2, 18));

    it('are selected, said, copied, highlighted and noted as both, alone and in a range', async () => {
        let copied = '';
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied = t; } } });
        verse(1, 2).querySelector<HTMLElement>('.verse-num')!.focus();
        await step(' ');
        await waitFor(() => expect(sayings()).toEqual(['Verses 2 to 3 selected']));
        expect(root(1).querySelector('.selection-count')!.textContent).toBe('2 verses selected');
        await fireEvent.click(button(1, 'Copy'));
        expect(copied).toBe('BSB words of verse 2.\nMatthew 18:2-3 (BSB)');
        await step('ArrowDown', true);
        await waitFor(() => expect(sayings()).toEqual(['Verses 2 to 3 selected', 'Verses 2 to 4 selected']));
        await fireEvent.click(button(1, 'Copy'));
        vi.unstubAllGlobals();
        expect(copied).toBe('BSB words of verse 2. BSB words of verse 4.\nMatthew 18:2-4 (BSB)');
        await step('ArrowUp', true);
        await fireEvent.click(button(1, 'Highlight Yellow'));
        await waitFor(() => expect(said()).toEqual(['Verses 2 to 3 highlighted']));
        await waitFor(async () => expect(await stored()).toEqual(['highlight Matt.18.2 Matt.18.3']));
    });

    it('are deselected as both', async () => {
        await select(1, 2);
        await select(1, 2);
        expect(root(1).querySelector('.selection-toolbar')).toBeNull();
    });
});
