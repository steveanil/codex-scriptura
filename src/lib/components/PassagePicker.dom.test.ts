// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { Translation, VerseRecord } from '@codex-scriptura/core';

// A typed reference with a verse ("Exod 2:3") asks for that verse to be
// flashed, but only once the pane really shows that chapter (issue #514).
// PaneState is real; the database is mocked.

const CANON: Record<string, number[]> = { Gen: [1, 2, 3], Exod: [1, 2] };

const db = vi.hoisted(() => ({
    getChapter: vi.fn(),
    getBookList: vi.fn(),
    getChapterList: vi.fn(),
    observeAnnotationsForBook: vi.fn(),
    getEntitiesForChapter: vi.fn(),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@codex-scriptura/db')>()),
    ...db,
}));

import PassagePicker from './PassagePicker.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';

function verse(b: string, c: number): VerseRecord {
    return { id: `KJV:${b}.${c}.1`, translationId: 'KJV', book: b, chapter: c, verse: 1, osisId: `${b}.${c}.1`, text: 'x' };
}

const translations = [{ id: 'KJV', abbreviation: 'KJV', name: 'King James Version' }] as Translation[];

/** Exodus 2 is read only when the test lets it go. */
let releaseExod2: (() => void) | null = null;
function holdExodus2() {
    db.getChapter.mockImplementation((_t: string, b: string, c: number) => {
        if (b === 'Exod' && c === 2) return new Promise<VerseRecord[]>((r) => { releaseExod2 = () => r([verse(b, c)]); });
        return Promise.resolve(CANON[b]?.includes(c) ? [verse(b, c)] : []);
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    releaseExod2 = null;
    db.getBookList.mockResolvedValue(Object.keys(CANON));
    db.getChapterList.mockImplementation(async (_t: string, b: string) => CANON[b] ?? []);
    db.getChapter.mockImplementation(async (_t: string, b: string, c: number) => (CANON[b]?.includes(c) ? [verse(b, c)] : []));
    db.getEntitiesForChapter.mockResolvedValue({ persons: [], places: [], events: [] });
    db.observeAnnotationsForBook.mockImplementation(() => ({
        subscribe: (obs: { next: (a: unknown[]) => void }) => {
            obs.next([]);
            return { unsubscribe: () => {} };
        },
    }));
});
afterEach(cleanup);

/** A loaded pane at the location, with its picker open. */
async function openPicker(book: string, chapter: number) {
    const pane = new PaneState({ book, chapter, translation: 'KJV' });
    await pane.load();
    // The picker's own move: awaiting it means the move is over, landed or not.
    const nav = vi.spyOn(pane, 'navigateTo');
    const pickerMove = () => nav.mock.results[0].value;
    const onVerse = vi.fn();
    render(PassagePicker, { pane, translations, onVerse });
    pane.bookSelectorOpen = true;
    const input = await screen.findByRole('textbox', { name: 'Book or reference' });
    db.getChapter.mockClear();
    return { pane, onVerse, pickerMove, input };
}

async function enter(input: HTMLElement, text: string) {
    await fireEvent.input(input, { target: { value: text } });
    await fireEvent.keyDown(input, { key: 'Enter' });
}

/** Let a finished navigation's caller run to its end. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('PassagePicker verse of a typed reference', () => {
    it('lands on the chapter and asks for the verse once', async () => {
        const { pane, onVerse, input } = await openPicker('Gen', 1);
        await enter(input, 'Exod 2:3');
        await waitFor(() => expect(onVerse).toHaveBeenCalled());
        await settle();
        expect(onVerse).toHaveBeenCalledTimes(1);
        expect(onVerse).toHaveBeenCalledWith(3);
        expect(`${pane.book}.${pane.chapter}`).toBe('Exod.2');
    });

    it('a pane closed while the chapter is read asks for nothing', async () => {
        holdExodus2();
        const { pane, onVerse, pickerMove, input } = await openPicker('Gen', 1);
        await enter(input, 'Exod 2:3');
        await waitFor(() => expect(releaseExod2).not.toBeNull());
        pane.dispose();
        releaseExod2!();
        expect(await pickerMove()).toBe(false);
        await settle();
        expect(onVerse).not.toHaveBeenCalled();
    });

    it('a pane that moved on while the chapter was read asks for nothing', async () => {
        holdExodus2();
        const { pane, onVerse, pickerMove, input } = await openPicker('Gen', 1);
        await enter(input, 'Exod 2:3');
        await waitFor(() => expect(releaseExod2).not.toBeNull());
        await pane.navigateTo('Gen', 3);
        expect(pane.loading).toBe(false);
        releaseExod2!();
        expect(await pickerMove()).toBe(false);
        await settle();
        expect(`${pane.book}.${pane.chapter}`).toBe('Gen.3');
        expect(onVerse).not.toHaveBeenCalled();
    });

    it('a newer picker move to the same chapter is the only one that asks for its verse', async () => {
        // Only the first read of Exodus 2 is held; the second lands at once.
        let first = true;
        db.getChapter.mockImplementation((_t: string, b: string, c: number) => {
            if (b === 'Exod' && c === 2 && first) {
                first = false;
                return new Promise<VerseRecord[]>((r) => { releaseExod2 = () => r([verse(b, c)]); });
            }
            return Promise.resolve(CANON[b]?.includes(c) ? [verse(b, c)] : []);
        });
        const { pane, onVerse, pickerMove, input } = await openPicker('Gen', 1);
        await enter(input, 'Exod 2:3');
        await waitFor(() => expect(releaseExod2).not.toBeNull());

        pane.bookSelectorOpen = true;
        await enter(await screen.findByRole('textbox', { name: 'Book or reference' }), 'Exod 2:1');
        await waitFor(() => expect(onVerse).toHaveBeenCalledWith(1));

        releaseExod2!();
        expect(await pickerMove()).toBe(false);
        await settle();
        expect(onVerse).toHaveBeenCalledTimes(1);
        expect(onVerse).toHaveBeenCalledWith(1);
    });

    it('a chapter that does not exist falls back and asks for nothing', async () => {
        const { pane, onVerse, pickerMove, input } = await openPicker('Gen', 1);
        await enter(input, 'Exod 9:1');
        await pickerMove();
        await settle();
        expect(`${pane.book}.${pane.chapter}`).toBe('Exod.1');
        expect(onVerse).not.toHaveBeenCalled();
    });

    it('a verse in the chapter on screen is asked for without reading it again', async () => {
        const { onVerse, input } = await openPicker('Exod', 2);
        await enter(input, 'Exod 2:3');
        await waitFor(() => expect(onVerse).toHaveBeenCalledWith(3));
        expect(db.getChapter).not.toHaveBeenCalled();
    });
});

describe('focus when the picker closes (issue #557)', () => {
    /** Open the picker from a button that has focus, as a reader does, and wait for its field to take it. */
    async function openFromTrigger() {
        const trigger = document.createElement('button');
        document.body.append(trigger);
        trigger.focus();
        const opened = await openPicker('Gen', 1);
        await waitFor(() => expect(document.activeElement).toBe(opened.input));
        return { ...opened, trigger };
    }
    afterEach(() => document.body.replaceChildren());

    it('goes back to the control that opened it after a move, from the field and from a chapter button', async () => {
        const { pane, input, pickerMove, trigger } = await openFromTrigger();
        await enter(input, 'Exod 2');
        await pickerMove();
        expect(pane.book).toBe('Exod');
        expect(document.activeElement).toBe(trigger);

        pane.bookSelectorOpen = true;
        const chapter = await screen.findByRole('button', { name: '1' });
        await waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        chapter.focus();
        await fireEvent.click(chapter);
        await settle();
        expect([pane.book, pane.chapter]).toEqual(['Exod', 1]);
        expect(document.activeElement).toBe(trigger);
    });

    it('goes back on Escape', async () => {
        const { input, trigger } = await openFromTrigger();
        await fireEvent.keyDown(input, { key: 'Escape' });
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    it('is left alone when it has already gone somewhere else', async () => {
        const { pane, trigger } = await openFromTrigger();
        const elsewhere = document.createElement('input');
        document.body.append(elsewhere);
        elsewhere.focus();
        pane.bookSelectorOpen = false;
        await settle();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(elsewhere);
        expect(trigger.isConnected).toBe(true);
    });
});
