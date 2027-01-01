// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';

// The ring (issue #482): a matrix read that rejects ends the loading state and
// offers a retry that reads again, and a selected book's strongest links stand
// out from the rest.

const graph = vi.hoisted(() => ({ getBookCrossReferenceMatrix: vi.fn() }));
vi.mock('$lib/engines/graph', () => graph);

vi.mock('$lib/stores/datasetStatus.svelte', () => import('../../../tests/stubs/datasetStatus.svelte'));
vi.mock('$lib/seed', () => ({ retryDataset: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$lib/components/NeighborhoodGraph.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));

// bind:clientWidth needs one; jsdom has none.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

import { resetDatasetStates, setDatasetState } from '../../../tests/stubs/datasetStatus.svelte';
import GraphPage from './+page.svelte';

const MATRIX = new Map([
    ['Gen', new Map([['Exod', 5], ['Matt', 3]])],
    ['Matt', new Map([['Mark', 2]])],
]);

/** A read the test settles by hand. */
function heldRead() {
    let resolve!: (m: typeof MATRIX) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<typeof MATRIX>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

const count = (container: HTMLElement) => container.querySelector('.count')!.textContent!.replace(/\s+/g, ' ').trim();
const edgeCount = (container: HTMLElement) => container.querySelectorAll('path.edge').length;

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    vi.clearAllMocks();
    graph.getBookCrossReferenceMatrix.mockReset();
    resetDatasetStates();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    cleanup();
    errorSpy.mockRestore();
});

describe('graph page matrix read', () => {
    it('a rejected read ends loading and shows an error whose retry reads again', async () => {
        const first = heldRead();
        const second = heldRead();
        graph.getBookCrossReferenceMatrix.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const { container, getByRole, queryByRole } = render(GraphPage);
        expect(count(container)).toContain('loading');

        first.reject(new Error('IndexedDB read failed'));
        await waitFor(() => expect(getByRole('alert').textContent).toContain('The book connection matrix could not be loaded'));
        expect(getByRole('alert').textContent).toContain('IndexedDB read failed');
        expect(count(container)).not.toContain('loading');
        expect(errorSpy).toHaveBeenCalledTimes(1);

        await fireEvent.click(getByRole('button', { name: 'Retry' }));
        expect(graph.getBookCrossReferenceMatrix).toHaveBeenCalledTimes(2);
        await waitFor(() => expect(getByRole('alert').textContent).toContain('Retrying'));

        second.resolve(MATRIX);
        await waitFor(() => expect(queryByRole('alert')).toBeNull());
        await fireEvent.click(getByRole('button', { name: 'Show all links' }));
        expect(edgeCount(container)).toBe(3);
        expect(count(container)).toContain('3 links');
    });

    it('a resolved read draws links and shows no error', async () => {
        graph.getBookCrossReferenceMatrix.mockResolvedValue(MATRIX);
        const { container, getByRole, queryByRole } = render(GraphPage);
        await waitFor(() => expect(count(container)).toContain('3 links'));
        await fireEvent.click(getByRole('button', { name: 'Show all links' }));
        expect(edgeCount(container)).toBe(3);
        expect(queryByRole('alert')).toBeNull();
    });

    it('an absent dataset shows no error, no loading and no links', async () => {
        setDatasetState('book-matrix', 'absent');
        const { container, getByRole, queryByRole } = render(GraphPage);
        await fireEvent.click(getByRole('button', { name: 'Show all links' }));
        expect(graph.getBookCrossReferenceMatrix).not.toHaveBeenCalled();
        expect(queryByRole('alert')).toBeNull();
        expect(count(container)).toContain('book connections not included');
        expect(edgeCount(container)).toBe(0);
    });

    it('a read error is dropped once the dataset leaves installed, and a later read draws links', async () => {
        const first = heldRead();
        graph.getBookCrossReferenceMatrix.mockReturnValueOnce(first.promise).mockResolvedValueOnce(MATRIX);
        const { container, getByRole, queryByRole } = render(GraphPage);
        first.reject(new Error('IndexedDB read failed'));
        await waitFor(() => expect(getByRole('alert')).toBeTruthy());

        // The dataset starts reinstalling behind the live page
        setDatasetState('book-matrix', 'loading');
        await waitFor(() => expect(count(container)).toContain('loading book connections'));
        expect(queryByRole('alert')).toBeNull();

        setDatasetState('book-matrix', 'installed');
        await waitFor(() => expect(count(container)).toContain('3 links'));
        expect(graph.getBookCrossReferenceMatrix).toHaveBeenCalledTimes(2);
        await fireEvent.click(getByRole('button', { name: 'Show all links' }));
        expect(edgeCount(container)).toBe(3);
        expect(queryByRole('alert')).toBeNull();
    });

    it('a rejection after the page is gone changes nothing', async () => {
        const read = heldRead();
        graph.getBookCrossReferenceMatrix.mockReturnValueOnce(read.promise);
        const { unmount } = render(GraphPage);
        unmount();
        read.reject(new Error('late failure'));
        await new Promise((r) => setTimeout(r, 0));
        expect(errorSpy).not.toHaveBeenCalled();
    });
});

describe('graph page selection', () => {
    // Genesis has nine links, the seventh and eighth tied; Jude has none with it
    const LINKED = new Map([
        ['Gen', new Map([['Exod', 40], ['Ps', 100], ['Isa', 90], ['Matt', 80], ['Job', 70], ['Deut', 60], ['Obad', 2], ['Rom', 30], ['Heb', 30]])],
        ['Jude', new Map([['Exod', 500]])],
    ]);
    const book = (container: HTMLElement, name: string) => container.querySelector(`circle[aria-label="Focus ${name}"]`)!;
    const num = (el: Element, attr: string) => Number(el.getAttribute(attr));

    async function selectGenesis() {
        graph.getBookCrossReferenceMatrix.mockResolvedValue(LINKED);
        const { container } = render(GraphPage);
        await waitFor(() => expect(count(container)).toContain('10 links'));
        await fireEvent.click(book(container, 'Genesis'));
        return container;
    }

    it('draws the strongest links at full strength on top, and the rest faint', async () => {
        const container = await selectGenesis();
        const drawn = [...container.querySelectorAll('path.edge')];
        // weakest first: Obadiah alone is not among the strongest, the tie at the cut is
        expect(drawn.map((e) => num(e, 'opacity'))).toEqual([0.2, 1, 1, 1, 1, 1, 1, 1, 1]);
        const widths = drawn.map((e) => num(e, 'stroke-width'));
        expect(widths).toEqual([...widths].sort((a, b) => a - b));
        expect(widths[1]).toBe(widths[2]);
        expect(widths[0]).toBeLessThan(widths[1]);
        expect(widths[8]).toBeGreaterThan(2 * widths[1]);
    });

    it('dims a book by how it is linked: strongly, weakly or not at all', async () => {
        const container = await selectGenesis();
        const opacity = (name: string) => num(book(container, name), 'opacity');
        const fill = (name: string) => num(book(container, name), 'fill-opacity');
        for (const name of ['Genesis', 'Psalms', 'Exodus', 'Romans', 'Hebrews']) expect([opacity(name), fill(name)], name).toEqual([1, 1]);
        // Only the fill of a weakly linked book fades; its outline has to stay readable
        expect(opacity('Obadiah')).toBe(1);
        expect(fill('Obadiah')).toBeLessThan(0.5);
        expect(num(book(container, 'Obadiah'), 'stroke-width')).toBeGreaterThan(0);
        expect(opacity('Jude')).toBeLessThan(0.5);

        await fireEvent.keyDown(window, { key: 'Escape' });
        for (const name of ['Obadiah', 'Jude']) expect([opacity(name), fill(name)], name).toEqual([1, 1]);
    });

    it('draws the outline of a linked book wider on a phone, where the ring is a quarter of its size', async () => {
        const wide = num(book(await selectGenesis(), 'Obadiah'), 'stroke-width');
        cleanup();
        const sizes = (['clientWidth', 'clientHeight'] as const).map((side) => vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(300));
        const container = await selectGenesis();
        expect(container.querySelector('.ring-caption')).not.toBeNull();
        // Painted at 320 px on the light page 1.5 is 2.4:1 at worst and 2.5 is 3.7:1; a control needs 3:1
        expect([wide, num(book(container, 'Obadiah'), 'stroke-width')]).toEqual([1.5, 2.5]);
        for (const s of sizes) s.mockRestore();
    });

    it('lists the books the ring draws strong, both of a tie at the cut included', async () => {
        const container = await selectGenesis();
        const listed = [...container.querySelectorAll('.side-panel .row-name')].map((e) => e.textContent!.trim());
        expect(listed).toEqual(['Psalms', 'Isaiah', 'Matthew', 'Job', 'Deuteronomy', 'Exodus', 'Romans', 'Hebrews']);
        const drawn = [...container.querySelectorAll('circle.node')]
            .filter((c) => num(c, 'opacity') === 1 && num(c, 'fill-opacity') === 1)
            .map((c) => c.getAttribute('aria-label')!.replace('Focus ', ''));
        expect(drawn.sort()).toEqual([...listed, 'Genesis'].sort());
    });
});
