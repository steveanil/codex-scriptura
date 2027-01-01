// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { db, installTranslationDataset, removeTranslationData } from '@codex-scriptura/db';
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
        // Nothing could be searched, so the page does not say that there are none
        expect(document.querySelector('.search-results')?.textContent).not.toContain('No tagged occurrences');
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

describe('an update that lands while the search page is open', () => {
    const kjv = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 0 };
    const text = (words: string, extra = {}) => [{ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: words, ...extra }];
    const copy = (version: string) => ({ id: translationDatasetId('KJV'), version, contentHash: version[0].repeat(64), recordCount: 1, files: ['kjv.json'], resourceId: 'kjv' });
    const search = (words: string) => fireEvent.input(document.querySelector('#search-input')!, { target: { value: words } });

    it('is what the next search answers from, words and flags', async () => {
        await installTranslationDataset(copy('b1'), kjv, text('In the beginning God created the heaven'));
        open('/search?q=heaven&mode=fulltext&translations=KJV');
        await waitFor(() => expect(verses()).toBe(1));

        await installTranslationDataset(copy('c2'), { ...kjv, strongs: true, aligned: true }, text('At the first God made the sky', { lemmas: 'H8064', align: '[[26,29,"H8064"]]' }));
        // The open search runs again on the new text's index
        await waitFor(() => expect(document.querySelector('.search-results')?.textContent).toMatch(/No results for "heaven"/));
        await search('sky');
        await waitFor(() => expect(verses()).toBe(1));

        await fireEvent.click(screen.getByRole('radio', { name: 'Word Study' }));
        await waitFor(() => expect(lemmaIds()).toEqual(['H8064']));
    });
});

describe('a translation removed in another tab while the search page is open', () => {
    const lost = { id: 'LOST', name: 'LOST', abbreviation: 'LOST', language: 'en', license: 'PD', description: '', verseCount: 0 };
    const install = () => installTranslationDataset(
        { id: translationDatasetId('LOST'), version: 'd1', contentHash: 'd'.repeat(64), recordCount: 1, files: ['lost.json'], resourceId: 'lost' }, lost,
        [{ id: 'LOST.Gen.1.1', translationId: 'LOST', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'In the beginning God created the heavens' }],
    );
    const picked = () => [...document.querySelectorAll('.filter-pill.active')].map((p) => p.textContent!.trim());

    it.each([['the only one selected', 'LOST', ['KJV']], ['one of two selected', 'LOST,ASV', ['ASV']]])('%s: the search goes on without it', async (_what, selected, left) => {
        await installTranslationDataset({ id: translationDatasetId('KJV'), version: 'e1', contentHash: 'e'.repeat(64), recordCount: 1, files: ['kjv.json'], resourceId: 'kjv' },
            { ...lost, id: 'KJV', name: 'KJV', abbreviation: 'KJV' }, [{ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'In the beginning God created the heaven' }]);
        await install();
        open(`/search?q=beginning&mode=fulltext&translations=${selected}`);
        await waitFor(() => expect(verses()).toBe(selected.split(',').length));
        expect(picked()).toContain('LOST');

        await removeTranslationData('LOST');
        await waitFor(() => expect(picked()).toEqual(left));
        await waitFor(() => expect(verses()).toBe(1));
        expect(document.querySelector('.search-results')?.textContent).not.toMatch(/No results/);
        // Nor does it stay selected out of sight; the default selection is not spelled out in the address
        await waitFor(() => expect((new URLSearchParams(location.search).get('translations') ?? 'KJV').split(',')).toEqual(left));
    });
});
