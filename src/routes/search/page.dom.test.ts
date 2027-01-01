// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { Topic, Translation } from '@codex-scriptura/core';

// The search page's address (issue #513): link restores that race each
// other or the user, Back to a bare /search, and the translations a link
// may name. TopicsResults is real; the other result lists are stubs.

const TOPICS: Record<string, Topic> = {
    love: { id: 'love', name: 'Love', refCount: 1, seeAlso: [], sections: [{ heading: '', seeAlso: [], entries: [{ label: '', refs: [{ osis: 'John.3.16', label: 'John 3:16' }] }] }] } as unknown as Topic,
    hope: { id: 'hope', name: 'Hope', refCount: 1, seeAlso: ['faith'], sections: [{ heading: '', seeAlso: [], entries: [{ label: '', refs: [{ osis: 'Rom.5.5', label: 'Rom 5:5' }] }] }] } as unknown as Topic,
    faith: { id: 'faith', name: 'Faith', refCount: 1, seeAlso: [], sections: [{ heading: '', seeAlso: [], entries: [{ label: '', refs: [{ osis: 'Heb.11.1', label: 'Heb 11:1' }] }] }] } as unknown as Topic,
};

/** Topic lookups a test holds open, resolved when it says so. */
const held = vi.hoisted(() => new Map<string, (t: unknown) => void>());
const db = vi.hoisted(() => ({
    getInstalledTranslations: vi.fn(),
    getSavedSearches: vi.fn(),
    saveSearch: vi.fn(),
    deleteSavedSearch: vi.fn(),
    getTopicById: vi.fn(),
    searchTopics: vi.fn(),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@codex-scriptura/db')>()),
    ...db,
}));

type Nav = { to: { url: URL; route: { id: string } } | null; type: string };
const routing = vi.hoisted(() => ({ afterNavigate: undefined as undefined | ((nav: Nav) => void) }));
vi.mock('$app/navigation', () => ({
    goto: vi.fn(),
    afterNavigate: (fn: (nav: Nav) => void) => { routing.afterNavigate = fn; },
}));
vi.mock('$app/state', () => ({
    page: { get url() { return new URL(location.href); } },
}));

vi.mock('$lib/stores/datasetStatus.svelte', () => ({
    datasetStatus: { isInstalled: () => true, copyOf: () => 'v1', state: () => 'installed', failed: {} },
}));
// Full Text indexes never finish building here; the page only shows their state
vi.mock('$lib/search/index-manager', () => ({
    getOrBuildIndex: () => new Promise(() => {}),
    releaseIndex: () => {},
}));
vi.mock('$lib/components/search/FullTextResults.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));
vi.mock('$lib/components/search/WordStudyResults.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));
vi.mock('$lib/components/search/AnnotationResults.svelte', async () => ({ default: (await import('../../../tests/stubs/reader/EmptyStub.svelte')).default }));

import SearchPage from './+page.svelte';

const INSTALLED = [
    { id: 'KJV', abbreviation: 'KJV', name: 'King James Version' },
    { id: 'WEB', abbreviation: 'WEB', name: 'World English Bible' },
] as Translation[];

beforeEach(() => {
    vi.clearAllMocks();
    held.clear();
    db.getInstalledTranslations.mockResolvedValue(INSTALLED);
    db.getSavedSearches.mockResolvedValue([]);
    db.getTopicById.mockImplementation((id: string) => new Promise((resolve) => {
        if (id in TOPICS && !holding.has(id)) resolve(TOPICS[id]);
        else held.set(id, resolve);
    }));
    db.searchTopics.mockImplementation(async (q: string) =>
        Object.values(TOPICS).filter((t) => t.name.toLowerCase().startsWith(q.trim().toLowerCase())).map(({ id, name, refCount }) => ({ id, name, refCount })));
    holding.clear();
});
afterEach(cleanup);

/** Ids whose lookup is held until `release(id)`. */
const holding = new Set<string>();
function release(id: string) {
    const resolve = held.get(id);
    if (!resolve) throw new Error(`no lookup of ${id} is waiting`);
    held.delete(id);
    resolve(TOPICS[id]);
}

const address = () => location.pathname + location.search;
const input = () => document.querySelector<HTMLInputElement>('#search-input')!;
const topicHeading = () => document.querySelector('.topic-detail .topic-name')?.textContent ?? null;
const activePills = () => [...document.querySelectorAll('.translation-pill.active')].map((b) => b.textContent!.trim());
const pill = (id: string) => [...document.querySelectorAll<HTMLButtonElement>('.translation-pill')].find((b) => b.textContent!.trim() === id)!;
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Mount at an address and wait until the page has read the installed translations. */
async function mount(href: string, state: unknown = null) {
    window.history.replaceState(state, '', href);
    render(SearchPage);
    await waitFor(() => expect(db.getSavedSearches).toHaveBeenCalled());
    await settle();
}

/** A navigation to the search route while it is on screen, as SvelteKit reports it. */
function navigate(href: string, type: 'link' | 'popstate' = 'link') {
    if (type === 'link') window.history.pushState(null, '', href);
    else window.history.replaceState(null, '', href);
    routing.afterNavigate!({ to: { url: new URL(href, location.origin), route: { id: '/search' } }, type });
}

async function chooseMode(label: string) {
    const radio = [...document.querySelectorAll<HTMLElement>('#search-mode [role="radio"]')].find((r) => r.textContent!.trim() === label)!;
    await fireEvent.click(radio);
}
const activeMode = () => document.querySelector('#search-mode [role="radio"][aria-checked="true"]')?.textContent?.trim();

async function type(text: string) {
    await fireEvent.input(input(), { target: { value: text } });
}

describe('search page link restores (issue #513)', () => {
    it('a lookup that finishes last does not replace the newer link', async () => {
        holding.add('love');
        holding.add('faith');
        await mount('/search?q=love&mode=topics&topic=love');
        await waitFor(() => expect(held.has('love')).toBe(true));

        navigate('/search?q=faith&mode=topics&topic=faith');
        await settle();
        if (held.has('faith')) release('faith');
        await settle();
        release('love');
        await new Promise((r) => setTimeout(r, 300));

        expect(input().value).toBe('faith');
        expect(topicHeading()).toBe('Faith');
        expect(address()).toBe('/search?q=faith&mode=topics&topic=faith');
    });

    it('two links followed on the page finish in reverse order and the newer one wins', async () => {
        await mount('/search');
        holding.add('love');
        holding.add('faith');
        navigate('/search?q=love&mode=topics&topic=love');
        await waitFor(() => expect(held.has('love')).toBe(true));
        navigate('/search?q=faith&mode=topics&topic=faith');
        await waitFor(() => expect(held.has('faith')).toBe(true));
        release('faith');
        await waitFor(() => expect(topicHeading()).toBe('Faith'));
        release('love');
        await new Promise((r) => setTimeout(r, 300));

        expect(input().value).toBe('faith');
        expect(topicHeading()).toBe('Faith');
        expect(address()).toBe('/search?q=faith&mode=topics&topic=faith');
    });

    it('typing while a link lookup is held keeps the typed query', async () => {
        holding.add('love');
        await mount('/search?topic=love');
        await waitFor(() => expect(held.has('love')).toBe(true));

        await type('fai');
        release('love');
        await new Promise((r) => setTimeout(r, 300));

        expect(input().value).toBe('fai');
        expect(topicHeading()).toBeNull();
        expect(address()).toBe('/search?q=fai&mode=topics');
    });

    it('Back to a bare /search shows the empty search; a link to it keeps the search', async () => {
        await mount('/search');
        await chooseMode('Topics');
        await type('love');
        await waitFor(() => expect(address()).toBe('/search?q=love&mode=topics'));
        await waitFor(() => expect(document.querySelectorAll('.topic-row').length).toBeGreaterThan(0));

        // The sidebar's Search link: what is on screen stays, and so does its address
        navigate('/search', 'link');
        await settle();
        expect(input().value).toBe('love');
        expect(address()).toBe('/search?q=love&mode=topics');

        // Back to an entry whose address is bare
        navigate('/search', 'popstate');
        await new Promise((r) => setTimeout(r, 300));
        expect(input().value).toBe('');
        expect(document.querySelectorAll('.topic-row').length).toBe(0);
        expect(activeMode()).toBe('Full Text');
        expect(address()).toBe('/search');
    });

    it('a translation named twice is selected once', async () => {
        await mount('/search?q=bread+of+life&mode=fulltext&translations=KJV,KJV');
        await waitFor(() => expect(activePills()).toEqual(['KJV']));
        await waitFor(() => expect(address()).toBe('/search?q=bread+of+life&mode=fulltext'));
        // The last selected translation cannot be turned off
        await fireEvent.click(pill('KJV'));
        expect(activePills()).toEqual(['KJV']);
    });

    it('a link naming only a translation that is not installed selects the default', async () => {
        await mount('/search?q=bread+of+life&mode=fulltext&translations=WEB');
        await waitFor(() => expect(activePills()).toEqual(['WEB']));

        navigate('/search?q=bread+of+life&mode=fulltext&translations=OEB');
        await waitFor(() => expect(activePills()).toEqual(['KJV']));
        await waitFor(() => expect(address()).toBe('/search?q=bread+of+life&mode=fulltext'));
    });

    it('an Annotations search keeps its words out of the address and on the history entry', async () => {
        // SvelteKit keeps its own keys on the entry; they must survive
        await mount('/search', { 'sveltekit:index': 7 });
        await chooseMode('Annotations');
        await type('#grace');
        // Past the debounce, when the search runs and the address is written
        await new Promise((r) => setTimeout(r, 300));
        expect(location.search).toBe('?mode=annotations');
        expect(location.href).not.toMatch(/grace/i);
        expect(window.history.state['sveltekit:index']).toBe(7);

        // Back from the reader mounts the page again on the same entry
        cleanup();
        render(SearchPage);
        await waitFor(() => expect(input().value).toBe('#grace'));
        expect(activeMode()).toBe('Annotations');
        await new Promise((r) => setTimeout(r, 300));
        expect(location.search).toBe('?mode=annotations');

        // Leaving Annotations takes the words off the entry
        await chooseMode('Full Text');
        await waitFor(() => expect(location.search).toBe('?q=%23grace&mode=fulltext'));
        expect(window.history.state).toEqual({ 'sveltekit:index': 7 });
    });

    it('an Annotations address that carries q is honoured, then rewritten without it', async () => {
        await mount('/search?q=%23hope&mode=annotations');
        await waitFor(() => expect(input().value).toBe('#hope'));
        expect(activeMode()).toBe('Annotations');
        await waitFor(() => expect(location.search).toBe('?mode=annotations'));

        // Back and Forward to that entry on the same page bring the words back
        navigate('/search?q=love&mode=fulltext');
        await waitFor(() => expect(input().value).toBe('love'));
        window.history.back();
        await new Promise((r) => window.addEventListener('popstate', r, { once: true }));
        routing.afterNavigate!({ to: { url: new URL(location.href), route: { id: '/search' } }, type: 'popstate' });
        await waitFor(() => expect(input().value).toBe('#hope'));
        expect(activeMode()).toBe('Annotations');
        expect(location.search).toBe('?mode=annotations');
    });

    it('leaving a topic cancels a see-also lookup still on its way', async () => {
        await mount('/search?q=hope&mode=topics&topic=hope');
        await waitFor(() => expect(topicHeading()).toBe('Hope'));
        holding.add('faith');
        await fireEvent.click(document.querySelector<HTMLButtonElement>('.seealso-chip')!);
        await waitFor(() => expect(held.has('faith')).toBe(true));
        await fireEvent.click(document.querySelector<HTMLButtonElement>('.topic-back')!);
        release('faith');
        await new Promise((r) => setTimeout(r, 300));

        expect(document.querySelectorAll('.topic-row').length).toBeGreaterThan(0);
        expect(document.querySelector('.topic-detail')).toBeNull();
        expect(address()).toBe('/search?q=hope&mode=topics');
    });
});
