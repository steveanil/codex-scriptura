// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { db } from '@codex-scriptura/db';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: () => {} }));

import SearchPage from './+page.svelte';

// The real page over two records of the KJV as the pipeline writes them (issue #631): one English word, two originals.

const receipt = (id: string) => ({ id, version: 'v1', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1 });
const verses = [
    {
        id: 'KJV.Gen.24.18', translationId: 'KJV', book: 'Gen', chapter: 24, verse: 18, osisId: 'Gen.24.18',
        text: 'And she said, Drink, my lord: and she hasted, and let down her pitcher upon her hand, and gave him drink.',
        lemmas: 'H559 H8354 H113 H4116 H3381 H3537 H3027 H8248',
        align: '[[0,12,"H559"],[14,19,"H8354"],[21,28,"H113"],[30,44,"H4116"],[46,58,"H3381"],[59,70,"H3537"],[71,84,"H3027"],[86,104,"H8248"]]',
    },
    {
        id: 'KJV.Gen.8.16', translationId: 'KJV', book: 'Gen', chapter: 8, verse: 16, osisId: 'Gen.8.16',
        text: 'Go forth of the ark, thou, and thy wife, and thy sons, and thy sons’ wives with thee.',
        lemmas: 'H3318 H8392 H802 H1121 H853',
        align: '[[0,8,"H3318"],[9,19,"H8392"],[21,39,"H802"],[41,53,"H1121"],[55,68,"H1121"],[69,74,"H802"]]',
    },
];

beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await db.translations.put({ id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 2, strongs: true, aligned: true });
    await db.verses.bulkPut(verses);
    await db.strongsPostings.bulkPut(verses.flatMap((v) => v.lemmas.split(' ').map((strongsId) => ({ translationId: 'KJV', strongsId, osisIds: [v.osisId] }))));
    await db.datasets.bulkPut([receipt(translationDatasetId('KJV')), receipt(strongsIndexDatasetId('KJV'))]);
    datasetStatus.watch();
});
afterEach(cleanup);

/** Each card's text with its marks in brackets. */
const cards = (within: ParentNode = document) => [...within.querySelectorAll('.result-card .result-text')].map((p) =>
    [...p.childNodes].map((n) => (n.nodeName === 'MARK' ? `[${n.textContent}]` : n.textContent)).join(''));
const open = (q: string) => {
    window.history.replaceState(null, '', `/search?q=${encodeURIComponent(q)}&mode=concordance&translations=KJV`);
    render(SearchPage);
};

describe('a card marks the words that were found, not the others spelled the same', () => {
    it.each([
        ['H8354', 'And she said, [Drink], my lord: and she hasted, and let down her pitcher upon her hand, and gave him drink.'],
        ['H8248', 'And she said, Drink, my lord: and she hasted, and let down her pitcher upon her hand, [and gave him drink].'],
    ])('%s in Genesis 24:18', async (number, text) => {
        open(number);
        await waitFor(() => expect(cards()).toEqual([text]));
    });

    it('"drink" by its originals: each group marks its own', async () => {
        open('drink');
        await waitFor(() => expect(document.querySelectorAll('.lex-card')).toHaveLength(2));
        for (const toggle of document.querySelectorAll('.lex-toggle')) await fireEvent.click(toggle);
        const groups = Object.fromEntries([...document.querySelectorAll('.lex-card')].map((c) => [c.querySelector('.lex-strongs')!.textContent, cards(c)]));
        expect(groups).toEqual({
            H8354: ['And she said, [Drink], my lord: and she hasted, and let down her pitcher upon her hand, and gave him drink.'],
            H8248: ['And she said, Drink, my lord: and she hasted, and let down her pitcher upon her hand, and gave him [drink].'],
        });
    });

    it('marks words that end in an apostrophe', async () => {
        open('H1121');
        await waitFor(() => expect(cards()).toEqual(['Go forth of the ark, thou, and thy wife, [and thy sons], [and thy sons’] wives with thee.']));
    });

    it('marks nothing where no word of the verse carries the number', async () => {
        open('H853');
        await waitFor(() => expect(cards()).toEqual([verses[1].text]));
        expect(screen.queryByText(/No tagged occurrences/)).toBeNull();
    });
});
