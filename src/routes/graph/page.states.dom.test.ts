// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';

// What the graph page says while its book matrix is on its way, when it
// could not be installed and when the deploy has none, and the ranking it
// makes of one it holds (issue #481). Reading an installed matrix that
// fails is in page.dom.test.ts.

const graph = vi.hoisted(() => ({ getBookCrossReferenceMatrix: vi.fn() }));
const seed = vi.hoisted(() => ({ retryDataset: vi.fn() }));
vi.mock('$lib/engines/graph', () => graph);
vi.mock('$lib/seed', () => seed);
vi.mock('$lib/stores/datasetStatus.svelte', () => import('../../../tests/stubs/datasetStatus.svelte'));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$lib/components/NeighborhoodGraph.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));

// bind:clientWidth needs one; jsdom has none.
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver;

import { datasetStatus, resetDatasetStates, setDatasetState } from '../../../tests/stubs/datasetStatus.svelte';
import GraphPage from './+page.svelte';

const row = (counts: Record<string, number>) => new Map(Object.entries(counts));
// References to other books: Isaiah 50, Psalms 45, Romans 39, Matthew 30, John 20, Genesis 9, Exodus 5
const MATRIX = new Map([
    ['Ps', row({ Ps: 900, Isa: 30, Rom: 15 })],
    ['Isa', row({ Matt: 20 })],
    ['Rom', row({ Gen: 9, John: 15 })],
    ['Matt', row({ John: 5, Exod: 5 })],
]);

const count = (c: HTMLElement) => c.querySelector('.count')!.textContent!.replace(/\s+/g, ' ').trim();
const ranking = (c: HTMLElement) => [...c.querySelectorAll('.link-row.hub')].map((r) => r.textContent!.replace(/\s+/g, ' ').trim());
const edges = (c: HTMLElement) => c.querySelectorAll('path.edge').length;

beforeEach(() => {
    vi.clearAllMocks();
    resetDatasetStates();
    for (const id of Object.keys(datasetStatus.failed)) delete datasetStatus.failed[id];
    graph.getBookCrossReferenceMatrix.mockResolvedValue(MATRIX);
});
afterEach(cleanup);

describe('the graph page before its matrix is there', () => {
    it('says the connections are loading, reads nothing yet, and fills in when they land', async () => {
        setDatasetState('book-matrix', 'loading');
        const { container, queryByRole } = render(GraphPage);
        expect(count(container)).toBe('66 books · loading book connections…');
        expect(graph.getBookCrossReferenceMatrix).not.toHaveBeenCalled();
        expect(queryByRole('alert')).toBeNull();
        expect(ranking(container)).toEqual([]);

        setDatasetState('book-matrix', 'installed');
        await waitFor(() => expect(ranking(container)).toHaveLength(6));
        expect(count(container)).toBe('66 books · 7 links');
    });

    it('a failed install says why, claims no links, and its retry installs that dataset alone', async () => {
        setDatasetState('book-matrix', 'failed');
        datasetStatus.failed['book-matrix'] = 'HTTP 503';
        let done!: () => void;
        seed.retryDataset.mockReturnValue(new Promise<void>((r) => { done = r; }));
        const { container, getByRole, queryByRole } = render(GraphPage);
        const alert = getByRole('alert');
        expect(alert.textContent).toContain('The book connection matrix could not be loaded, so the ring has no links.');
        expect(alert.textContent).toContain('HTTP 503');
        expect(count(container)).toBe('66 books · book connections unavailable');
        expect(edges(container)).toBe(0);

        await fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
        expect(seed.retryDataset.mock.calls).toEqual([['book-matrix']]);
        await waitFor(() => expect(getByRole('alert').textContent).toContain('Retrying'));
        setDatasetState('book-matrix', 'installed');
        done();
        await waitFor(() => expect(count(container)).toBe('66 books · 7 links'));
        expect(queryByRole('alert')).toBeNull();
    });

    it('a deploy without the matrix says the ring shows the canon only, and offers no ranking', async () => {
        setDatasetState('book-matrix', 'absent');
        const { container, getByText, queryByText } = render(GraphPage);
        expect(getByText(/does not include the book connection matrix/)).toBeTruthy();
        expect(getByText('Click any book on the ring to see its section and chapter count.')).toBeTruthy();
        expect(queryByText('Most cross-referenced')).toBeNull();
        expect(container.querySelectorAll('circle.node')).toHaveLength(66);
        await fireEvent.click(container.querySelector('circle[aria-label="Focus Isaiah"]')!);
        expect(container.querySelector('.book-name')!.textContent).toBe('Isaiah');
        expect(container.querySelector('.stat-row')).toBeNull();
        expect(queryByText('Strongest links')).toBeNull();
    });
});

describe('the ranking', () => {
    it('lists the six books with most references to other books, both directions counted and a book\'s own left out', async () => {
        const { container } = render(GraphPage);
        await waitFor(() => expect(ranking(container)).toHaveLength(6));
        expect(ranking(container)).toEqual(['Isaiah 50 refs', 'Psalms 45 refs', 'Romans 39 refs', 'Matthew 30 refs', 'John 20 refs', 'Genesis 9 refs']);
    });

    it('a row opens its book, whose panel gives the same total and its strongest links first', async () => {
        const { container } = render(GraphPage);
        await waitFor(() => expect(ranking(container)).toHaveLength(6));
        await fireEvent.click(container.querySelectorAll('.link-row.hub')[1]);
        expect(container.querySelector('.book-name')!.textContent).toBe('Psalms');
        expect([...container.querySelectorAll('.stat-num')].map((e) => e.textContent)).toEqual(['45', '2']);
        expect(container.querySelector('.within-num')!.textContent).toBe('900');
        expect([...container.querySelectorAll('.row-list .link-row')].map((r) => r.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['Isaiah 30 refs', 'Romans 15 refs']);
        expect(edges(container)).toBe(2);
    });
});
