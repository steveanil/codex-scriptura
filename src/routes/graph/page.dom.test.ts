// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';

// The ring's matrix read (issue #482): a read that rejects ends the
// loading state and offers a retry that reads again.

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
