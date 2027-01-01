// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { Annotation, VerseRecord } from '@codex-scriptura/core';

vi.mock('@codex-scriptura/db', async (original) => ({
    ...(await original<typeof import('@codex-scriptura/db')>()),
    getThemes: async () => [{ slug: 'covenant', label: 'Covenant', count: 4 }],
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

import SelectionToolbar from './SelectionToolbar.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';

// The toolbar from the keyboard (issue #515) and two of them in one page (#473).

afterEach(cleanup);

function setup() {
    const pane = new PaneState({ book: 'Gen', chapter: 1, translation: 'KJV' });
    // The pane's own list follows the database, which these tests do not have
    const notes = [{ id: 'n1', type: 'note', book: 'Gen', verseStart: 'Gen.1.3', verseEnd: 'Gen.1.3', data: 'A note' } as unknown as Annotation];
    Object.defineProperty(pane, 'allBookAnnotations', { get: () => notes });
    pane.verses = [1, 2, 3].map((verse) => ({ osisId: `Gen.1.${verse}`, book: 'Gen', chapter: 1, verse, text: `Verse ${verse}.` }) as VerseRecord);
    pane.selectedVerses = [2];
    const { container } = render(SelectionToolbar, {
        pane, highlightColors: [{ name: 'Yellow', id: 'y', value: '#ff0' }], paneAnnotations: [],
        onSaveAnnotation: async () => {}, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: () => {}, onSendToScratchPad: () => {},
    });
    const buttons = () => [...container.querySelectorAll<HTMLElement>('.selection-toolbar button')];
    const name = (b: Element | null) => b?.getAttribute('aria-label') ?? b?.textContent?.trim();
    return {
        pane, container, buttons, name,
        button: (n: string) => buttons().find((b) => name(b) === n)!,
        stops: () => buttons().filter((b) => b.tabIndex === 0).map(name),
    };
}
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

describe('the toolbar is one Tab stop', () => {
    it('the first button, then the one the arrows have reached, round and round', async () => {
        const { button, name, stops } = setup();
        await tick();
        expect(stops()).toEqual(['Highlight Yellow']);
        button('Highlight Yellow').focus();
        await press('ArrowRight');
        await press('ArrowRight');
        expect(name(document.activeElement)).toBe('Note');
        expect(stops()).toEqual(['Note']);
        await press('End');
        expect(stops()).toEqual(['Clear']);
        await press('ArrowRight');
        expect(stops()).toEqual(['Highlight Yellow']);
        await press('ArrowLeft');
        expect(stops()).toEqual(['Clear']);
        await press('Home');
        expect(stops()).toEqual(['Highlight Yellow']);
    });

    it('still one when Edit note comes and goes with the selection, and the button in use stays the one', async () => {
        const { pane, button, stops } = setup();
        await tick();
        button('Copy').focus();
        pane.selectedVerses = [2, 3];
        await waitFor(() => expect(button('Edit note')).toBeTruthy());
        expect(stops()).toEqual(['Copy']);
        button('Edit note').focus();
        pane.selectedVerses = [2];
        await waitFor(() => expect(button('Edit note')).toBeUndefined());
        expect(stops()).toEqual(['Highlight Yellow']);
    });
});

describe('the theme field', () => {
    it('has the focus as soon as it opens, though its button had it', async () => {
        const { button, container } = setup();
        button('Theme').focus();
        await fireEvent.click(button('Theme'));
        await waitFor(() => expect(document.activeElement).toBe(container.querySelector('.theme-input')));
    });

    it.each(['the field', 'its button'])('is what Escape closes first, from %s, and nobody else gets that key', async (from) => {
        const { pane, button, container } = setup();
        await fireEvent.click(button('Theme'));
        const field = await waitFor(() => container.querySelector<HTMLElement>('.theme-input')!);
        (from === 'the field' ? field : button('Theme')).focus();
        expect(await press('Escape')).toBe(false);
        expect(container.querySelector('.theme-popover')).toBeNull();
        expect(document.activeElement).toBe(button('Theme'));
        expect(pane.selectedVerses).toEqual([2]);
        // The next one is left for the pane, which clears the selection
        expect(await press('Escape')).toBe(true);
    });

    it('closes with its selection and does not come back with the next', async () => {
        const { pane, button, container } = setup();
        await fireEvent.click(button('Theme'));
        await waitFor(() => expect(container.querySelector('.theme-popover')).not.toBeNull());
        await fireEvent.click(button('Clear'));
        await waitFor(() => expect(container.querySelector('.selection-toolbar')).toBeNull());
        pane.selectedVerses = [3];
        await waitFor(() => expect(container.querySelector('.selection-toolbar')).not.toBeNull());
        expect(container.querySelector('.theme-popover')).toBeNull();
    });
});

it('two panes with a selection and both theme fields open share no id, and each field finds its own list', async () => {
    const panes = [setup(), setup()];
    for (const p of panes) await fireEvent.click(p.button('Theme'));
    await waitFor(() => expect(document.querySelectorAll('.theme-popover datalist option')).toHaveLength(2));
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const p of panes) {
        const field = p.container.querySelector<HTMLInputElement>('.theme-input')!;
        expect(p.container.querySelector('datalist')!.id).toBe(field.getAttribute('list'));
    }
});
