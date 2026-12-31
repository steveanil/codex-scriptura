// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { db } from '@codex-scriptura/db';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));

import SearchPage from './+page.svelte';

// Three translations of three verses. The KJV tags "all" (H3605) once where
// the original has it three times, and its index says so (issue #599).

const receipt = (id: string) => ({ id, version: 'v', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1 });
const verse = (translationId: string, n: number, lemmas: string, align?: string) => ({
    id: `${translationId}.Gen.1.${n}`, translationId, book: 'Gen', chapter: 1, verse: n, osisId: `Gen.1.${n}`, text: 'God made all and all', lemmas, ...(align ? { align } : {}),
});
const posting = (translationId: string, strongsId: string, verses: number[], inOriginal?: number) => ({ translationId, strongsId, osisIds: verses.map((n) => `Gen.1.${n}`), ...(inOriginal ? { inOriginal } : {}) });

beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const translation = (id: string, aligned: boolean) => ({ id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '', verseCount: 3, strongs: true, ...(aligned ? { aligned } : {}) });
    await db.translations.bulkPut([translation('KJV', true), translation('WEB', false), translation('DBY', true)]);
    await db.verses.bulkPut([
        verse('KJV', 1, 'H430 H3605', '[[0,3,"H430"],[9,12,"H3605"],[17,20,"H3605"]]'), verse('KJV', 2, 'H430', '[[0,3,"H430"]]'), verse('KJV', 3, 'H430', '[[0,3,"H430"]]'),
        ...[1, 2, 3].map((n) => verse('WEB', n, 'H430 H3605')),
        ...[1, 2, 3].map((n) => verse('DBY', n, 'H430', '[[0,3,"H430"]]')),
    ]);
    await db.strongsPostings.bulkPut([
        posting('KJV', 'H430', [1, 2, 3]), posting('KJV', 'H3605', [1], 4241),
        posting('WEB', 'H430', [1, 2, 3]), posting('WEB', 'H3605', [1, 2, 3]),
        posting('DBY', 'H430', [1, 2, 3]), posting('DBY', 'H3605', [], 4241),
    ]);
    await db.datasets.bulkPut(['KJV', 'WEB', 'DBY'].flatMap((id) => [receipt(translationDatasetId(id)), receipt(strongsIndexDatasetId(id))]));
    datasetStatus.watch();
});
afterEach(cleanup);

const text = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent!.trim().replace(/\s+/g, ' '));
const count = () => text('.search-meta')[0] ?? null;
const link = () => document.querySelector('.strongs-note a')?.getAttribute('href') ?? null;
const open = (q: string, translations: string) => {
    window.history.replaceState(null, '', `/search?q=${q}&mode=concordance&translations=${translations}`);
    render(SearchPage);
};

describe('a number the KJV tags in a fraction of its verses', () => {
    it('is counted in verses, with the original\'s number beside it and a way to the translation that has them', async () => {
        open('H3605', 'KJV');
        await waitFor(() => expect(count()).toBe('1 verse'));
        expect(text('.strongs-note')).toEqual(['KJV tags H3605 in only 1 verse; the original text has it in about 4,240. See the 3 verses in WEB']);
        expect(link()).toBe('/search?q=H3605&mode=concordance&translations=WEB');
        expect(text('.result-card mark')).toEqual(['all', 'all']);
        expect(text('.result-card .hit-badge')).toEqual([]);
    });

    it('a translation without a single tagged verse says that, not only that nothing was found', async () => {
        open('H3605', 'DBY');
        await waitFor(() => expect(text('.strongs-note')[0]).toMatch(/^DBY has no verse tagged H3605; the original text has it in about 4,240\. /));
        expect(link()).toContain('translations=WEB');
    });

    it('offers nothing when the translation that has them is already searched', async () => {
        open('H3605', 'KJV,WEB');
        await waitFor(() => expect(count()).toBe('KJV: 1 verse · WEB: 3 verses'));
        expect(text('.strongs-note')[0]).toMatch(/^KJV tags H3605 in only 1 verse;/);
        expect(link()).toBeNull();
    });

    it('leaves a well-tagged number as it was', async () => {
        open('H430', 'KJV');
        await waitFor(() => expect(count()).toBe('3 occurrences in 3 verses'));
        expect(text('.strongs-note')).toEqual([]);
    });

    it('a word study does not promise every occurrence of it', async () => {
        open('all', 'KJV');
        await waitFor(() => expect(text('.lex-card .lex-strongs')).toEqual(['H3605']));
        await fireEvent.click(document.querySelector('.lex-toggle')!);
        expect(text('.lex-occ-btn')).toEqual(['Verses with H3605']);
    });
});

describe('a tagged translation whose index is not on the device (issue #628)', () => {
    const LATE = strongsIndexDatasetId('LATE');
    beforeAll(async () => {
        await db.translations.put({ id: 'LATE', name: 'LATE', abbreviation: 'LATE', language: 'en', license: 'PD', description: '', verseCount: 1, strongs: true });
        await db.verses.put(verse('LATE', 1, 'H430'));
        await db.translations.put({ id: 'PLAIN', name: 'PLAIN', abbreviation: 'PLAIN', language: 'en', license: 'PD', description: '', verseCount: 1 });
        await db.verses.put(verse('PLAIN', 1, ''));
        await db.datasets.bulkPut([receipt(translationDatasetId('LATE')), receipt(translationDatasetId('PLAIN'))]);
    });

    it('is not said to be installing when nothing is on its way', async () => {
        open('H430', 'LATE');
        await waitFor(() => expect(text('.strongs-note')[0]).toContain("The Strong's index for LATE is not on this device, so it was not searched."));
        expect(text('.strongs-note')[0]).not.toContain('still installing');
    });

    it('is not counted among those searched', async () => {
        open('H430', 'KJV,LATE');
        await waitFor(() => expect(count()).toBe('3 occurrences in 3 verses'));
        expect(text('.strongs-note')).toEqual(["The Strong's index for LATE is not on this device, so it was not searched."]);
    });

    it('is not said to have none, alone or beside a translation without numbers', async () => {
        open('H430', 'LATE');
        await waitFor(() => expect(text('.strongs-note')).toHaveLength(1));
        expect(document.querySelector('.search-results')!.textContent).not.toMatch(/No tagged occurrences|0 verses/);
        cleanup();
        open('H430', 'PLAIN,LATE');
        await waitFor(() => expect(text('.strongs-note')).toEqual(["PLAIN has no Strong's numbers. The Strong's index for LATE is not on this device, so it was not searched."]));
        expect(document.querySelector('.search-results')!.textContent).not.toMatch(/No tagged occurrences|0 verses/);
    });

    it('is not named among those shown instead', async () => {
        open('H430', 'PLAIN');
        await waitFor(() => expect(text('.strongs-note')[0]).toMatch(/^PLAIN has no Strong's numbers\. Showing DBY, KJV and WEB instead\. /));
        expect(text('.strongs-note')[0]).toMatch(/The Strong's index for LATE is not on this device, so it was not searched\.$/);
        expect(count()).not.toContain('LATE');
    });

    it('is not spoken of any more in the next search', async () => {
        open('H430', 'KJV,LATE');
        await waitFor(() => expect(text('.strongs-note')[0]).toContain('LATE is not on this device'));
        await fireEvent.input(document.querySelector('#search-input')!, { target: { value: 'made' } });
        await waitFor(() => expect(text('.lex-card')).toHaveLength(1));
        expect(document.querySelector('.search-results')!.textContent).not.toContain('not on this device');
    });

    it('is said to be installing while it is, and no longer once that failed', async () => {
        datasetStatus.begin(LATE, 'LATE index');
        open('H430', 'LATE');
        await waitFor(() => expect(text('.strongs-note')[0]).toContain("The Strong's index for LATE is still installing and has not been searched yet."));
        expect(document.querySelector('.search-results')!.textContent).not.toMatch(/not on this device|No tagged occurrences/);
        datasetStatus.fail(LATE, 'no connection');
        await waitFor(() => expect(text('.strongs-note')[0]).toContain('is not on this device'));
        expect(text('.strongs-note')[0]).not.toContain('still installing');
    });

    it('is searched by itself when it lands', async () => {
        datasetStatus.begin(LATE, 'LATE index');
        open('H430', 'LATE');
        await waitFor(() => expect(text('.strongs-note')[0]).toContain('is still installing'));
        await db.transaction('rw', db.strongsPostings, db.datasets, async () => {
            await db.strongsPostings.put(posting('LATE', 'H430', [1]));
            await db.datasets.put(receipt(LATE));
        });
        await waitFor(() => expect(count()).toBe('1 verse'));
        expect(text('.strongs-note')[0]).not.toContain('index for LATE');
    });
});
