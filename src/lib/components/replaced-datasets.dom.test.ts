// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { DatasetManifestEntry, Translation } from '@codex-scriptura/core';
import { toCommentaryEntry } from '@codex-scriptura/core';
import { clearTopicIndexCache, commentaryPlan, db, aggregatePlan, installDatasetStream, installTranslationDataset, lexiconPlan, singlePart, wholeTablePlan, type StreamInstallPlan } from '@codex-scriptura/db';
import { clearBookMatrixCache } from '$lib/engines/graph';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { PaneState } from '$lib/stores/splitPanes.svelte';

// A shared dataset is updated while a view that shows it is open (issue
// #440). The copy on the device keeps its receipt until the new one is in,
// so "is it installed" never changes; the view has to follow which copy it
// is. The components, the store and the database are real.

const { reads, counting } = vi.hoisted(() => {
    /** `hold` keeps the answers of one read back until the test lets them go. */
    const reads = { count: 0, hold: null as null | { read: string; until: Promise<void> } };
    /** The real module, with every call of these reads counted. */
    const counting = <T extends object>(real: T, names: string[]): T => ({
        ...real,
        ...Object.fromEntries(names.map((n) => [n, async (...a: unknown[]) => {
            reads.count++;
            const until = reads.hold?.read === n ? reads.hold.until : undefined;
            const answer = await (real as Record<string, (...a: unknown[]) => unknown>)[n](...a);
            await until;
            return answer;
        }])),
    });
    return { reads, counting };
});
vi.mock('@codex-scriptura/db', async (original) => counting(await original<typeof import('@codex-scriptura/db')>(), ['getEntitiesForChapter', 'getRelationshipsForPerson', 'getLexiconEntry', 'getCommentaryForChapter', 'searchTopics']));
vi.mock('$lib/engines/graph', async (original) => counting(await original<typeof import('$lib/engines/graph')>(), ['getBookCrossReferenceMatrix', 'getNeighborhood']));
vi.mock('$lib/engines/familyTree', async (original) => counting(await original<typeof import('$lib/engines/familyTree')>(), ['loadFamilyGraph']));
vi.mock('$lib/seed', () => ({ retryDataset: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn(), afterNavigate: () => {}, onNavigate: () => {} }));
vi.mock('$lib/data-manifest', async (original) => ({
    ...(await original<typeof import('$lib/data-manifest')>()),
    getDataManifest: async () => ({
        datasets: [{ id: 'commentary:mh', version: 'v1', contentHash: 'a'.repeat(64), recordCount: 1, files: ['c.json'], resourceId: 'mh', contentFormat: 'codex-commentary-markdown/1' }],
        resources: [{ id: 'mh', type: 'commentary', title: 'Matthew Henry', language: 'en', version: 'v1', license: { spdx: 'public-domain', name: 'Public domain' }, provenance: [{ sourceId: 's', name: 'S', url: 'https://example.org', license: 'public-domain' }] }],
    }),
}));

import ReaderPane from './ReaderPane.svelte';
import CommentaryPanel from './CommentaryPanel.svelte';
import GenealogyTreeModal from './GenealogyTreeModal.svelte';
import NeighborhoodGraph from './NeighborhoodGraph.svelte';
import TopicsResults from './search/TopicsResults.svelte';
import WordStudyResults from './search/WordStudyResults.svelte';
import GraphPage from '../../routes/graph/+page.svelte';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

let serial = 0;
/** Another tab installs: what this one keeps in memory is not cleared. */
let byAnotherTab = false;
/** An install the way the seeder does it; resolves once the status store has seen it. */
async function install<T>(id: string, plan: StreamInstallPlan<T>, records: T[]): Promise<void> {
    const version = (++serial).toString(16).padStart(12, '0');
    const entry: DatasetManifestEntry = { id, version, contentHash: version.padEnd(64, '0'), recordCount: records.length, files: ['x.json'], resourceId: 'x' };
    await installDatasetStream(entry, plan, singlePart(records));
    if (!byAnotherTab) {
        clearTopicIndexCache();
        clearBookMatrixCache();
    }
    await waitFor(() => expect(datasetStatus.copyOf(id)).toMatch(new RegExp(`^${version}:`)));
}

const KJV: Translation = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 1, strongs: true };
const person = (name: string) => ({ id: name, name, verseRefs: ['Gen.1.1'] }) as never;
const word = (gloss: string) => ({ id: 'G26', strongsNumber: 'G26', language: 'greek', lemma: 'agape', transliteration: 'agape', gloss, description: '' }) as never;
const parent = (child: string) => ({ id: child, personFrom: 'adam', personTo: child, type: 'father-of' }) as never;
const text = (sel: string) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const all = (sel: string) => [...document.querySelectorAll(sel)].map((e) => e.textContent!.trim());

let pane: PaneState | null = null;
async function openReader() {
    await installTranslationDataset({ id: 'translation:kjv', version: 'k1', contentHash: 'f'.repeat(64), recordCount: 1, files: ['k.json'], resourceId: 'kjv' }, KJV, [{ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'In the beginning' }]);
    pane = new PaneState();
    await pane.start({ translation: 'KJV', book: 'Gen', chapter: 1 });
    render(ReaderPane, { pane, highlightColors: [], showVerseNumbers: true, onSaveAnnotation: async () => {}, onDeleteAnnotations: async () => {}, onOpenAnnotationSidebar: () => {} });
}
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(name));
type View = { id: string; put: (copy: 'old' | 'new') => Promise<void>; show: () => unknown; shown: () => unknown; old: unknown; new: unknown; place?: { leave: () => Promise<unknown>; at: () => unknown } };
const VIEWS: Record<string, View> = {
    "the reader's people": {
        id: 'persons',
        put: (c) => install('persons', wholeTablePlan(db.persons), c === 'old' ? [person('Adam')] : [person('Adam'), person('Eve')]),
        show: openReader,
        shown: () => pane?.enrichment?.persons.map((p) => p.name), old: ['Adam'], new: ['Adam', 'Eve'],
        place: { leave: () => fireEvent.click(document.querySelector('.verse[data-verse="1"]')!), at: () => document.querySelector('.verse.selected') },
    },
    'the way to the family tree of a person who is open': {
        id: 'genealogy',
        put: (c) => install('genealogy', wholeTablePlan(db.relationships), c === 'old' ? [parent('cain')] : [parent('cain'), { ...(parent('eve') as object), type: 'spouse-of' } as never]),
        show: async () => {
            await install('persons', wholeTablePlan(db.persons), [person('eve')]);
            await install('places', wholeTablePlan(db.places), []);
            await install('events', wholeTablePlan(db.events), []);
            await openReader();
            pane!.rail.show({ id: 'entities', kind: 'entities', title: "Who's here" });
            for (const name of ['People', 'eve']) {
                await waitFor(() => expect(button(name)).toBeTruthy());
                await fireEvent.click(button(name)!);
            }
            await waitFor(() => expect(text('.study-rail')).toContain('Person'));
        },
        shown: () => !!button('Family tree'), old: false, new: true,
    },
    'the neighbourhood of a verse': {
        id: 'persons',
        put: (c) => install('persons', wholeTablePlan(db.persons), c === 'old' ? [person('Adam')] : [person('Adam'), person('Eve')]),
        show: () => render(NeighborhoodGraph, { seed: 'verse:Gen.1.1', onRecenter: () => {}, onOpenVerse: () => {}, onBack: () => {} }),
        shown: () => all('svg text').filter((t) => /Adam|Eve/.test(t)).sort(), old: ['Adam'], new: ['Adam', 'Eve'],
    },
    'a lexicon entry in Word Study': {
        id: 'lexicon-greek',
        put: (c) => install('lexicon-greek', lexiconPlan('greek'), [word(c === 'old' ? 'love' : 'charity')]),
        show: () => render(WordStudyResults, { query: 'G26', testament: 'all', translations: ['KJV'], available: [KJV], includeVariants: false, seq: 1, onOpenOccurrences: () => {} }),
        shown: () => text('.lex-gloss'), old: 'love', new: 'charity',
    },
    'the topics found': {
        id: 'naves-topics',
        put: (c) => install('naves-topics', wholeTablePlan(db.topics), [{ id: 'faith', name: 'Faith', refCount: c === 'old' ? 1 : 2, sections: [], seeAlso: [] }]),
        show: () => render(TopicsResults, { query: 'faith', seq: 1 }),
        shown: () => /(\d) ref/.exec(document.body.textContent!)?.[1], old: '1', new: '2',
        place: { leave: () => fireEvent.click([...document.querySelectorAll('button')].find((b) => b.textContent!.includes('Faith'))!), at: () => document.querySelector('.topic-detail') },
    },
    'the commentary of a chapter': {
        id: 'commentary:mh',
        put: (c) => install('commentary:mh', commentaryPlan('mh'), [toCommentaryEntry({ id: 'a', startRef: 'John.3.1', endRef: 'John.3.5', content: `> Nicodemus.\n\n**Henry.** ${c} words.` }, 'mh')]),
        show: () => render(CommentaryPanel, { bookId: 'John', chapter: 3 }),
        shown: () => /(old|new) words/.exec(text('.entry'))?.[1], old: 'old', new: 'new',
        place: { leave: async () => {}, at: () => document.querySelector('.entry') },
    },
    "the ring's links": {
        id: 'book-matrix',
        put: (c) => install('book-matrix', aggregatePlan('book-matrix'), c === 'old' ? [{ from: 'Exod', to: 'Gen', count: 5 }] : [{ from: 'Exod', to: 'Gen', count: 5 }, { from: 'Matt', to: 'Gen', count: 3 }]),
        show: () => render(GraphPage),
        shown: () => /(\d+) links?/.exec(text('.count'))?.[1], old: '1', new: '2',
    },
    'the family tree': {
        id: 'genealogy',
        put: (c) => install('genealogy', wholeTablePlan(db.relationships), c === 'old' ? [parent('cain')] : [parent('cain'), parent('seth')]),
        show: () => render(GenealogyTreeModal, { rootId: 'adam', onClose: () => {} }),
        shown: () => all('.card-name').length, old: 2, new: 3,
        place: { leave: () => fireEvent.input(document.querySelector('input[type="range"]')!, { target: { value: '3' } }), at: () => text('.gens-value') },
    },
};

beforeAll(() => { datasetStatus.watch(); datasetStatus.setPhase('done'); });
beforeEach(async () => { await Promise.all(db.tables.map((t) => t.clear())); });
afterEach(() => { cleanup(); pane?.dispose(); pane = null; reads.hold = null; byAnotherTab = false; });

describe.each(Object.entries(VIEWS))('%s', (_name, view) => {
    beforeEach(async () => {
        await view.put('old');
        await view.show();
        await waitFor(() => expect(view.shown()).toEqual(view.old));
    });

    it.each([['this tab', false], ['another tab', true]])('is the new one after an update by %s, without a move', async (_who, other) => {
        byAnotherTab = other;
        await view.put('new');
        await waitFor(() => expect(view.shown()).toEqual(view.new));
    });

    it('is not read again, and the reader keeps their place, when another dataset lands', async () => {
        await view.place?.leave();
        if (view.place) await waitFor(() => expect(view.place!.at()).toBeTruthy());
        const at = view.place?.at();
        const before = reads.count;
        await install('dictionary', wholeTablePlan(db.dictionary), [{ id: 'a', term: 'A', definition: 'Alpha' } as never]);
        await new Promise((r) => setTimeout(r, 30));
        expect(reads.count).toBe(before);
        expect(view.place?.at()).toBe(at);
    });
});

it('a look at the old genealogy that ends after the one at the new does not take the way to the family tree away', async () => {
    const view = VIEWS['the way to the family tree of a person who is open'];
    await view.put('old');
    let letGo!: () => void;
    reads.hold = { read: 'getRelationshipsForPerson', until: new Promise((r) => { letGo = r; }) };
    await view.show();
    reads.hold = null;
    await view.put('new');
    await waitFor(() => expect(view.shown()).toBe(true));
    letGo();
    await new Promise((r) => setTimeout(r, 30));
    expect(view.shown()).toBe(true);
});
