// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';

const indexes = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('$lib/search/index-manager', () => ({
    getOrBuildIndex: (id: string) => { indexes.asked.push(id); return new Promise(() => {}); },
    releaseIndex: () => {},
}));
vi.mock('@codex-scriptura/db', async (original) => ({
    ...(await original<typeof import('@codex-scriptura/db')>()),
    getInstalledTranslations: async () => [{ id: 'KJV', abbreviation: 'KJV', name: 'King James Version', strongs: true }],
    getSavedSearches: async () => [],
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));
vi.mock('$app/state', () => ({ page: { get url() { return new URL(location.href); } } }));
vi.mock('$lib/components/search/FullTextResults.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));
vi.mock('$lib/components/search/WordStudyResults.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));

import SearchPage from './+page.svelte';

async function open(address: string) {
    window.history.replaceState(null, '', address);
    render(SearchPage);
    await waitFor(() => expect(location.search).toBe(new URL(address, location.origin).search));
    await new Promise((r) => setTimeout(r, 100));
}
beforeEach(() => { indexes.asked.length = 0; });
afterEach(cleanup);

describe('the full-text index on the search page', () => {
    it('is not loaded for the address of a Strong\'s number', async () => {
        await open('/search?q=H430&mode=concordance');
        expect(indexes.asked).toEqual([]);
    });

    it('is loaded when the number becomes a word', async () => {
        await open('/search?q=H430&mode=concordance');
        await fireEvent.input(document.querySelector('#search-input')!, { target: { value: 'love' } });
        await waitFor(() => expect(indexes.asked).toEqual(['KJV']));
    });

    it('is loaded when the same number is looked for in Full Text', async () => {
        await open('/search?q=H430&mode=concordance');
        await fireEvent.click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((r) => r.textContent?.includes('Full Text'))!);
        await waitFor(() => expect(indexes.asked).toEqual(['KJV']));
    });

    it('is loaded for the address of a word', async () => {
        await open('/search?q=love&mode=concordance');
        await waitFor(() => expect(indexes.asked).toEqual(['KJV']));
    });
});
