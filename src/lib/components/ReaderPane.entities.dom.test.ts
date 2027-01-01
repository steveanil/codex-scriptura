// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import type { DatasetManifestEntry } from '@codex-scriptura/core';
import { db, installTranslationDataset, installWholeTable } from '@codex-scriptura/db';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';

// A read that is let go by the test, with what it found when it was made
const reads = vi.hoisted(() => ({ held: null as null | (() => void)[] }));
vi.mock('@codex-scriptura/db', async (importOriginal) => {
    const real = await importOriginal<typeof import('@codex-scriptura/db')>();
    return {
        ...real,
        getEntitiesForChapter: async (osisIds: string[]) => {
            const found = await real.getEntitiesForChapter(osisIds);
            if (reads.held) await new Promise<void>((go) => reads.held!.push(go));
            return found;
        },
    };
});
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {}, onNavigate: () => {} }));

import ReaderPane from './ReaderPane.svelte';

// What the rail and its "Who's here" tab say of a chapter's people, places and
// events. The pane, the status store and the database are real.

globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

const NONE = /No people, places or events recorded for this chapter/;
const IDS = ['persons', 'places', 'events'] as const;

const entry = (id: string, count: number) => ({ id, version: '1', contentHash: 'a'.repeat(64), recordCount: count, files: ['x.json'] }) as DatasetManifestEntry;
const table = (id: (typeof IDS)[number]) => db[id] as Parameters<typeof installWholeTable<{ id: string }>>[1];
// One of each in Genesis 1, and nothing in Genesis 2
const land = (id: (typeof IDS)[number]) => installWholeTable(entry(id, 1), table(id), [{ id: `${id}_1`, name: `Of the ${id}`, verseRefs: ['Gen.1.1'] } as { id: string }]);
const landAll = async () => {
    for (const id of IDS) await land(id);
    await waitFor(() => expect(IDS.every((id) => datasetStatus.isInstalled(id))).toBe(true));
};
const failReads = () => vi.spyOn(db.events, 'where').mockImplementation(() => { throw new Error('the read was aborted'); });

let panes: PaneState[] = [];
/** A pane on a chapter of Genesis with its rail open and empty, and what is on it. */
async function open(chapter: number) {
    const pane = new PaneState();
    panes.push(pane);
    await pane.start({ translation: 'KJV', book: 'Gen', chapter });
    const { container } = render(ReaderPane, { pane, highlightColors: [], showVerseNumbers: true, onSaveAnnotation: async () => {}, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: () => {} });
    pane.rail.toggle();
    await waitFor(() => expect(container.querySelector('.study-rail')).not.toBeNull());
    const rail = container.querySelector<HTMLElement>('.study-rail')!;
    return {
        pane,
        rail,
        text: () => rail.textContent!.replace(/\s+/g, ' '),
        button: () => within(rail).getByRole('button', { name: /Who's here/ }) as HTMLButtonElement,
    };
}

beforeAll(async () => {
    datasetStatus.watch();
    await installTranslationDataset(
        { ...entry('translation:kjv', 2), resourceId: 'kjv' } as DatasetManifestEntry,
        { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 2 },
        [1, 2].map((chapter) => ({ id: `KJV.Gen.${chapter}.1`, translationId: 'KJV', book: 'Gen', chapter, verse: 1, osisId: `Gen.${chapter}.1`, text: `Chapter ${chapter}` })),
    );
});
beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const id of IDS) {
        await table(id).clear();
        await db.datasets.delete(id);
    }
    await waitFor(() => expect(IDS.some((id) => datasetStatus.isInstalled(id))).toBe(false));
    datasetStatus.plan(IDS.map((id) => ({ id, label: id, bytes: 1 })));
    datasetStatus.setPhase('enhancing');
});
afterEach(() => {
    cleanup();
    for (const go of reads.held ?? []) go();
    reads.held = null;
    for (const pane of panes) pane.dispose();
    panes = [];
    vi.restoreAllMocks();
});

describe('what the rail says of a chapter\'s people, places and events', () => {
    it('while they are installed: that, with the button usable, and the tab behind it loading', async () => {
        const { pane, rail, text, button } = await open(1);
        await waitFor(() => expect(pane.enrichment).not.toBeNull());
        expect(text()).toMatch(/People, places and events are still being installed/);
        expect(text()).not.toMatch(NONE);
        expect(button().disabled).toBe(false);

        // One of the three is not all of them
        await land('persons');
        await waitFor(() => expect(pane.enrichment!.persons).toHaveLength(1));
        expect(text()).toMatch(/People, places and events are still being installed/);

        await fireEvent.click(button());
        expect(within(rail).getByRole('status').textContent).toMatch(/Loading people, places and events/);
        await landAll();
        await waitFor(() => expect(text()).toMatch(/People\s*1.*Places\s*1.*Events\s*1/));
        expect(within(rail).queryByRole('status')).toBeNull();
        expect(pane.rail.active?.badge).toBe(3);
    });

    it('while the last of the three is still being read: no count, which would be that of the first two', async () => {
        const { pane, text, button } = await open(1);
        await land('persons');
        await land('places');
        await waitFor(() => expect(pane.enrichment!.places).toHaveLength(1));
        await fireEvent.click(button());
        reads.held = [];
        await land('events');
        await waitFor(() => expect(reads.held).toHaveLength(1));
        await waitFor(() => expect(text()).not.toMatch(/still being installed/));
        expect(pane.enrichment!.events).toHaveLength(0);
        expect(pane.rail.active?.badge).toBeUndefined();
        expect(text()).toMatch(/Loading people, places and events/);
        const [go] = reads.held!;
        reads.held = null;
        go();
        await waitFor(() => expect(pane.rail.active?.badge).toBe(3));
    });

    it('while the same chapter is read again: what was right stays, and nothing moves', async () => {
        await installTranslationDataset(
            { ...entry('translation:web', 1), resourceId: 'web' } as DatasetManifestEntry,
            { id: 'WEB', name: 'WEB', abbreviation: 'WEB', language: 'en', license: 'PD', description: '', verseCount: 1 },
            [{ id: 'WEB.Gen.1.1', translationId: 'WEB', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'Chapter 1' }],
        );
        await landAll();
        const { pane, rail, button } = await open(1);
        await waitFor(() => expect(button().disabled).toBe(false));
        await fireEvent.click(button());
        await waitFor(() => expect(pane.rail.active?.badge).toBe(3));
        const panel = () => [...rail.querySelector('.panel')!.children].map((c) => c.className.split(' ')[0]);
        const before = panel();
        const again: Record<string, () => Promise<unknown>> = {
            'another translation': () => pane.switchTranslation('WEB'),
            'a reference to the chapter it is in': () => pane.goTo({ book: 'Gen', chapter: 1, verse: 1 }),
            'an update that replaced the text': async () => { void pane.refreshText(); },
        };
        for (const [name, act] of Object.entries(again)) {
            reads.held = [];
            await act();
            await waitFor(() => expect(reads.held, name).toHaveLength(1));
            await new Promise((r) => setTimeout(r, 20));
            expect([pane.rail.active?.badge, panel()], name).toEqual([3, before]);
            const [go] = reads.held!;
            reads.held = null;
            go();
            await new Promise((r) => setTimeout(r, 20));
            expect([pane.rail.active?.badge, panel()], name).toEqual([3, before]);
        }
    });

    it('while an update replaces one of the three: the count and the lists stay until the new copy has been read', async () => {
        await landAll();
        const { pane, rail, button } = await open(1);
        await waitFor(() => expect(button().disabled).toBe(false));
        await fireEvent.click(button());
        await waitFor(() => expect(pane.rail.active?.badge).toBe(3));
        const panel = () => [...rail.querySelector('.panel')!.children].map((c) => c.className.split(' ')[0]);
        const before = panel();

        reads.held = [];
        const people = [1, 2].map((n) => ({ id: `persons_${n}`, name: `Person ${n}`, verseRefs: ['Gen.1.1'] }) as { id: string });
        await installWholeTable({ ...entry('persons', 2), version: '2' }, table('persons'), people);
        await waitFor(() => expect(reads.held).toHaveLength(1));
        await new Promise((r) => setTimeout(r, 20));
        expect([pane.rail.active?.badge, panel()]).toEqual([3, before]);

        const [go] = reads.held!;
        reads.held = null;
        go();
        await waitFor(() => expect(pane.rail.active?.badge).toBe(4));
        expect(panel()).toEqual(before);
    });

    it('after both tries to read them failed: that, and the tab reads them again on request', async () => {
        await landAll();
        const reads = failReads();
        const { pane, rail, text, button } = await open(1);
        await waitFor(() => expect(text()).toMatch(/The people, places and events of this chapter could not be read/));
        expect(reads).toHaveBeenCalledTimes(2);
        expect(text()).not.toMatch(NONE);
        expect(button().disabled).toBe(false);

        await fireEvent.click(button());
        expect(within(rail).getByRole('alert').textContent).toMatch(/could not be read/);
        // Still failing: the message and its button come back, and the focus has not left the panel
        within(rail).getByRole('button', { name: 'Retry' }).focus();
        await fireEvent.click(document.activeElement!);
        await waitFor(() => expect(reads).toHaveBeenCalledTimes(4));
        await waitFor(() => expect(within(rail).getByRole('alert')).toBeTruthy());
        expect(rail.querySelector('.panel')!.contains(document.activeElement)).toBe(true);

        reads.mockRestore();
        await fireEvent.click(within(rail).getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(text()).toMatch(/People\s*1.*Places\s*1.*Events\s*1/));
        expect(within(rail).queryByRole('alert')).toBeNull();
        expect(pane.rail.active?.badge).toBe(3);
    });

    it('a chapter that has none: that none are recorded, on the button and in a tab that was open already', async () => {
        await landAll();
        const { pane, rail, text, button } = await open(2);
        await waitFor(() => expect(text()).toMatch(NONE));
        expect(button().disabled).toBe(true);

        await pane.navigateToChapter(1);
        await waitFor(() => expect(text()).toMatch(/3 people, places and events in this chapter/));
        expect(button().disabled).toBe(false);
        await fireEvent.click(button());
        await pane.navigateToChapter(2);
        await waitFor(() => expect(within(rail).getByRole('status').textContent).toMatch(NONE));
        expect(pane.rail.active).toMatchObject({ qualifier: 'Genesis 2', badge: 0 });
    });

    it('in a split each side says its own', async () => {
        await landAll();
        const reads = failReads();
        const left = await open(1);
        await waitFor(() => expect(left.text()).toMatch(/could not be read/));
        reads.mockRestore();
        const middle = await open(1);
        const right = await open(2);
        await waitFor(() => expect(middle.text()).toMatch(/3 people, places and events in this chapter/));
        await waitFor(() => expect(right.text()).toMatch(NONE));
        expect(left.text()).toMatch(/could not be read/);
        expect([left, middle, right].map((side) => side.button().disabled)).toEqual([false, false, true]);
    });
});
