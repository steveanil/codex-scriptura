// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';

const manager = vi.hoisted(() => ({
    getOrBuildIndex: vi.fn<(id: string) => Promise<unknown>>(),
    releaseIndex: vi.fn(),
}));
const engine = vi.hoisted(() => ({
    searchFullText: vi.fn<(indexes: unknown[], query: string, opts: unknown) => Promise<unknown[]>>(async () => []),
}));
vi.mock('$lib/search/index-manager', () => manager);
vi.mock('$lib/search/fulltext', () => engine);

import FullTextResults from './FullTextResults.svelte';
import { SearchIndexSet } from '$lib/search/index-set.svelte';

beforeEach(() => {
    manager.getOrBuildIndex.mockReset();
    manager.releaseIndex.mockReset();
    engine.searchFullText.mockClear();
});
afterEach(cleanup);

describe('FullTextResults triggers (issue #364)', () => {
    it('runs on mount, again when an index becomes ready, and again when seq is bumped', async () => {
        let resolveIndex!: (v: unknown) => void;
        manager.getOrBuildIndex.mockReturnValue(new Promise((r) => { resolveIndex = r; }));
        const indexes = new SearchIndexSet();
        indexes.sync(['KJV']);

        const { rerender } = render(FullTextResults, {
            props: { query: 'grace', testament: 'all', translations: ['KJV'], indexes, seq: 1 },
        });

        // Mounted with a query: searches at once, over the (still empty) ready set
        await waitFor(() => expect(engine.searchFullText).toHaveBeenCalledTimes(1));
        expect(engine.searchFullText.mock.calls[0][0]).toEqual([]);

        // The index lands: the same query re-runs so its verses join the list
        resolveIndex('kjv-index');
        await waitFor(() => expect(engine.searchFullText).toHaveBeenCalledTimes(2));
        expect(engine.searchFullText.mock.calls[1][0]).toEqual(['kjv-index']);

        // The shell asks for a run (debounce fired, filter changed)
        await rerender({ query: 'grace', testament: 'all', translations: ['KJV'], indexes, seq: 2 });
        await waitFor(() => expect(engine.searchFullText).toHaveBeenCalledTimes(3));
    });

    it('does not search an empty query and shows the hint', async () => {
        manager.getOrBuildIndex.mockResolvedValue('kjv-index');
        const indexes = new SearchIndexSet();
        indexes.sync(['KJV']);

        const { container } = render(FullTextResults, {
            props: { query: '', testament: 'all', translations: ['KJV'], indexes, seq: 1 },
        });
        await waitFor(() => expect(container.querySelector('.search-hint')).not.toBeNull());
        expect(engine.searchFullText).not.toHaveBeenCalled();
    });
});

describe('FullTextResults over a translation without Strong\'s numbers (issue #562)', () => {
    const tr = (id: string, extra: object = {}) => ({ id, name: id, abbreviation: id, language: 'en', license: '', description: '', verseCount: 1, ...extra });

    it('searches its index on text alone and says where a Strong\'s number is matched', async () => {
        manager.getOrBuildIndex.mockImplementation(async (id: string) => `${id}-index`);
        const indexes = new SearchIndexSet();
        indexes.sync(['KJV', 'ASV']);
        const available = [tr('KJV', { strongs: true, aligned: true }), tr('ASV', { strongsWithdrawn: true })];
        const { container } = render(FullTextResults, {
            props: { query: 'H430', testament: 'all', translations: ['KJV', 'ASV'], indexes, seq: 1, available },
        });
        await waitFor(() => expect(engine.searchFullText.mock.calls.some((c) => (c[0] as unknown[]).length === 2)).toBe(true));
        const call = engine.searchFullText.mock.calls.find((c) => (c[0] as unknown[]).length === 2)!;
        expect([...(call[2] as { textOnly: Set<unknown> }).textOnly]).toEqual(['ASV-index']);
        expect(container.querySelector('.strongs-note')?.textContent).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. H430 is matched in KJV only.");
    });
});
