// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import type { ConcordanceSearchResult, Translation, VerseRecord } from '@codex-scriptura/core';

const db = vi.hoisted(() => ({
    strongsSearch: vi.fn(async (_tid: string, _id: string) => [] as unknown[]),
    strongsReach: vi.fn(async () => new Map()),
    getLexiconEntry: vi.fn(async () => undefined),
    searchLexicon: vi.fn(async () => []),
    getTranslations: vi.fn(async () => [] as unknown[]),
}));
const engine = vi.hoisted(() => ({
    searchWord: vi.fn(async (_tid: string) => [] as unknown[]),
    searchWordByLemma: vi.fn(async () => ({ groups: [], totalHits: 0, totalVerses: 0, sharedHits: 0 })),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({ ...(await importOriginal<object>()), ...db }));
vi.mock('$lib/search/concordance', () => engine);
vi.mock('$lib/stores/datasetStatus.svelte', () => ({ datasetStatus: { installed: new Set<string>(), isInstalled: () => true, copyOf: () => 'v1' } }));

import WordStudyResults from './WordStudyResults.svelte';

const t = (id: string, extra: Partial<Translation> = {}) => ({ id, name: id, abbreviation: id, language: 'en', license: '', description: '', verseCount: 1, ...extra }) as Translation;
const KJV = t('KJV', { strongs: true, aligned: true });
const DBY = t('DBY', { strongs: true, aligned: true });
const WEB = t('WEB', { strongs: true });
const ASV = t('ASV', { strongsWithdrawn: true });
const YLT = t('YLT');
const hit = (translationId: string): ConcordanceSearchResult => ({
    verse: { id: `${translationId}.Gen.1.1`, translationId, book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'In the beginning God' } as VerseRecord,
    matches: [{ surface: 'god', count: 1 }],
    ranges: [[17, 20]],
    hitCount: 1,
});

function show(query: string, translations: string[], available: Translation[]) {
    return render(WordStudyResults, { props: { query, testament: 'all', translations, available, includeVariants: false, seq: 1, onOpenOccurrences: () => {} } });
}
const note = (c: HTMLElement) => c.querySelector('.strongs-note')?.textContent ?? null;

beforeEach(() => {
    for (const f of [...Object.values(db), ...Object.values(engine)]) f.mockClear();
    db.strongsSearch.mockImplementation(async (tid: string) => [hit(tid)]);
});
afterEach(cleanup);

describe("Word Study names every selected translation it cannot answer from (issue #562)", () => {
    it("a Strong's number over KJV and ASV searches KJV and says why ASV is left out", async () => {
        const { container } = show('H430', ['KJV', 'ASV'], [KJV, ASV, WEB]);
        await waitFor(() => expect(note(container)).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. Showing KJV only."));
        expect(db.strongsSearch.mock.calls.map((c) => c[0])).toEqual(['KJV']);
    });

    it("a Strong's number over KJV and YLT says YLT has none, without calling it withdrawn", async () => {
        const { container } = show('H430', ['KJV', 'YLT'], [KJV, YLT]);
        await waitFor(() => expect(note(container)).toBe("YLT has no Strong's numbers. Showing KJV only."));
    });

    it("a Strong's number over ASV alone falls back to the installed tagged translations and says so", async () => {
        const { container } = show('H430', ['ASV'], [KJV, ASV, WEB]);
        await waitFor(() => expect(note(container)).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. Showing KJV and WEB instead."));
        expect(db.strongsSearch.mock.calls.map((c) => c[0]).sort()).toEqual(['KJV', 'WEB']);
    });

    it("with no tagged translation installed it names the ones to download", async () => {
        db.getTranslations.mockResolvedValueOnce([KJV, ASV, WEB, DBY, YLT]);
        const { container } = show('H430', ['ASV'], [ASV, YLT]);
        await waitFor(() => expect(note(container)).toBe(
            "Strong's numbers for ASV are withdrawn because they were found unreliable. None of your installed translations has Strong's numbers. Download KJV, WEB or DBY in Settings > Library to search by Strong's number.",
        ));
        expect(db.strongsSearch).not.toHaveBeenCalled();
    });

    it('an English word over KJV and ASV is grouped from KJV only, and the note says why', async () => {
        const { container } = show('God', ['KJV', 'ASV'], [KJV, ASV]);
        await waitFor(() => expect(note(container)).toBe("Word-level Strong's tags for ASV are withdrawn because they were found unreliable. Groups and counts come from KJV only."));
        expect(engine.searchWordByLemma.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['KJV']);
    });

    it('an English word over ASV alone is a plain list of ASV, with the aligned translations offered', async () => {
        engine.searchWord.mockResolvedValueOnce([hit('ASV')]);
        const { container } = show('God', ['ASV'], [KJV, DBY, ASV]);
        await waitFor(() => expect(note(container)).toBe("Word-level Strong's tags for ASV are withdrawn because they were found unreliable. This is a plain list. Add KJV or DBY to group occurrences by original word."));
        expect(engine.searchWordByLemma).not.toHaveBeenCalled();
        expect(engine.searchWord.mock.calls.map((c) => c[0])).toEqual(['ASV']);
    });
});
