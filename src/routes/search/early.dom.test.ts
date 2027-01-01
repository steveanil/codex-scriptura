// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { db } from '@codex-scriptura/db';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));
vi.mock('$app/state', () => ({ page: { get url() { return new URL(location.href); } } }));

/** The page's list of installed translations, held back until the test lets it go, as the writing of an update does. */
const list = vi.hoisted(() => ({ arrive: () => {}, fail: () => {}, arrived: Promise.resolve(), only: null as string[] | null }));
vi.mock('$lib/translation-capabilities', async (original) => {
    const real = await original<typeof import('$lib/translation-capabilities')>();
    return { ...real, readInstalledTranslations: async () => { await list.arrived; return (await real.readInstalledTranslations()).filter((t) => !list.only || list.only.includes(t.id)); } };
});

import SearchPage from './+page.svelte';

const receipt = (id: string) => ({ id, version: 'v', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1 });
const verse = (translationId: string, n: number, text: string) => ({ id: `${translationId}.Gen.1.${n}`, translationId, book: 'Gen', chapter: 1, verse: n, osisId: `Gen.1.${n}`, text, lemmas: 'H430', ...(translationId === 'KJV' ? { align: '[[0,3,"H430"]]' } : {}) });

beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const translation = (id: string, aligned: boolean) => ({ id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '', verseCount: 3, strongs: true, ...(aligned ? { aligned } : {}) });
    await db.translations.bulkPut([translation('KJV', true), translation('WEB', false)]);
    // The shepherd is in the WEB alone, so a search of the default translation does not find him
    await db.verses.bulkPut([1, 2, 3].flatMap((n) => [verse('KJV', n, 'God made it'), verse('WEB', n, 'God is my shepherd')]));
    await db.strongsPostings.bulkPut(['KJV', 'WEB'].map((translationId) => ({ translationId, strongsId: 'H430', osisIds: [1, 2, 3].map((n) => `Gen.1.${n}`) })));
    await db.datasets.bulkPut(['KJV', 'WEB'].flatMap((id) => [receipt(translationDatasetId(id)), receipt(strongsIndexDatasetId(id))]));
    await db.datasets.put(receipt('naves-topics'));
    await db.topics.put({ id: 'love', name: 'Love', refCount: 1, seeAlso: [], sections: [] });
    await db.annotations.put({ id: 'n1', type: 'note', verseStart: 'Gen.1.1', verseEnd: 'Gen.1.1', book: 'Gen', data: 'my own love note', tags: [], created: 1, modified: 1, synced: false });
    datasetStatus.watch();
});
beforeEach(() => {
    list.only = null;
    list.arrived = new Promise((resolve, reject) => { list.arrive = resolve; list.fail = () => reject(new Error('the database is gone')); });
});
afterEach(cleanup);

const results = () => document.querySelector('.search-results')!.textContent!.replace(/\s+/g, ' ').trim();
const cards = () => document.querySelectorAll('.result-card').length;
const count = () => document.querySelector('.search-meta')?.textContent?.trim();
const field = () => document.querySelector<HTMLInputElement>('#search-input')!;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const NONE = /\bNo\b/;

function open(address: string) {
    window.history.replaceState(null, '', address);
    render(SearchPage);
}
/** A mode, the query, and long enough for the search to have been sent off and answered. */
async function typeEarly(mode: string, query: string) {
    open('/search');
    if (mode !== 'Full Text') await fireEvent.click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((r) => r.textContent?.includes(mode))!);
    await fireEvent.input(field(), { target: { value: query } });
    await pause(700);
}

describe('a search typed before the page knows what is installed', () => {
    it('a number is not said to have no occurrences, and is found once the list is there', async () => {
        await typeEarly('Word Study', 'H430');
        expect(results()).not.toMatch(NONE);
        expect(results()).toBe('Waiting for the list of translations…');
        list.arrive();
        await waitFor(() => expect(count()).toBe('3 occurrences in 3 verses'));
        expect(cards()).toBe(3);
    });

    it('a word is grouped by its original once the list is there', async () => {
        await typeEarly('Word Study', 'God');
        list.arrive();
        await waitFor(() => expect([...document.querySelectorAll('.lex-card .lex-strongs')].map((e) => e.textContent)).toEqual(['H430']));
    });

    it.each(['Full Text', 'Word Study'])('%s does not look in a translation the reader does not have', async (mode) => {
        list.only = ['WEB'];
        await typeEarly(mode, 'shepherd');
        expect(results()).not.toMatch(NONE);
        list.arrive();
        await waitFor(() => expect(cards()).toBe(3));
    });

    it('one that was taken back leaves no search running', async () => {
        await typeEarly('Word Study', 'H430');
        await fireEvent.input(field(), { target: { value: '' } });
        await pause(500);
        list.arrive();
        await pause(200);
        expect(results()).toMatch(/^Type a word/);
    });

    it('topics and annotations do not wait for it', async () => {
        await typeEarly('Topics', 'love');
        await waitFor(() => expect(results()).toContain('Love'));
        cleanup();
        await typeEarly('Annotations', 'love');
        await waitFor(() => expect(results()).toContain('my own love note'));
    });
});

describe('a search in the address', () => {
    it.each([['/search?q=H430&mode=concordance', 3], ['/search?q=God&mode=fulltext', 3], ['/search?q=shepherd&mode=fulltext&translations=WEB', 3]])('%s says nothing false while the list is on its way', async (address, found) => {
        open(address);
        await pause(700);
        expect(results()).not.toMatch(NONE);
        list.arrive();
        await waitFor(() => expect(cards()).toBe(found));
    });
});

describe('a list that does not come', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

    it.each(['Full Text', 'Word Study'])('%s: one that could not be read is said to be, and can be read again', async (mode) => {
        await typeEarly(mode, 'God');
        list.fail();
        await waitFor(() => expect(results()).toMatch(/^The translations on this device could not be read, so nothing was searched\./));
        list.arrived = Promise.resolve();
        await fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')!);
        await waitFor(() => expect(mode === 'Full Text' ? cards() : document.querySelectorAll('.lex-card').length).toBeGreaterThan(0));
    });

    it.each(['H430', 'God'])('with nothing installed, "%s" is not said to be missing from a text', async (query) => {
        list.only = [];
        await typeEarly('Word Study', query);
        list.arrive();
        await waitFor(() => expect(results()).toBe('No translation is installed, so there is nothing to search.'));
    });
});
