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
    return {
        ...real,
        saveAnnotation: held(real.saveAnnotation), saveAnnotations: held(real.saveAnnotations),
        deleteAnnotation: held(real.deleteAnnotation), deleteAnnotations: held(real.deleteAnnotations),
    };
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
import { toCommentaryEntry } from '@codex-scriptura/core';
import { db, setKv } from '@codex-scriptura/db';
import { PaneState } from '$lib/stores/splitPanes.svelte';
import { navHistory } from '$lib/stores/navHistory.svelte';
import { announcer } from '$lib/stores/announcer.svelte';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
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
    await Promise.all([db.annotations, db.verses, db.kv, db.commentaryEntries, db.datasets, db.resources].map((t) => t.clear()));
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
        const alert = () => [...document.querySelectorAll('.note-editor [role="alert"]')].map((a) => a.textContent);
        await waitFor(() => expect([...alert(), ...toasts()]).toEqual([expect.stringMatching(/could not be/)]));
        expect(said()).toEqual([]);
        expect(selected(pane)).toEqual([19]);
        if (action === 'note') expect(document.querySelector<HTMLTextAreaElement>('.note-editor textarea')!.value).toBe('My words');
    });

    it('that fails does not take the reader back from verse 22', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await start(pane, action);
        await goOnTo(pane, 22);
        await letThrough('fail');
        await waitFor(() => expect(toasts()).toEqual([expect.stringMatching(/could not be/)]));
        expect(selected(pane)).toEqual([22]);
    });
});

describe('while the write is slow', () => {
    it.each(['highlight', 'theme', 'remove'])('a note being written on another verse is not wiped when a %s given before is stored', async (action) => {
        await boot(1);
        await start(0, action);
        await select(0, 22);
        await fireEvent.click(button(0, 'Note'));
        const field = () => document.querySelector<HTMLTextAreaElement>('.note-editor textarea');
        await waitFor(() => expect(field()).not.toBeNull());
        await fireEvent.input(field()!, { target: { value: 'My words' } });
        await letThrough();
        expect(field()?.value).toBe('My words');
        expect(selected(0)).toContain(22);
    });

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

    it('nor are its tags, when neither note has any words yet', async () => {
        const tag = async (name: string) => {
            const input = document.querySelector<HTMLInputElement>('.note-editor input[aria-label="Add tag"]')!;
            await fireEvent.input(input, { target: { value: name } });
            await fireEvent.keyDown(input, { key: 'Enter' });
        };
        const tags = () => [...document.querySelectorAll('.note-editor .tag-pill')].map((t) => t.textContent!.replace('×', '').trim());
        await boot(1);
        await select(0, 19);
        await fireEvent.click(button(0, 'Note'));
        await waitFor(() => expect(document.querySelector('.note-editor')).not.toBeNull());
        await tag('faith');
        writes.waiting = [];
        await fireEvent.click(named(document.querySelector('.note-editor')!, 'Save Note'));
        await waitFor(() => expect(writes.waiting).toHaveLength(1));
        // Straight to 22, so that the editor stays
        await select(0, 22, 19);
        await tag('prayer');
        await letThrough();
        expect(tags()).toEqual(['prayer']);
        await waitFor(async () => expect((await db.annotations.toArray()).map((a) => a.tags)).toEqual([['faith']]));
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

    // One passage: 20 and 22 follow each other on that page
    it.each(Object.keys(range))('by %s: the toolbar, the message, the copy, the highlight, the tag and the note are all of 20 to 22', async (how) => {
        let copied = '';
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied = t; } } });
        await range[how]();
        await waitFor(() => expect(announcer.items.map((i) => i.text)).toEqual(['Verses 20 to 22 selected']));
        // Counted as they are on screen
        expect(root(1).querySelector('.selection-count')!.textContent).toBe('2 verses selected');
        await fireEvent.click(button(1, 'Copy'));
        await waitFor(() => expect(toasts()).toEqual(['Copied 2 verses']));
        vi.unstubAllGlobals();
        expect(copied).toBe('BSB words of verse 20. BSB words of verse 22.\nMatthew 17:20-22 (BSB)');
        await fireEvent.click(button(1, 'Highlight Yellow'));
        await waitFor(() => expect(said()).toEqual(['Verses 20 to 22 highlighted']));
        await range[how]();
        await fireEvent.click(button(1, 'Note'));
        await waitFor(() => expect(document.querySelector('.note-editor .selection-indicator')?.textContent).toMatch(/Matt 17:20-22$/));
        await fireEvent.input(document.querySelector('.note-editor textarea')!, { target: { value: 'My words' } });
        await fireEvent.click(named(document.querySelector('.note-editor')!, 'Save Note'));
        await waitFor(() => expect(selected(1)).toEqual([]));
        await range[how]();
        await fireEvent.click(button(1, 'Theme'));
        await waitFor(() => expect(root(1).querySelector('.theme-input')).not.toBeNull());
        await fireEvent.input(root(1).querySelector('.theme-input')!, { target: { value: 'Faith' } });
        await fireEvent.keyDown(root(1).querySelector('.theme-input')!, { key: 'Enter' });
        await waitFor(async () => expect(await stored()).toEqual(['highlight', 'note', 'theme'].map((t) => `${t} Matt.17.20 Matt.17.22`)));
        // Beside it the KJV, which has verse 21: the note is on all three, the highlight stays in the BSB
        const marked = (pane: number) => [...root(pane).querySelectorAll<HTMLElement>('.verse:has(.verse-num.has-note)')].map((v) => Number(v.dataset.verse));
        await waitFor(() => expect([marked(0), marked(1)]).toEqual([[20, 21, 22], [20, 22]]));
        expect([20, 21, 22].map((n) => verse(0, n).getAttribute('style'))).toEqual(['', '', '']);
    });

    it('parts where a verse on screen is left out, and a single verse beside the gap is that verse', async () => {
        await select(1, 19);
        await fireEvent.click(verse(1, 23), { shiftKey: true, detail: 1 });
        await select(1, 20);
        await waitFor(() => expect(announcer.items.at(-1)?.text).toBe('Verses 19 and 22 to 23 selected'));
        await select(1, 19, 23);
        await waitFor(() => expect(announcer.items.at(-1)?.text).toBe('Verse 22 selected'));
        await fireEvent.click(button(1, 'Highlight Yellow'));
        await waitFor(async () => expect(await stored()).toEqual(['highlight Matt.17.22 Matt.17.22']));
    });

    it('nothing is left selected once both are deselected', async () => {
        await range['Shift+Down']();
        await select(1, 20, 22);
        expect(root(1).querySelector('.selection-toolbar')).toBeNull();
    });

    const highlight = async (name: string, ...verses: number[]) => {
        const before = said().length;
        await select(1, ...verses);
        await fireEvent.click(button(1, `Highlight ${name}`));
        await waitFor(() => expect(said()).toHaveLength(before + 1));
    };
    const colours = async () => (await db.annotations.toArray()).map((a) => `${a.verseStart.slice(8)}-${a.verseEnd.slice(8)} ${a.color!.includes('34, 197, 94') ? 'green' : a.color}`).sort();

    it('highlighted one by one and then recoloured together: nothing is stored on 21, and erasing both leaves nothing', async () => {
        await highlight('Yellow', 20);
        await highlight('Yellow', 22);
        await highlight('Green', 20, 22);
        expect(await colours()).toEqual(['20-20 green', '22-22 green']);
        for (const n of [20, 22]) {
            await select(1, n);
            await fireEvent.click(button(1, 'Remove highlight'));
            await waitFor(() => expect(selected(1)).toEqual([]));
        }
        await waitFor(async () => expect(await colours()).toEqual([]));
    });

    it('with one of them highlighted already, the other gets a highlight of its own', async () => {
        await highlight('Yellow', 20);
        await highlight('Green', 20, 22);
        expect(await colours()).toEqual(['20-20 green', '22-22 green']);
    });

    it('what lies on 21 alone is not theirs to edit or erase', async () => {
        const on21 = { book: 'Matt', verseStart: 'Matt.17.21', verseEnd: 'Matt.17.21', data: '', tags: [], created: 1, modified: 1, synced: false };
        // The one on 23 shows when this pane has them
        await db.annotations.bulkPut([
            { ...on21, id: 'n', type: 'note', data: 'From the KJV' }, { ...on21, id: 'h', type: 'highlight', color: '#facc15' },
            { ...on21, id: 'm', type: 'note', verseStart: 'Matt.17.23', verseEnd: 'Matt.17.23' },
        ]);
        await waitFor(() => expect(number(23).classList).toContain('has-note'));
        await select(1, 20, 22);
        expect(button(1, 'Edit note')).toBeUndefined();
        await fireEvent.click(button(1, 'Remove highlight'));
        await settle();
        expect(await stored()).toEqual(['highlight Matt.17.21 Matt.17.21', 'note Matt.17.21 Matt.17.21', 'note Matt.17.23 Matt.17.23']);
    });

    it('the commentary goes where the verse chosen last is, as it does in a translation that has 21', async () => {
        const passages = [['a', 19, 21], ['b', 22, 23]].map(([id, from, to]) => toCommentaryEntry({ id: `${id}`, startRef: `Matt.17.${from}`, endRef: `Matt.17.${to}`, content: '> Words.\n\n**Bede.** More.' }, 'catena'));
        await db.commentaryEntries.bulkPut(passages);
        await db.resources.put({ id: 'catena', type: 'commentary', title: 'Catena', provenance: [], license: { spdx: 'public-domain', name: 'Public domain' } } as never);
        await db.datasets.put({ id: 'commentary:catena', version: '1', contentHash: 'a', installedAt: 1, recordCount: 2, resourceId: 'catena' });
        datasetStatus.watch();
        const shown = async (pane: number) => {
            await fireEvent.click(root(pane).querySelector('.rail-toggle-btn')!);
            await fireEvent.click([...root(pane).querySelectorAll('.rail-empty-item')].find((b) => /Commentary/.test(b.textContent!))!);
            const went: (string | null)[] = [];
            for (const n of [20, 22]) {
                await select(pane, n);
                await settle();
                await waitFor(() => expect(root(pane).querySelector('.commentary-panel .entry')).not.toBeNull());
                went.push(root(pane).querySelector('.commentary-panel .entry')!.getAttribute('data-entry'));
            }
            return went;
        };
        expect([await shown(0), await shown(1)]).toEqual([['a', 'b'], ['a', 'b']]);
    });
});

it('a note being written over a verse the translation leaves out stays when an update of the text brings that verse', async () => {
    const load = vi.spyOn(PaneState.prototype, 'load');
    await boot(2);
    const pane = load.mock.contexts.find((p) => (p as PaneState).translation === 'BSB') as PaneState;
    load.mockRestore();
    const field = () => document.querySelector<HTMLTextAreaElement>('.note-editor textarea');
    await select(1, 20, 22);
    await fireEvent.click(button(1, 'Note'));
    await waitFor(() => expect(field()).not.toBeNull());
    await fireEvent.input(field()!, { target: { value: 'A long draft' } });
    await db.verses.put(record('BSB', 17, 21));
    await pane.refreshText();
    await waitFor(() => expect(verse(1, 21)).not.toBeNull());
    await settle();
    expect(field()?.value).toBe('A long draft');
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

describe('a write that the database refuses', () => {
    /** Have the store refuse its nth put or delete of an annotation from now on, once. */
    function refuse(op: 'put' | 'delete', nth: number) {
        const real = IDBObjectStore.prototype[op] as (...args: unknown[]) => IDBRequest;
        let n = 0;
        vi.spyOn(IDBObjectStore.prototype, op).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
            if (this.name === 'annotations' && ++n === nth) throw new DOMException('no room', 'QuotaExceededError');
            return real.apply(this, args);
        } as never);
    }
    const editor = () => document.querySelector<HTMLElement>('.note-editor');
    const field = () => document.querySelector<HTMLTextAreaElement>('.note-editor textarea');
    const save = () => fireEvent.click(named(editor()!, 'Save Note'));
    const parts = [19, 21, 23].map((v) => `note Matt.17.${v} Matt.17.${v}`);
    const notes = async () => (await db.annotations.toArray()).map((a) => a.data);
    beforeEach(async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        ui.notePrefill = { text: '', anchors: [], request: 0 };
        await boot(1);
    });

    it.each(['the toolbar', 'the scratch pad'].flatMap((from) => [1, 2, 3].map((nth) => [from, nth] as const)))('a note in three parts from %s, number %i refused: none is stored, and Save again stores each once', async (from, nth) => {
        if (from === 'the toolbar') {
            await select(0, 19, 21, 23);
            await fireEvent.click(button(0, 'Note'));
            await waitFor(() => expect(field()).not.toBeNull());
            await fireEvent.input(field()!, { target: { value: 'My words' } });
        } else {
            ui.requestNotePrefill('My words', [19, 21, 23].map((v) => `Matt.17.${v}`));
            await waitFor(() => expect(field()?.value).toBe('My words'));
        }
        refuse('put', nth);
        await save();
        await waitFor(() => expect(editor()!.querySelector('[role="alert"]')?.textContent).toMatch(/could not be saved/));
        vi.mocked(IDBObjectStore.prototype.put).mockRestore();
        expect(await stored()).toEqual([]);
        expect(field()!.value).toBe('My words');
        expect(toasts()).toEqual([]);
        await save();
        await waitFor(() => expect(toasts()).toEqual(['Note saved']));
        expect(await stored()).toEqual(parts);
    });

    const leave: Record<string, () => Promise<unknown>> = {
        'the drawer is closed': async () => fireEvent.click(document.querySelector('.sidebar-overlay')!),
        'the drawer is closed and opened again': async () => {
            await fireEvent.click(document.querySelector('.sidebar-overlay')!);
            await fireEvent.click(button(0, 'Note'));
        },
        'other verses are selected': () => goOnTo(0, 22),
        'the drawer is closed and other verses are selected': async () => {
            await fireEvent.click(document.querySelector('.sidebar-overlay')!);
            await goOnTo(0, 22);
        },
        'the other tab is opened': async () => fireEvent.click(named(document.querySelector('.sidebar-tabs')!, 'All Annotations')),
        'the reader is left': async () => cleanup(),
    };
    it.each(Object.keys(leave))('a note whose write fails after %s: it says so, keeps the text, and is stored once on its own verse', async (what) => {
        await start(0, 'note');
        await leave[what]();
        await letThrough('fail');
        await waitFor(() => expect(toast.items.map((t) => [t.message, t.action?.label])).toEqual([['The note on Matt 17:19 could not be saved', 'Try again']]));
        expect(toast.items[0].lasts).toBeUndefined();
        expect(await stored()).toEqual([]);
        // The text is in one place, so it cannot be saved twice
        expect(field()?.value ?? '').toBe('');
        writes.waiting = [];
        const again = toast.act(toast.items[0].id);
        await waitFor(() => expect(writes.waiting).toHaveLength(1));
        await letThrough('fail');
        await again;
        expect(toasts()).toEqual(['The note on Matt 17:19 could not be saved']);
        await toast.act(toast.items[0].id);
        expect(await stored()).toEqual(['note Matt.17.19 Matt.17.19']);
        expect(await notes()).toEqual(['My words']);
        expect(toasts()).toEqual(['Note saved']);
        if (what.includes('other verses')) expect(selected(0)).toEqual([22]);
    });

    const reopen = leave['the drawer is closed and opened again'];
    const type = (value: string) => fireEvent.input(field()!, { target: { value } });

    it('Try again saves the first note and leaves the second one being written on the same verse alone', async () => {
        await start(0, 'note');
        await fireEvent.click(document.querySelector('.sidebar-overlay')!);
        await letThrough('fail');
        await waitFor(() => expect(toasts()).toEqual(['The note on Matt 17:19 could not be saved']));
        await fireEvent.click(button(0, 'Note'));
        await type('A second note');
        await toast.act(toast.items[0].id);
        await settle();
        expect(await notes()).toEqual(['My words']);
        expect(toasts()).toEqual(['Note saved']);
        expect(selected(0)).toEqual([19]);
        expect(field()?.value).toBe('A second note');
        await save();
        await waitFor(async () => expect((await notes()).sort()).toEqual(['A second note', 'My words']));
        await waitFor(() => expect(selected(0)).toEqual([]));
    });

    it.each([['in the same editor', async () => {}], ['with the drawer closed and opened again', reopen]])('what is written %s while the note is still being saved is not wiped when it is', async (_, meanwhile) => {
        await start(0, 'note');
        await meanwhile();
        await type('My words and more');
        await letThrough();
        await waitFor(() => expect(toasts()).toEqual(['Note saved']));
        expect(await notes()).toEqual(['My words']);
        expect(field()?.value).toBe('My words and more');
    });

    it('writing on while the note is being saved, and it fails: the editor says so and has all of it, so it is stored once', async () => {
        await start(0, 'note');
        await type('My words and more');
        await letThrough('fail');
        await waitFor(() => expect(editor()!.querySelector('[role="alert"]')?.textContent).toMatch(/could not be saved/));
        expect(toasts()).toEqual([]);
        expect(field()!.value).toBe('My words and more');
        await save();
        await waitFor(() => expect(toasts()).toEqual(['Note saved']));
        expect(await notes()).toEqual(['My words and more']);
    });

    it('a note from the scratch pad whose write fails behind a closed drawer keeps its text too', async () => {
        ui.requestNotePrefill('My words', ['Matt.17.19', 'Matt.17.23']);
        await waitFor(() => expect(field()?.value).toBe('My words'));
        writes.waiting = [];
        await save();
        await waitFor(() => expect(writes.waiting).toHaveLength(1));
        await fireEvent.click(document.querySelector('.sidebar-overlay')!);
        await letThrough('fail');
        await waitFor(() => expect(toasts()).toEqual(['The note on Matt 17:19, Matt 17:23 could not be saved']));
        await toast.act(toast.items[0].id);
        expect(await stored()).toEqual([parts[0], parts[2]]);
    });

    it.each([1, 2])('two highlights taken off, delete %i refused: both are still there, and it says so', async (nth) => {
        await select(0, 19, 23);
        await fireEvent.click(button(0, 'Highlight Yellow'));
        await waitFor(() => expect(verse(0, 23).getAttribute('style')).toContain('background'));
        const both = await stored();
        await select(0, 19, 23);
        refuse('delete', nth);
        await fireEvent.click(button(0, 'Remove highlight'));
        await waitFor(() => expect(toasts()).toEqual(['The highlight could not be removed']));
        expect(await stored()).toEqual(both);
        expect(selected(0)).toEqual([19, 23]);
    });
});
