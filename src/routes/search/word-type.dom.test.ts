// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { db } from '@codex-scriptura/db';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { translationLibrary } from '$lib/stores/translationLibrary.svelte';
import { libraryItems } from '$lib/library';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));

import SearchPage from './+page.svelte';

// A device that installed the DBY from v0.4.3 or a develop build after it
// and has not reached a newer manifest (issue #576): the verses carry one
// number per word type and the record says no more than `aligned`. The page,
// the database and the policy built into the app are real; the network is not used.

const receipt = (id: string) => ({ id, version: 'old', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1 });
const TEXT = 'In the beginning God created the heavens and the earth.';
const verses = {
    DBY: { lemmas: 'H430 H853 H7225 H1254 H8064 H776', align: '[[0,2,"H430"],[3,6,"H853"],[7,16,"H7225"],[17,20,"H430"],[21,28,"H1254"],[29,32,"H853"],[33,40,"H8064"],[41,44,"H430"],[45,48,"H853"],[49,54,"H776"]]' },
    KJV: { lemmas: 'H7225 H430 H1254 H8064 H853 H776', align: '[[0,16,"H7225"],[17,20,"H430"],[21,28,"H1254"],[29,40,"H8064"],[41,44,"H853"],[45,54,"H776"]]' },
};

beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    const ids = Object.keys(verses) as (keyof typeof verses)[];
    await db.translations.bulkPut(ids.map((id) => ({ id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '', verseCount: 1, strongs: true, aligned: true })));
    await db.verses.bulkPut(ids.map((id) => ({ id: `${id}.Gen.1.1`, translationId: id, book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: TEXT, ...verses[id] })));
    await db.strongsPostings.bulkPut(ids.flatMap((id) => verses[id].lemmas.split(' ').map((strongsId) => ({ translationId: id, strongsId, osisIds: ['Gen.1.1'] }))));
    await db.verses.put({ id: 'DBY.Acts.8.3', translationId: 'DBY', book: 'Acts', chapter: 8, verse: 3, osisId: 'Acts.8.3', text: 'delivered them up to prison', lemmas: 'G3860 G1519 G5438', align: '[[0,9,"G3860"],[10,14,"G3860"],[15,17,"G1519"],[18,20,"G1519"],[21,27,"G5438"]]' });
    await db.strongsPostings.put({ translationId: 'DBY', strongsId: 'G1519', osisIds: ['Acts.8.3'] });
    await db.datasets.bulkPut(ids.flatMap((id) => [receipt(translationDatasetId(id)), receipt(strongsIndexDatasetId(id))]));
    datasetStatus.watch();
});
afterEach(cleanup);

const text = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.textContent!.trim().replace(/\s+/g, ' '));
const count = () => text('.search-meta')[0] ?? null;
const marks = () => text('.result-card mark');
const open = (q: string, translations: string) => {
    window.history.replaceState(null, '', `/search?q=${encodeURIComponent(q)}&mode=concordance&translations=${translations}`);
    render(SearchPage);
};

describe('an installed DBY whose stored record is from before its tagging was declared', () => {
    it("a Strong's number counts verses, marks the main word only, and says what is missing", async () => {
        open('H430', 'DBY');
        await waitFor(() => expect(count()).toBe('1 verse'));
        expect(marks()).toEqual(['God']);
        expect(text('.result-card .hit-badge')).toEqual([]);
        expect(text('.strongs-note')[0]).toMatch(/^DBY gives each English word one Strong's number per verse, .* most numbers are found in only part of their verses/);
    });

    it('a number that stands on small words alone still finds its verse, with nothing marked', async () => {
        open('H853', 'DBY');
        await waitFor(() => expect(count()).toBe('1 verse'));
        expect(marks()).toEqual([]);
    });

    it.each(['the', 'and', 'in'])('"%s" is a plain text search with the reason, and lists no originals', async (word) => {
        open(word, 'DBY');
        await waitFor(() => expect(text('.result-card')).toHaveLength(1));
        expect(text('.lex-strongs')).toEqual([]);
        expect(text('.strongs-note')).toEqual([`The Strong's numbers in DBY can't show the original behind a small word like "${word}". This is a plain list.`]);
        // The words of the text itself can be counted
        expect(count()).toBe(word === 'the' ? '3 occurrences in 1 verse' : '1 occurrence in 1 verse');
    });

    it('a main word keeps its group, counted in verses', async () => {
        open('God', 'DBY');
        await waitFor(() => expect(text('.lex-strongs')).toEqual(['H430']));
        expect(text('.group-hits')).toEqual(['1 verse']);
        expect(text('.group-surfaces')).toEqual(['god']);
        expect(text('.result-card .hit-badge')).toEqual([]);
    });

    it('a main word that carries the number of a small one is listed without an original', async () => {
        open('up', 'DBY');
        await waitFor(() => expect(text('.lex-card')).toHaveLength(1));
        expect(text('.lex-strongs')).toEqual([]);
        expect(text('.untagged-label')).toEqual(['No reliable number']);
        expect(marks()).toEqual(['up']);
        cleanup();
        open('G1519', 'DBY');
        await waitFor(() => expect(count()).toBe('1 verse'));
        expect(marks()).toEqual([]);
    });

    it('the Library says what its numbers reach, and the record on the device is untouched', async () => {
        await translationLibrary.refresh();
        const meta = Object.fromEntries(libraryItems(translationLibrary.catalog, new Set()).map((i) => [i.id, i.meta]));
        expect(meta.DBY).toContain("Strong's by verse, word-aligned for most main words");
        expect(meta.KJV).toContain("Strong's, word-aligned ·");
        expect(await db.translations.get('DBY')).not.toHaveProperty('strongsTagging');
    });
});

describe('the KJV beside it', () => {
    it('counts, marks and groups as before', async () => {
        open('H776', 'KJV');
        await waitFor(() => expect(count()).toBe('1 occurrence in 1 verse'));
        expect(marks()).toEqual(['the earth']);
        expect(text('.strongs-note')).toEqual([]);
        cleanup();
        open('the', 'KJV');
        await waitFor(() => expect(text('.lex-strongs').sort()).toEqual(['H7225', 'H776', 'H8064']));
        expect(text('.group-hits')).toEqual(['1×', '1×', '1×']);
    });

    it('keeps its own counts when both are searched', async () => {
        open('H430', 'KJV,DBY');
        await waitFor(() => expect(count()).toBe('KJV: 1 occurrence in 1 verse · DBY: 1 verse'));
        cleanup();
        open('God', 'KJV,DBY');
        await waitFor(() => expect(text('.group-hits')).toEqual(['KJV 1× · DBY 1 verse']));
        await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'the' } });
        await waitFor(() => expect(text('.strongs-note')).toContain('The Strong\'s numbers in DBY can\'t show the original behind a small word like "the". Groups and counts come from KJV only.'));
        expect(new Set(text('.result-translation'))).not.toContain('DBY');
    });
});
