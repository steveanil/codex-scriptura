// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { Annotation, VerseRecord } from '@codex-scriptura/core';

// The chapter's text from the keyboard (issue #515): one Tab stop, the arrows,
// selecting, and where the focus goes afterwards. What needs layout, a real
// Tab or a real pointer is in tests/e2e/keyboard-reading.mjs.

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import ReaderPane from './ReaderPane.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';
import { announcer } from '$lib/stores/announcer.svelte';
import { ui } from '$lib/stores/ui.svelte';

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const TEXT = ['These are the sons of Noah', 'The sons of Japheth', 'And the sons of Gomer', 'The sons of Javan', 'By these were the isles divided'];
const record = (i: number, chapter = 10): VerseRecord => ({
    id: `KJV.Gen.${chapter}.${i + 1}`, translationId: 'KJV', book: 'Gen', chapter, verse: i + 1, osisId: `Gen.${chapter}.${i + 1}`, text: TEXT[i],
    ...(i === 1 ? { notes: JSON.stringify([{ at: 19, runs: ['A note'] }]) } : {}),
}) as VerseRecord;

let pane: PaneState;
let saved: Annotation[];
let openSidebar: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
    announcer.items = [];
    ui.annotationSidebarOpen = false;
    saved = [];
    openSidebar = vi.fn<() => void>(() => { ui.annotationSidebarOpen = true; });
    pane = new PaneState({ book: 'Gen', chapter: 10, translation: 'KJV' });
    pane.verses = TEXT.map((_, i) => record(i));
    pane.loading = false;
    render(ReaderPane, {
        pane, highlightColors: [{ name: 'Yellow', id: 'y', value: 'rgba(250, 204, 21, 0.4)' }], showVerseNumbers: true,
        onSaveAnnotation: async (a: Annotation) => { saved.push(a); }, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: openSidebar,
    });
    await tick();
});
afterEach(() => { cleanup(); pane.dispose(); vi.useRealTimers(); });

const number = (n: number) => document.querySelector<HTMLElement>(`.verse[data-verse="${n}"] .verse-num`)!;
const focus = () => document.activeElement as HTMLElement;
const stops = () => [...document.querySelectorAll<HTMLElement>('.verse-flow [tabindex="0"], .verse-flow button:not([tabindex]), .verse-flow a:not([tabindex])')];
/** A key press where the focus is, and what follows from it. */
async function press(...keys: string[]) {
    for (const k of keys) {
        const shiftKey = k.startsWith('Shift+');
        const key = k.replace('Shift+', '');
        await fireEvent.keyDown(focus(), { key, shiftKey });
        await fireEvent.keyUp(focus(), { key, shiftKey });
        await tick();
    }
}
/** The words of a verse pressed with a mouse. */
async function click(n: number, shiftKey = false) {
    const el = document.querySelector(`.verse[data-verse="${n}"]`)!;
    await fireEvent.pointerDown(el);
    await fireEvent.click(el, { shiftKey, detail: 1 });
}

describe('the text is one Tab stop', () => {
    it('the number of the first verse, then of the verse last used', async () => {
        expect(stops()).toEqual([number(1)]);
        number(1).focus();
        await press('ArrowDown', 'ArrowDown');
        expect(focus()).toBe(number(3));
        expect(stops()).toEqual([number(3)]);
        await press('End');
        expect(focus()).toBe(number(5));
        await press('Home');
        expect(focus()).toBe(number(1));
    });

    it('the control inside a verse while that has the focus', async () => {
        number(2).focus();
        await press('ArrowRight');
        const name = document.querySelector<HTMLElement>('.verse[data-verse="2"] mark')!;
        expect(focus()).toBe(name);
        expect(stops()).toEqual([name]);
        await press('ArrowDown');
        expect(focus()).toBe(number(3));
        expect(stops()).toEqual([number(3)]);
    });

    it('an open note adds none', async () => {
        number(2).focus();
        await press('ArrowRight', 'ArrowRight', 'Enter');
        expect(document.querySelector('.verse-notes')).not.toBeNull();
        expect(focus().className).toBe('fn-call');
        expect(stops()).toHaveLength(1);
        await press('Escape');
        expect(document.querySelector('.verse-notes')).toBeNull();
        expect(focus().className).toBe('fn-call');
    });

    it('a verse is a toggle button beside its words, and the words have no role', () => {
        expect(number(3).getAttribute('role')).toBe('button');
        expect(number(3).getAttribute('aria-label')).toBe('Verse 3');
        expect(number(3).getAttribute('aria-pressed')).toBe('false');
        expect(document.querySelector('.verse[role], .verse[tabindex]')).toBeNull();
    });
});

describe('selecting', () => {
    it('Space and Enter toggle the verse; Shift and an arrow select what a Shift+click there does', async () => {
        number(2).focus();
        await press(' ');
        expect(pane.selectedVerses).toEqual([2]);
        expect(number(2).getAttribute('aria-pressed')).toBe('true');
        await press('Enter');
        expect(pane.selectedVerses).toEqual([]);
        await press(' ', 'Shift+ArrowDown', 'Shift+ArrowDown');
        const byKeys = [...pane.selectedVerses];
        await press('Escape');
        expect(pane.selectedVerses).toEqual([]);
        await click(2);
        await click(4, true);
        expect(byKeys).toEqual([2, 3, 4]);
        expect(pane.selectedVerses).toEqual(byKeys);
    });

    it('a held key toggles once', async () => {
        number(2).focus();
        await fireEvent.keyDown(focus(), { key: ' ' });
        await fireEvent.keyDown(focus(), { key: ' ', repeat: true });
        expect(pane.selectedVerses).toEqual([2]);
    });

    it('leaves keys with Alt, Ctrl or Meta alone', async () => {
        number(3).focus();
        for (const mod of ['altKey', 'ctrlKey', 'metaKey']) {
            const left = await fireEvent.keyDown(focus(), { key: 'ArrowUp', [mod]: true });
            expect(left).toBe(true);
        }
        expect(focus()).toBe(number(3));
    });

    it('is said once it has settled: a held Shift+Down is one message, a double-click none, another chapter none', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const said = () => announcer.items.map((i) => i.text);
        number(1).focus();
        await press(' ');
        await vi.advanceTimersByTimeAsync(1000);
        expect(said()).toEqual(['Verse 1 selected']);
        for (let i = 0; i < 3; i++) {
            await fireEvent.keyDown(focus(), { key: 'ArrowDown', shiftKey: true, repeat: i > 0 });
            await vi.advanceTimersByTimeAsync(i === 0 ? 700 : 40);
        }
        expect(said()).toEqual(['Verse 1 selected']);
        await fireEvent.keyUp(focus(), { key: 'ArrowDown', shiftKey: true });
        await vi.advanceTimersByTimeAsync(1000);
        expect(said()).toEqual(['Verse 1 selected', 'Verses 1 to 4 selected']);
        await click(5);
        await click(5);
        await vi.advanceTimersByTimeAsync(1000);
        expect(said()).toHaveLength(2);
        pane.loading = true;
        pane.selectedVerses = [];
        await tick();
        pane.loading = false;
        await vi.advanceTimersByTimeAsync(1000);
        expect(said()).toHaveLength(2);
        await click(2);
        await vi.advanceTimersByTimeAsync(1000);
        await press('Escape');
        await vi.advanceTimersByTimeAsync(1000);
        expect(said().slice(2)).toEqual(['Verse 2 selected', 'Selection cleared']);
    });
});

describe('one message for one action', () => {
    const said = () => announcer.items.map((i) => i.text);
    const wait = () => vi.advanceTimersByTimeAsync(1000);
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    const button = (name: string) => [...document.querySelectorAll<HTMLElement>('.selection-toolbar button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;

    it('a highlight says so in place of "Selection cleared"; Clear and Escape say that', async () => {
        number(3).focus();
        await press(' ', 'Shift+ArrowDown');
        await wait();
        await fireEvent.click(button('Highlight Yellow'));
        await wait();
        expect(saved).toHaveLength(1);
        expect(said()).toEqual(['Verses 3 to 4 selected', 'Verses 3 to 4 highlighted']);
        announcer.items = [];
        number(2).focus();
        await press(' ');
        await wait();
        await fireEvent.click(button('Clear'));
        await wait();
        expect(said()).toEqual(['Verse 2 selected', 'Selection cleared']);
    });

    it('a selection that goes with a note or a tag, which have a toast, says nothing here', async () => {
        number(2).focus();
        await press(' ');
        await wait();
        pane.selectedVerses = [];
        await wait();
        expect(said()).toEqual(['Verse 2 selected']);
        // The next one is said again
        await press(' ');
        await wait();
        expect(said()).toEqual(['Verse 2 selected', 'Verse 2 selected']);
    });

    it('a name says what it opened', async () => {
        number(2).focus();
        await press('ArrowRight', 'Enter');
        await wait();
        expect(said()).toEqual(['Lineage of Japheth opened in the study rail']);
    });
});

describe('a press on a number or a name', () => {
    it('leaves it unfocusable only while the button goes down, so that a drag can start there, and the Tab stop is as it was', async () => {
        for (const el of [number(1), number(3), document.querySelector<HTMLElement>('.verse[data-verse="2"] mark')!]) {
            const before = el.getAttribute('tabindex');
            expect(before).not.toBeNull();
            await fireEvent.pointerDown(el);
            await fireEvent.mouseDown(el);
            expect(el.hasAttribute('tabindex')).toBe(false);
            await new Promise((r) => setTimeout(r));
            expect(el.getAttribute('tabindex')).toBe(before);
        }
        expect(stops()).toEqual([number(1)]);
    });

    it('twice, the second time before the first has given it back, still leaves the text its Tab stop', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const el = number(3);
        for (let i = 0; i < 2; i++) {
            await fireEvent.pointerDown(el);
            await fireEvent.mouseDown(el);
            await fireEvent.click(el, { detail: i + 1 });
        }
        await vi.advanceTimersByTimeAsync(50);
        expect(stops()).toEqual([number(3)]);
    });

    it('leaves nothing on a name whose click has closed the tab that made it a control', async () => {
        const name = document.querySelector<HTMLElement>('.verse[data-verse="2"] mark')!;
        await fireEvent.mouseDown(name);
        name.removeAttribute('role');
        await new Promise((r) => setTimeout(r));
        expect(name.hasAttribute('tabindex')).toBe(false);
    });

    it('does not turn away a focus that a screen reader puts there afterwards', async () => {
        await click(3);
        number(4).focus();
        expect(focus()).toBe(number(4));
    });
});

describe('where the focus goes afterwards', () => {
    const button = (name: string) => [...document.querySelectorAll<HTMLElement>('.selection-toolbar button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name)!;
    /** Enter on a button that has the focus is a click with no pointer. */
    async function activate(b: HTMLElement) {
        b.focus();
        await fireEvent.keyDown(b, { key: 'Enter' });
        await fireEvent.click(b, { detail: 0 });
    }

    it('back to the verse after Clear and after a highlight', async () => {
        number(3).focus();
        await press(' ');
        await activate(button('Clear'));
        await waitFor(() => expect(focus()).toBe(number(3)));
        await press(' ');
        await activate(button('Highlight Yellow'));
        await waitFor(() => expect(focus()).toBe(number(3)));
        expect(saved).toHaveLength(1);
        expect(pane.selectedVerses).toEqual([]);
    });

    it('nowhere when a pointer pressed the button', async () => {
        await click(3);
        const clear = button('Clear');
        clear.focus();
        await fireEvent.pointerDown(clear);
        await fireEvent.click(clear, { detail: 1 });
        await waitFor(() => expect(document.querySelector('.selection-toolbar')).toBeNull());
        await tick();
        expect(focus()).toBe(document.body);
    });

    it('back to the name in a verse drawn again, and again when its rail closes', async () => {
        number(2).focus();
        await press('ArrowRight');
        const before = focus();
        await press('Enter');
        await waitFor(() => expect(document.querySelector('.lineage-active')).not.toBeNull());
        await waitFor(() => expect(focus().tagName).toBe('MARK'));
        expect(focus()).not.toBe(before);
        expect(focus().textContent).toBe('Japheth');
        await activate(document.querySelector<HTMLElement>('.study-rail .rail-close')!);
        await waitFor(() => expect(focus().textContent).toBe('Japheth'));
        expect(document.querySelector('.study-rail')).toBeNull();
    });

    it('back to the verse when the notes drawer opened from its toolbar closes', async () => {
        number(4).focus();
        await press(' ');
        await activate(button('Note'));
        expect(openSidebar).toHaveBeenCalledOnce();
        await tick();
        // The drawer took the focus and went away with it
        focus().blur();
        ui.annotationSidebarOpen = false;
        await waitFor(() => expect(focus()).toBe(number(4)));
        expect(pane.selectedVerses).toEqual([4]);
    });

    it('into the new chapter when a move takes the text away', async () => {
        number(3).focus();
        pane.loading = true;
        await tick();
        expect(focus()).toBe(document.body);
        pane.chapter = 11;
        pane.verses = TEXT.map((_, i) => record(i, 11));
        pane.loading = false;
        await waitFor(() => expect(focus()).toBe(number(1)));
    });

    it('not into it when the reader has gone elsewhere meanwhile', async () => {
        const elsewhere = document.body.appendChild(document.createElement('input'));
        number(3).focus();
        pane.loading = true;
        await tick();
        elsewhere.focus();
        elsewhere.blur();
        pane.loading = false;
        await tick();
        await tick();
        expect(focus()).toBe(document.body);
        elsewhere.remove();
    });
});

describe('Escape', () => {
    it('leaves the selection alone while the notes drawer, a dialog or a menu is open, or in another control', async () => {
        await click(2);
        ui.annotationSidebarOpen = true;
        await fireEvent.keyDown(document.body, { key: 'Escape' });
        ui.annotationSidebarOpen = false;
        for (const role of ['dialog', 'menu']) {
            const over = document.body.appendChild(document.createElement('div'));
            over.setAttribute('role', role);
            await fireEvent.keyDown(document.body, { key: 'Escape' });
            over.remove();
        }
        const field = document.body.appendChild(document.createElement('input'));
        field.focus();
        await fireEvent.keyDown(field, { key: 'Escape' });
        field.remove();
        expect(pane.selectedVerses).toEqual([2]);
        await fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(pane.selectedVerses).toEqual([]);
    });
});
