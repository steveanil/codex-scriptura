// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { DatasetManifestEntry } from '@codex-scriptura/core';
import { db, installTranslationDataset } from '@codex-scriptura/db';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {}, onNavigate: () => {} }));

import ReaderPane from './ReaderPane.svelte';

// The translation on screen is updated behind the reader (issue #562). The
// pane, the status store and the database are real.

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const translation = (id: string) => ({ id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '', verseCount: 0 });
const install = (id: string, version: string, texts: string[]) => installTranslationDataset(
    { id: `translation:${id.toLowerCase()}`, version, contentHash: version[0].repeat(64), recordCount: texts.length, files: ['x.json'], resourceId: id.toLowerCase() } satisfies DatasetManifestEntry,
    translation(id),
    texts.map((text, i) => ({ id: `${id}.Gen.1.${i + 1}`, translationId: id, book: 'Gen', chapter: 1, verse: i + 1, osisId: `Gen.1.${i + 1}`, text })),
);

const verse = (n: number) => document.querySelector<HTMLElement>(`.verse[data-verse="${n}"]`)!;
const shown = () => [...document.querySelectorAll('.verse')].map((v) => v.textContent!.replace(/\s+/g, ' ').trim());

let pane: PaneState;
beforeAll(() => datasetStatus.watch());
beforeEach(async () => {
    await install('ASV', 'a1', ['In the beginning', 'And the earth was waste', 'And God said']);
    await waitFor(() => expect(datasetStatus.copyOf('translation:asv')).toMatch(/^a1:/));
    pane = new PaneState();
    await pane.start({ translation: 'ASV', book: 'Gen', chapter: 1 });
    render(ReaderPane, { pane, highlightColors: [], showVerseNumbers: true, onSaveAnnotation: async () => {}, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: () => {} });
});
afterEach(() => { cleanup(); pane.dispose(); });

describe('a pane whose translation is updated while it is read', () => {
    it('shows the new text in place: the selection stays, no loading state, and a verse that did not change is not redrawn', async () => {
        await fireEvent.click(verse(2));
        const untouched = verse(1).lastChild;
        const heading = document.querySelector('.chapter-heading');

        await install('ASV', 'b2', ['In the beginning', 'And the earth was without form', 'And God said']);
        await waitFor(() => expect(shown()).toEqual(['1 In the beginning', '2 And the earth was without form', '3 And God said']));

        expect(verse(2).classList.contains('selected')).toBe(true);
        expect(pane.selectedVerses).toEqual([2]);
        expect(verse(1).lastChild).toBe(untouched);
        expect(document.querySelector('.chapter-heading')).toBe(heading);
    });

    it('shows the text of a copy that was repaired, and is left alone when only its receipt changes', async () => {
        const receipt = async () => (await db.datasets.get('translation:asv'))!;
        const repair = async (texts: string[]) => {
            const before = (await receipt()).installedAt;
            while (Date.now() === before) await new Promise((r) => setTimeout(r, 1));
            await install('ASV', 'a1', texts);
        };
        await repair(['In the beginning', 'And the earth was waste', 'And God said', 'And God saw']);
        await waitFor(() => expect(shown()).toHaveLength(4));

        const [verses, copy] = [pane.verses, datasetStatus.copyOf('translation:asv')];
        await db.datasets.update('translation:asv', { counted: true });
        await new Promise((r) => setTimeout(r, 20));
        expect((await receipt()).counted).toBe(true);
        expect([datasetStatus.copyOf('translation:asv'), pane.verses]).toEqual([copy, verses]);
    });

    it('is left alone by an update of another translation', async () => {
        const verses = pane.verses;
        await install('WEB', 'c3', ['In the beginning, God']);
        await waitFor(() => expect(datasetStatus.copyOf('translation:web')).toMatch(/^c3:/));
        await new Promise((r) => setTimeout(r, 20));
        expect(pane.verses).toBe(verses);
    });
});
