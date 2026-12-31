// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import type { LemmaGroup, Translation, VerseRecord } from '@codex-scriptura/core';
import type { LexiconMatch, LexiconSearchOptions } from '@codex-scriptura/db';

const db = vi.hoisted(() => ({
    strongsReach: vi.fn(async () => new Map()),
    searchLexicon: vi.fn(async (_q: string, _opts?: LexiconSearchOptions) => [] as LexiconMatch[]),
    getTranslations: vi.fn(async () => [] as unknown[]),
}));
const engine = vi.hoisted(() => ({
    searchWord: vi.fn(async () => []),
    searchWordByLemma: vi.fn(async () => ({ groups: [] as LemmaGroup[], totalHits: 0, totalVerses: 0, sharedHits: 0 })),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({ ...(await importOriginal<object>()), ...db }));
vi.mock('$lib/search/concordance', () => engine);
vi.mock('$lib/stores/datasetStatus.svelte', () => ({ datasetStatus: { installed: new Set<string>(), isInstalled: () => true, copyOf: () => 'v1' } }));

import WordStudyResults from './WordStudyResults.svelte';

const KJV = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: '', description: '', verseCount: 1, strongs: true, aligned: true } as Translation;
const found = (id: string, otherSpelling?: true): LexiconMatch =>
    ({ id, strongsNumber: id, language: 'hebrew', lemma: 'א', transliteration: id, gloss: 'x', ...(otherSpelling && { otherSpelling }) });

function show(query: string) {
    return render(WordStudyResults, { props: { query, testament: 'all', translations: ['KJV'], available: [KJV], includeVariants: false, seq: 1, onOpenOccurrences: () => {} } });
}
/** The lexicon list as read from top to bottom: each heading, and the Strong's numbers under it. */
const listed = (c: HTMLElement) => [...c.querySelectorAll('.extras-heading, .lex-card .lex-strongs')].map((el) => el.textContent?.trim());

beforeEach(() => { for (const f of Object.values(db)) f.mockClear(); });
afterEach(cleanup);

describe('Word Study keeps entries that are only a similar spelling apart (issue #565)', () => {
    it('lists them under a heading of their own, after the entries that match as typed', async () => {
        db.searchLexicon.mockResolvedValueOnce([found('H5121'), found('H5030', true)]);
        const { container } = show('navi');
        await waitFor(() => expect(listed(container)).toEqual(['From the lexicon', 'H5121', 'Similar spellings in the lexicon', 'H5030']));
        expect(db.searchLexicon.mock.calls[0][1]?.otherSpellings).toBe(true);
    });

    it('does not call them matches when nothing matches as typed', async () => {
        db.searchLexicon.mockResolvedValueOnce([found('H430', true)]);
        const { container } = show('elohim');
        await waitFor(() => expect(listed(container)).toEqual(['Similar spellings in the lexicon', 'H430']));
    });

    it('shows no such heading when every entry matches as typed', async () => {
        db.searchLexicon.mockResolvedValueOnce([found('G26'), found('G27')]);
        const { container } = show('agape');
        await waitFor(() => expect(listed(container)).toEqual(['From the lexicon', 'G26', 'G27']));
    });

    // [query, verse text]; the list is asked for unless the text uses the query as a word of its own
    it.each([
        ['took', 'And the LORD God took the man', false],
        ['Took', 'And the LORD God took the man', false],
        ['shalom', 'Then Gideon built an altar there unto the LORD, and called it Jehovah\u2013shalom', true],
        ['hesed', 'The son of Hesed, in Aruboth', true],
        ['tel', 'they told him', true],
    ])('%s in "%s": similar spellings offered %s', async (query, text, offered) => {
        const verse = { id: 'KJV.Gen.2.15', translationId: 'KJV', book: 'Gen', chapter: 2, verse: 15, osisId: 'Gen.2.15', text } as VerseRecord;
        engine.searchWordByLemma.mockResolvedValueOnce({ groups: [{ strongsId: 'H3947', entry: null, hitCount: 1, surfaces: [], results: [{ verse, matches: [], hitCount: 1 }] }], totalHits: 1, totalVerses: 1, sharedHits: 0 });
        show(query);
        await waitFor(() => expect(db.searchLexicon).toHaveBeenCalled());
        expect(db.searchLexicon.mock.calls[0][1]?.otherSpellings).toBe(offered);
    });

    it('shows eight of each, and an entry in both lists once', async () => {
        const typed = Array.from({ length: 12 }, (_, i) => found(`H${i + 1}`));
        db.searchLexicon.mockResolvedValueOnce([...typed, found('H2', true), found('H11', true), ...Array.from({ length: 9 }, (_, i) => found(`H${i + 101}`, true))]);
        const { container } = show('ki');
        await waitFor(() => expect(listed(container)).toEqual([
            'From the lexicon', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8',
            'Similar spellings in the lexicon', 'H11', 'H101', 'H102', 'H103', 'H104', 'H105', 'H106', 'H107',
        ]));
    });

    it('a list that arrives after the next search has begun does not replace it', async () => {
        let answer = (_: LexiconMatch[]) => {};
        db.searchLexicon.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        const { container, rerender } = show('navi');
        await waitFor(() => expect(db.searchLexicon).toHaveBeenCalledTimes(1));
        db.searchLexicon.mockResolvedValueOnce([found('H430', true)]);
        await rerender({ query: 'elohim', seq: 2 });
        await waitFor(() => expect(listed(container)).toEqual(['Similar spellings in the lexicon', 'H430']));
        answer([found('H5121'), found('H5030', true)]);
        await new Promise((r) => setTimeout(r, 20));
        expect(listed(container)).toEqual(['Similar spellings in the lexicon', 'H430']);
    });
});
