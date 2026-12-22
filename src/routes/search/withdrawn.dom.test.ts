// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { db } from '@codex-scriptura/db';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { translationLibrary } from '$lib/stores/translationLibrary.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));

import SearchPage from './+page.svelte';

// A device as it was before the withdrawal (issue #562): the ASV installed
// with its numbers, and a catalog record that says so because no boot has
// reached the new manifest. The page and the database are real.

const receipt = (id: string) => ({ id, version: 'old', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1 });

beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await db.translations.bulkPut(['ASV', 'BSB'].map((id) => ({ id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '', verseCount: 1, strongs: true, aligned: true })));
    await db.verses.bulkPut(['ASV', 'BSB'].map((id) => ({
        id: `${id}.Gen.1.1`, translationId: id, book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1',
        text: 'In the beginning God created the heavens and the earth.',
        lemmas: 'H8064 H1254 H7225', align: '[[7,16,"H7225"],[17,20,"H8064"],[21,28,"H1254"]]',
    })));
    await db.strongsPostings.bulkPut(['ASV', 'BSB'].map((id) => ({ translationId: id, strongsId: 'H8064', osisIds: ['Gen.1.1'] })));
    await db.datasets.bulkPut(['ASV', 'BSB'].flatMap((id) => [receipt(translationDatasetId(id)), receipt(strongsIndexDatasetId(id))]));
    datasetStatus.watch();
});
afterEach(cleanup);

const note = () => document.querySelector('.strongs-note')?.textContent ?? null;
const lemmaIds = () => [...document.querySelectorAll('.lex-strongs')].map((el) => el.textContent);
const verses = () => document.querySelectorAll('.result-card').length;

function open(href: string) {
    window.history.replaceState(null, '', href);
    render(SearchPage);
}

describe.each(['ASV', 'BSB'])('an installed %s whose stored record still claims Strong\'s numbers', (id) => {
    it('Word Study lists the word without lemma groups and says why', async () => {
        open(`/search?q=God&mode=concordance&translations=${id}`);
        await waitFor(() => expect(verses()).toBe(1));
        expect(lemmaIds()).toEqual([]);
        expect(note()).toBe(`Word-level Strong's tags for ${id} are withdrawn because they were found unreliable. This is a plain list.`);
    });

    it("a Strong's number is not answered from it, and it is not offered for download as a source of numbers", async () => {
        open(`/search?q=H8064&mode=concordance&translations=${id}`);
        await waitFor(() => expect(note()).toBe(`Strong's numbers for ${id} are withdrawn because they were found unreliable. None of your installed translations has Strong's numbers.`));
        expect(verses()).toBe(0);
    });

    it("Full Text does not match a Strong's number in it", async () => {
        open(`/search?q=H8064&mode=fulltext&translations=${id}`);
        await waitFor(() => expect(note()).toMatch(new RegExp(`^Strong's numbers for ${id} are withdrawn`)));
        await waitFor(() => expect(document.querySelector('.search-results')?.textContent).toMatch(/No results for "H8064"/));
        expect(verses()).toBe(0);
    });

    it('the library, which the reader and the comparison views read, reports the withdrawal', async () => {
        await translationLibrary.refresh();
        const { strongs, aligned, strongsWithdrawn } = translationLibrary.catalog.find((t) => t.id === id)!;
        expect({ strongs, aligned, strongsWithdrawn }).toEqual({ strongs: undefined, aligned: undefined, strongsWithdrawn: true });
        // Nothing was written: the record on the device is still the old one
        expect(await db.translations.get(id)).toMatchObject({ strongs: true, aligned: true });
    });
});
