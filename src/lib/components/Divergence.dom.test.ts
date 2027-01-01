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

describe('compare view and a word whose article shares its span', () => {
    // Acts 8:3 and Genesis 1:1 as the KJV has them: the article G3588 and the object marker H853 stand before the word's own number
    const text = 'he made havock of the church';
    const acts = verse('KJV', text, '[[0,14,"G3075"],[15,28,"G3588 G1577"]]');
    const lex = () => document.querySelector('.dv-popover-lex');
    const open = (v: VerseRecord, start: number, end: number) => render(DivergencePopover, {
        props: { target: { osisId: 'Gen.1.1', verse: 1, start, end, translation: 'KJV', x: 10, y: 10 }, panes: [pane('KJV', v), pane('ASV', asv)], translations, divergence, onClose: () => {} },
    });

    it('the popover names the word, not the article or the object marker beside it', async () => {
        open(acts, 22, 28);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-G1577'));
        cleanup();
        open(verse('KJV', 'God created the heaven', '[[0,3,"H430"],[4,11,"H853 H1254"],[12,22,"H8064"]]'), 4, 11);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-H1254'));
    });

    it('the popover still names the article for "the"', async () => {
        open(acts, 18, 21);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-G3588'));
    });

    it('the popover names no original for a small word whose main word was not clicked (issue #630)', async () => {
        // Proverbs 10:26
        const sluggard = verse('KJV', 'the sluggard to them that send him', '[[0,12,"H6102"],[13,30,"H7971"]]');
        open(sluggard, 26, 30);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-H7971'));
        cleanup();
        open(sluggard, 16, 25);
        await new Promise((r) => setTimeout(r, 50));
        expect(lex()).toBeNull();
        expect(document.querySelector('.dv-popover-word')?.textContent).toBe('"them that"');
        expect(document.querySelectorAll('.dv-render')).toHaveLength(2);
    });

    it('the map names the word as well', async () => {
        const spans = new Map([['Gen.1.1', { verseId: 'Gen.1.1', severity: 'high', spans: { KJV: [[22, 28]] } }]]) as Map<string, Divergence>;
        const { container } = render(DivergenceMap, { props: { panes: [pane('KJV', acts), pane('ASV', asv)], translations, divergence: spans, onJump: () => {} } });
        await waitFor(() => expect(container.querySelector('.dv-lex-strongs')?.textContent).toBe('G1577'));
    });
});

describe('compare view and a translation tagged per word type (issue #576)', () => {
    // "the" and "and" carry a neighbour's number, as in eBible's DBY
    const dby = verse('DBY', 'In the beginning God created the heavens and the earth', '[[0,2,"H430"],[3,6,"H776"],[7,16,"H7225"],[17,20,"H430"],[21,28,"H1254"],[29,32,"H776"],[33,40,"H8064"],[41,44,"H430"],[45,48,"H776"],[49,54,"H776"]]');
    const available = [...translations, t('DBY', { strongs: true, aligned: true, strongsTagging: 'word-type' })];
    const lex = () => document.querySelector('.dv-popover-lex');
    const open = (start: number, end: number) => render(DivergencePopover, {
        props: { target: { osisId: 'Gen.1.1', verse: 1, start, end, translation: 'DBY', x: 10, y: 10 }, panes: [pane('DBY', dby), pane('KJV', kjv)], translations: available, divergence, onClose: () => {} },
    });

    it('the popover credits a main word, and the main word of a phrase', async () => {
        open(33, 40);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-H8064'));
        cleanup();
        open(41, 54);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-H776'));
        expect(lexicon.getLexiconEntry.mock.calls.map((c) => c[0])).toEqual(['H8064', 'H776']);
    });

    it('the popover shows no original word for a small word', async () => {
        open(41, 44);
        await new Promise((r) => setTimeout(r, 20));
        expect(lex()).toBeNull();
        expect(lexicon.getLexiconEntry).not.toHaveBeenCalled();
    });

    it('"up" is not shown as the rendering of "into", in the popover or on the map', async () => {
        // Acts 8:3 as the DBY has it
        const text = 'and women delivered them up to prison';
        const acts = verse('DBY', text, '[[0,3,"G2532"],[4,9,"G1135"],[10,19,"G3860"],[20,24,"G3860"],[25,27,"G1519"],[28,30,"G1519"],[31,37,"G5438"]]');
        const panes = [pane('DBY', acts), pane('KJV', kjv)];
        const at = (start: number, end: number) => render(DivergencePopover, {
            props: { target: { osisId: 'Gen.1.1', verse: 1, start, end, translation: 'DBY', x: 10, y: 10 }, panes, translations: available, divergence, onClose: () => {} },
        });
        at(25, 27);
        await new Promise((r) => setTimeout(r, 20));
        expect(lex()?.textContent ?? null).toBeNull();
        cleanup();
        const map = render(DivergenceMap, { props: { panes, translations: available, divergence: new Map([['Gen.1.1', { verseId: 'Gen.1.1', severity: 'high', spans: { DBY: [[25, 27]] } }]]) as Map<string, Divergence>, onJump: () => {} } });
        await new Promise((r) => setTimeout(r, 20));
        expect(map.container.querySelector('.dv-card')).not.toBeNull();
        expect(map.container.querySelector('.dv-lex-strongs')).toBeNull();
        expect(lexicon.getLexiconEntry).not.toHaveBeenCalled();
        cleanup();
        // The phrase is still credited to its main word
        at(20, 37);
        await waitFor(() => expect(lex()?.textContent).toContain('lemma-G5438'));
    });

    it('the map passes over a small word to the main word beside it, and stays silent without one', async () => {
        const map = (span: [number, number]) => render(DivergenceMap, { props: { panes: [pane('DBY', dby), pane('KJV', kjv)], translations: available, divergence: new Map([['Gen.1.1', { verseId: 'Gen.1.1', severity: 'high', spans: { DBY: [span], KJV: [[29, 39]] } }]]) as Map<string, Divergence>, onJump: () => {} } });
        const credited = map([41, 54]);
        await waitFor(() => expect(credited.container.querySelector('.dv-lex-strongs')?.textContent).toBe('H776'));
        cleanup();
        lexicon.getLexiconEntry.mockClear();
        const silent = map([41, 48]);
        await new Promise((r) => setTimeout(r, 20));
        expect(silent.container.querySelector('.dv-card')).not.toBeNull();
        expect(silent.container.querySelector('.dv-card-lex')).toBeNull();
        expect(lexicon.getLexiconEntry).not.toHaveBeenCalled();
    });
});
