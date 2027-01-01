// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import type { Annotation, VerseRecord } from '@codex-scriptura/core';

const db = vi.hoisted(() => ({
    getThemes: vi.fn(async () => [{ slug: 'covenant', label: 'Covenant', count: 4 }]),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@codex-scriptura/db')>()),
    ...db,
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import SelectionToolbar from './SelectionToolbar.svelte';
import { goto } from '$app/navigation';
import { PaneState } from '$lib/stores/splitPanes.svelte';
import { toast } from '$lib/stores/toast.svelte';
import { ui } from '$lib/stores/ui.svelte';

afterEach(cleanup);

const COLORS = [
    { name: 'Yellow', id: 'yellow', value: 'rgba(250, 204, 21, 0.35)' },
    { name: 'Green', id: 'green', value: 'rgba(34, 197, 94, 0.3)' },
];

function setup(selected: number[], { notes, ...extra }: { onSendToScratchPad?: () => void; notes?: Annotation[]; paneAnnotations?: Annotation[] } = {}) {
    const pane = new PaneState({ book: 'Gen', chapter: 1, translation: 'KJV' });
    // The pane's own list follows the database, which these tests do not have
    if (notes) Object.defineProperty(pane, 'allBookAnnotations', { get: () => notes });
    pane.verses = [1, 2, 3, 4].map((verse) => ({ osisId: `Gen.1.${verse}`, book: 'Gen', chapter: 1, verse, text: `Verse ${verse}.` }) as VerseRecord);
    pane.selectedVerses = selected;
    const saved: Annotation[] = [];
    const onSaveAnnotation = vi.fn(async (a: Annotation) => { saved.push(a); });
    const onDeleteAnnotations = vi.fn(async () => {});
    const onOpenAnnotationSidebar = vi.fn();
    render(SelectionToolbar, {
        pane,
        highlightColors: COLORS,
        paneAnnotations: [],
        onSaveAnnotation,
        onDeleteAnnotations,
        onOpenAnnotationSidebar,
        ...extra,
    });
    return { pane, saved, onSaveAnnotation, onDeleteAnnotations, onOpenAnnotationSidebar };
}

const toolbar = () => document.querySelector('.selection-toolbar');

describe('SelectionToolbar', () => {
    it('renders nothing without a selection, and the count with one', async () => {
        const { pane } = setup([]);
        expect(toolbar()).toBeNull();
        pane.selectedVerses = [1, 2, 4];
        await waitFor(() => expect(toolbar()).not.toBeNull());
        expect(screen.getByText(`${(3).toLocaleString()} verses selected`)).toBeTruthy();
        pane.selectedVerses = [2];
        await waitFor(() => expect(screen.getByText(`${(1).toLocaleString()} verse selected`)).toBeTruthy());
        expect(document.querySelector('.scratch-send')).toBeNull();
        expect(document.querySelector('.selection-toolbar .action-btn:last-child')?.textContent?.trim()).toBe('Clear');
    });

    it('saves one highlight per contiguous run through the callback and clears the selection', async () => {
        const { pane, saved } = setup([1, 2, 4]);
        await fireEvent.click(screen.getByRole('button', { name: 'Highlight Green' }));
        await waitFor(() => expect(pane.selectedVerses).toEqual([]));
        expect(saved.map((a) => [a.type, a.verseStart, a.verseEnd, a.color, a.translation])).toEqual([
            ['highlight', 'Gen.1.1', 'Gen.1.2', COLORS[1].value, 'KJV'],
            ['highlight', 'Gen.1.4', 'Gen.1.4', COLORS[1].value, 'KJV'],
        ]);
        await waitFor(() => expect(toolbar()).toBeNull());
    });

    it('Clear empties the selection without saving anything', async () => {
        const { pane, onSaveAnnotation } = setup([2]);
        await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
        expect(pane.selectedVerses).toEqual([]);
        expect(onSaveAnnotation).not.toHaveBeenCalled();
        await waitFor(() => expect(toolbar()).toBeNull());
    });

    it('opens the theme popover with known themes and tags the selection', async () => {
        const { pane, saved } = setup([3]);
        expect(document.querySelector('.theme-popover')).toBeNull();
        await fireEvent.click(screen.getByRole('button', { name: /Theme/ }));
        const input = await waitFor(() => screen.getByPlaceholderText('Theme, e.g. covenant') as HTMLInputElement);
        await waitFor(() => expect(document.querySelector('.theme-popover datalist option')?.getAttribute('value')).toBe('Covenant'));
        expect((screen.getByRole('button', { name: 'Tag' }) as HTMLButtonElement).disabled).toBe(true);

        await fireEvent.input(input, { target: { value: 'Covenant' } });
        await fireEvent.click(screen.getByRole('button', { name: 'Tag' }));
        await waitFor(() => expect(saved).toHaveLength(1));
        expect(saved[0]).toMatchObject({ type: 'theme', book: 'Gen', verseStart: 'Gen.1.3', verseEnd: 'Gen.1.3', data: 'Covenant', tags: ['covenant'] });
        expect(pane.selectedVerses).toEqual([]);
        await waitFor(() => expect(document.querySelector('.theme-popover')).toBeNull());
    });

    it('is a toolbar named for what it acts on, following the count', async () => {
        const { pane } = setup([2]);
        expect(screen.getByRole('toolbar', { name: `Actions for ${(1).toLocaleString()} selected verse` })).toBe(toolbar());
        pane.selectedVerses = [1, 2, 4];
        await waitFor(() => expect(screen.getByRole('toolbar', { name: `Actions for ${(3).toLocaleString()} selected verses` })).toBe(toolbar()));
    });

    // Where the column is narrow the words are hidden visually (issue #544); jsdom has no layout, so this checks what that relies on
    it('every action keeps its word as its name and has a tooltip, so it can show its icon alone', () => {
        setup([2], { onSendToScratchPad: vi.fn() });
        for (const name of ['Note', 'Theme', 'Copy', 'Scratch', 'Graph', 'Clear']) {
            const btn = screen.getByRole('button', { name });
            expect(btn.querySelector('.action-label')?.textContent).toBe(name);
            expect(btn.getAttribute('title')?.trim()).toBeTruthy();
        }
        expect(toolbar()?.classList.contains('with-edit')).toBe(false);
    });

    it('a note on the selection adds Edit note and marks the toolbar, which then narrows sooner', async () => {
        setup([2], { notes: [{ id: 'n1', type: 'note', book: 'Gen', verseStart: 'Gen.1.2', verseEnd: 'Gen.1.2', data: 'A note', createdAt: 0, updatedAt: 0 } as unknown as Annotation] });
        const edit = await waitFor(() => screen.getByRole('button', { name: 'Edit note' }));
        expect(edit.querySelector('.action-label')?.textContent).toBe('Edit note');
        expect(toolbar()?.classList.contains('with-edit')).toBe(true);
    });
});

// The actions that were on the toolbar with nothing behind them checked (issue #481)
describe('what the toolbar does with the selection', () => {
    const ann = (id: string, type: Annotation['type'], from: number, to = from): Annotation => ({
        id, type, book: 'Gen', verseStart: `Gen.1.${from}`, verseEnd: `Gen.1.${to}`, data: '', tags: [], translation: 'KJV', created: 0, modified: 0, synced: false,
    });

    it('the eraser deletes the highlights the pane shows on the selected verses, and nothing else', async () => {
        const shown = [ann('on-1-2', 'highlight', 1, 2), ann('on-4', 'highlight', 4), ann('note-2', 'note', 2), ann('theme-2', 'theme', 2)];
        // WEB's highlight on the same verse is in the book's list and not on show in this pane
        const { pane, onDeleteAnnotations } = setup([2, 3], { paneAnnotations: shown, notes: [...shown, { ...ann('web-2', 'highlight', 2), translation: 'WEB' }] });
        await fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
        await waitFor(() => expect(pane.selectedVerses).toEqual([]));
        expect(onDeleteAnnotations.mock.calls).toEqual([[['on-1-2']]]);
    });

    it('the eraser on verses with no highlight deletes nothing and clears the selection', async () => {
        const { pane, onDeleteAnnotations } = setup([3], { paneAnnotations: [ann('on-4', 'highlight', 4)] });
        await fireEvent.click(screen.getByRole('button', { name: 'Remove highlight' }));
        await waitFor(() => expect(pane.selectedVerses).toEqual([]));
        expect(onDeleteAnnotations).not.toHaveBeenCalled();
    });

    it('Copy puts the text with its reference on the clipboard, says how much, and keeps the selection', async () => {
        const writeText = vi.fn(async () => {});
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const said = vi.spyOn(toast, 'show');
        const { pane } = setup([1, 2, 4]);
        await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(said).toHaveBeenCalledWith('Copied 3 verses'));
        expect(writeText.mock.calls).toEqual([['Verse 1. Verse 2.\nGenesis 1:1-2 (KJV)\n\nVerse 4.\nGenesis 1:4 (KJV)']]);
        expect(pane.selectedVerses).toEqual([1, 2, 4]);

        writeText.mockRejectedValueOnce(new Error('denied'));
        await fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(said).toHaveBeenLastCalledWith('Copy failed - clipboard not available'));
        said.mockRestore();
        vi.unstubAllGlobals();
    });

    it('Graph opens the first selected verse in the Scripture Graph', async () => {
        setup([2, 3]);
        await fireEvent.click(screen.getByRole('button', { name: 'Graph' }));
        expect(vi.mocked(goto).mock.calls).toEqual([['/graph?verse=Gen.1.2']]);
    });

    it('Edit note opens the sidebar with the one note in edit mode', async () => {
        const before = ui.noteEditRequest.request;
        const { pane, onOpenAnnotationSidebar } = setup([2], { notes: [ann('n1', 'note', 1, 2), ann('elsewhere', 'note', 4)] });
        await fireEvent.click(screen.getByRole('button', { name: 'Edit note' }));
        expect(onOpenAnnotationSidebar).toHaveBeenCalledTimes(1);
        expect(ui.noteEditRequest).toEqual({ id: 'n1', request: before + 1 });
        expect(pane.selectedVerses).toEqual([]);
    });

    it('with several notes it says Edit notes and opens the sidebar for the reader to pick', async () => {
        const before = ui.noteEditRequest.request;
        const { onOpenAnnotationSidebar } = setup([2], { notes: [ann('n1', 'note', 1, 2), ann('n2', 'note', 2)] });
        await fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
        expect(onOpenAnnotationSidebar).toHaveBeenCalledTimes(1);
        expect(ui.noteEditRequest.request).toBe(before);
    });
});
