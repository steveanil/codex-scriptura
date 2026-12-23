// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import type { Translation, VerseRecord } from '@codex-scriptura/core';

const lexicon = vi.hoisted(() => ({
    getLexiconEntry: vi.fn(async (id: string) => ({ id, strongsNumber: id, language: 'hebrew', lemma: `lemma-${id}`, transliteration: `translit-${id}`, gloss: '', description: '' })),
}));
vi.mock('@codex-scriptura/db', async (importOriginal) => ({ ...(await importOriginal<object>()), getLexiconEntry: lexicon.getLexiconEntry }));

import DivergencePopover from './DivergencePopover.svelte';
import DivergenceMap from './DivergenceMap.svelte';
import type { PaneState } from '$lib/stores/splitPanes.svelte';
import type { Divergence } from '$lib/engines/divergence';

// A verse record installed before its translation's alignment was withdrawn
// still carries `align` until the corrected copy lands (issue #562)
const verse = (translationId: string, text: string, align?: string): VerseRecord =>
    ({ id: `${translationId}.Gen.1.1`, translationId, book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text, ...(align ? { align } : {}) }) as VerseRecord;
const kjv = verse('KJV', 'In the beginning God created the heaven', '[[17,20,"H430"],[29,39,"H8064"]]');
const asv = verse('ASV', 'In the beginning God created the heavens', '[[17,20,"H8064"],[29,40,"H8064"]]');
const pane = (translation: string, v: VerseRecord) => ({ translation, verses: [v] }) as unknown as PaneState;
const t = (id: string, extra: Partial<Translation> = {}) => ({ id, name: id, abbreviation: id, language: 'en', license: '', description: '', verseCount: 1, ...extra }) as Translation;
const translations = [t('KJV', { strongs: true, aligned: true }), t('ASV', { strongsWithdrawn: true })];
const divergence = new Map<string, Divergence>([['Gen.1.1', { verseId: 'Gen.1.1', severity: 'high', spans: { KJV: [[29, 39]], ASV: [[29, 40]] } }]]);

beforeEach(() => lexicon.getLexiconEntry.mockClear());
afterEach(cleanup);

describe('compare view hides withdrawn alignment (issue #562)', () => {
    const popover = (translation: string, start: number, end: number) => render(DivergencePopover, {
        props: { target: { osisId: 'Gen.1.1', verse: 1, start, end, translation, x: 10, y: 10 }, panes: [pane('KJV', kjv), pane('ASV', asv)], translations, divergence, onClose: () => {} },
    });

    it('the popover shows no original word for a translation that is not offered as aligned, even when its record still has spans', async () => {
        const { container } = popover('ASV', 29, 40);
        await new Promise((r) => setTimeout(r, 20));
        expect(container.ownerDocument.querySelector('.dv-popover-lex')).toBeNull();
        expect(lexicon.getLexiconEntry).not.toHaveBeenCalled();
    });

    it('the popover still shows it for an aligned translation', async () => {
        const { container } = popover('KJV', 29, 39);
        await waitFor(() => expect(container.ownerDocument.querySelector('.dv-popover-lex')?.textContent).toContain('lemma-H8064'));
    });

    it('the popover closes when an update replaces the text it was opened on, and stays when only the numbers went', async () => {
        const onClose = vi.fn();
        const props = { target: { osisId: 'Gen.1.1', verse: 1, start: 29, end: 40, translation: 'ASV', x: 10, y: 10 }, panes: [pane('KJV', kjv), pane('ASV', asv)], translations, divergence, onClose };
        const { rerender } = render(DivergencePopover, { props });
        await rerender({ ...props, panes: [pane('KJV', kjv), pane('ASV', verse('ASV', asv.text))] });
        expect(onClose).not.toHaveBeenCalled();
        await rerender({ ...props, panes: [pane('KJV', kjv), pane('ASV', verse('ASV', 'At the first, God made the heavens'))] });
        expect(onClose).toHaveBeenCalled();
    });

    it('the map shows no lemma headers when the lead is not offered as aligned, and shows them when it is', async () => {
        const withAsvLead = render(DivergenceMap, { props: { panes: [pane('ASV', asv), pane('KJV', kjv)], translations, divergence, onJump: () => {} } });
        await new Promise((r) => setTimeout(r, 20));
        expect(withAsvLead.container.querySelector('.dv-card')).not.toBeNull();
        expect(withAsvLead.container.querySelector('.dv-card-lex')).toBeNull();
        cleanup();
        const withKjvLead = render(DivergenceMap, { props: { panes: [pane('KJV', kjv), pane('ASV', asv)], translations, divergence, onJump: () => {} } });
        await waitFor(() => expect(withKjvLead.container.querySelector('.dv-card-lex')?.textContent).toContain('H8064'));
    });
});
