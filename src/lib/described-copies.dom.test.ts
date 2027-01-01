// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import type { DatasetManifest, DatasetManifestEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { db, describeInstalled, syncResourceCatalog } from '@codex-scriptura/db';
import CommentaryPanel from './components/CommentaryPanel.svelte';
import CreditsSection from './components/settings/CreditsSection.svelte';
import { resetDataManifest } from './data-manifest';
import { libraryItems } from './library';
import { installTranslation, removeTranslation, retryDataset, seedCritical, seedEnhancements } from './seed';
import { datasetStatus } from './stores/datasetStatus.svelte';
import { seedStatus } from './stores/seedStatus.svelte';
import { translationLibrary } from './stores/translationLibrary.svelte';
import { sourceCredits } from './utils/entityFacts';

// What Credits, the commentary panel and the Library say of a text is what
// was said of the copy on the device, whatever became of its update (issue
// #634). Read off the screen, with the real installer and database; only the
// server is a stand-in.

type Edition = 'first' | 'second';
const TERMS = { first: 'Public domain', second: 'CC BY 4.0' };
const resource = (id: string, type: ResourceDescriptor['type'], title: string, edition: Edition, terms = TERMS[edition]): ResourceDescriptor => ({
    id, type, title: `${title}, ${edition} edition`, version: `${id}-${edition}`,
    license: { spdx: 'public-domain', name: terms },
    provenance: [{ sourceId: `${id}-source`, name: `${title} source of the ${edition} edition`, url: `https://example.org/${id}`, license: 'public-domain', accepted: '2026-07-22', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});

const CATENA = 'commentary:catena-aurea';
/** One deploy: two translations, one with an index, cross-references with a matrix, a resource of two datasets, one of one, and a commentary. Index and matrix are the same in both editions. Its files keep their names, as the published ones do. */
function deployOf(edition: Edition): { manifest: DatasetManifest; files: Record<string, unknown> } {
    const files: Record<string, unknown> = {
        'kjv.json': [{ translation: 'KJV', osisId: 'John.1.1', book: 'John', chapter: 1, verse: 1, text: `In the beginning, ${edition}` }],
        'asv.json': [{ translation: 'ASV', osisId: 'John.1.1', book: 'John', chapter: 1, verse: 1, text: `In the beginning, ${edition}` }],
        'kjv-index.json': [{ strongsId: 'G3056', osisIds: ['John.1.1'] }],
        'places.json': [{ id: 'p', name: edition }],
        'events.json': [{ id: 'e', name: edition }],
        'dictionary.json': [{ id: 'd', term: edition }],
        'links.json': [{ id: 'x', sourceVerse: 'Gen.1.1', targetVerse: 'John.1.1', votes: edition === 'first' ? 1 : 2 }],
        'matrix.json': [{ from: 'John', to: 'Gen', count: 1 }],
        'catena.json': [{ id: 'john-1-1', startRef: 'John.1.1', endRef: 'John.1.2', content: `> In the beginning.\n\n**Chrysostom.** As the ${edition} edition has it.` }],
    };
    const entry = (id: string, resourceId: string, file: string, rest: Partial<DatasetManifestEntry> = {}): DatasetManifestEntry => {
        const sha = createHash('sha256').update(JSON.stringify(files[file])).digest('hex');
        return { id, version: sha.slice(0, 12), contentHash: sha, recordCount: 1, files: [file], fileHashes: [sha], resourceId, ...rest };
    };
    const kjv = entry('translation:kjv', 'kjv', 'kjv.json');
    const links = entry('cross-references', 'cross-references', 'links.json');
    const translation = (id: string, name: string, more: object = {}) => ({ translation: { ...more, id, name: `${name}, ${edition} edition`, abbreviation: id, language: 'en', license: TERMS[edition], description: '' } });
    return {
        files,
        manifest: {
            format: 2,
            resources: [
                resource('kjv', 'translation', 'King James Version', edition), resource('asv', 'translation', 'American Standard Version', edition),
                resource('theographic', 'entities', 'Theographic', edition), resource('eastons', 'dictionary', "Easton's", edition), resource('cross-references', 'cross-references', 'Cross-references', edition), resource('catena-aurea', 'commentary', 'Catena Aurea', edition),
            ],
            datasets: [
                { ...kjv, ...translation('KJV', 'King James Version', { strongs: true, strongsTagging: 'word' }) }, entry('strongs-index:kjv', 'kjv', 'kjv-index.json', { derivedFrom: { id: kjv.id, contentHash: kjv.contentHash } }),
                entry('translation:asv', 'asv', 'asv.json', translation('ASV', 'American Standard Version')),
                entry('places', 'theographic', 'places.json'), entry('events', 'theographic', 'events.json'), entry('dictionary', 'eastons', 'dictionary.json'),
                links, entry('book-matrix', 'cross-references', 'matrix.json', { derivedFrom: { id: links.id, contentHash: links.contentHash } }),
                entry(CATENA, 'catena-aurea', 'catena.json', { contentFormat: 'codex-commentary-markdown/1' }),
            ],
        },
    };
}

let live = deployOf('first');
/** What the server does with a file instead of handing it out; `*` is for all of them. */
let faults: Record<string, 'gone' | 'cut' | 'another'> = {};
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    const fault = faults[name] ?? faults['*'];
    if (fault === 'gone') throw new TypeError('Failed to fetch');
    const body = JSON.stringify(name === 'manifest.json' ? live.manifest : live.files[name]);
    return new Response(fault === 'cut' ? body.slice(0, 20) : fault === 'another' ? ` ${body}` : body, { status: 200 });
});

/** The app is started on this device, and its run has come to an end. */
async function start(how: typeof faults = {}): Promise<void> {
    cleanup();
    faults = how;
    resetDataManifest();
    seedStatus.failures.length = 0;
    datasetStatus.plan([]);
    datasetStatus.setResourceCatalogStale(false);
    await seedCritical();
    await seedEnhancements();
}
const offline = { '*': 'gone' } as const;

/** The credits on screen: "title | licence | source | Installed". */
async function credits(): Promise<string[]> {
    const { container, unmount } = render(CreditsSection);
    await vi.waitFor(() => expect(container.querySelector('.item') ?? container.querySelector('.muted:not(:empty)')?.textContent?.startsWith('Nothing')).toBeTruthy());
    const said = [...container.querySelectorAll('.item')].map((i) => [i.querySelector('.t'), i.querySelector('.license'), i.querySelector('.src-line a'), i.querySelector('.installed')].map((el) => el?.textContent?.trim() ?? '-').join(' | '));
    unmount();
    return said;
}
const line = (title: string, edition: Edition, installed = 'Installed') => `${title}, ${edition} edition | ${TERMS[edition]} | ${title} source of the ${edition} edition | ${installed}`;
const TITLES = ['American Standard Version', 'King James Version', 'Catena Aurea', 'Cross-references', "Easton's", 'Theographic'];
const all = (edition: Edition, but: Record<string, string[]> = {}) => TITLES.flatMap((t) => but[t] ?? [line(t, edition)]);

/** Title, licence and text of the commentary, as its panel shows them. */
async function panel(): Promise<string[]> {
    const { container, unmount } = render(CommentaryPanel, { bookId: 'John', chapter: 1 });
    await vi.waitFor(() => expect(container.querySelector('.entry')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 20));
    const text = /(first|second) edition/.exec(container.querySelector('.entry')!.textContent!)![1];
    await fireEvent.click(container.querySelector('.passage-ref')!);
    await vi.waitFor(() => expect(container.querySelector('.resource h3')).not.toBeNull());
    const said = [container.querySelector('.resource h3')!.textContent!, /Public domain|CC BY 4\.0/.exec(container.querySelector('.about')!.textContent!)![0], text];
    unmount();
    return said;
}
const library = async () => {
    await translationLibrary.refresh();
    return libraryItems(translationLibrary.catalog, translationLibrary.installedIds, translationLibrary.resources).map((i) => `${i.title} | ${i.meta}`);
};
const held = async () => Object.fromEntries([(await db.verses.get('KJV.John.1.1'))?.text, ...(await db.places.toArray()).map((p) => p.name), ...(await db.events.toArray()).map((e) => e.name)].map((t, i) => [['KJV', 'places', 'events'][i], t]));

/** Nothing can be written while `work` is going on. */
async function onAFullDisk(work: () => Promise<void>): Promise<void> {
    const full = () => Promise.reject(new DOMException('The disk is full', 'QuotaExceededError'));
    const tables = db.tables.map((t) => (db as unknown as Record<string, typeof db.datasets>)[t.name]);
    const writes = tables.flatMap((t) => (['put', 'bulkPut', 'update'] as const).map((how) => vi.spyOn(t, how).mockImplementation(full as never)));
    await work();
    writes.forEach((w) => w.mockRestore());
}

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.kv.put({ id: 'wantedTranslations', value: ['KJV', 'ASV'] });
    live = deployOf('first');
    await start();
    expect(await credits()).toEqual(all('first'));
    live = deployOf('second');
});
afterEach(cleanup);
afterAll(() => { vi.unstubAllGlobals(); });

describe('after an update that did not arrive', () => {
    it.each<[string, 'gone' | 'cut' | 'another']>([['the network failed', 'gone'], ['a file was cut short', 'cut'], ['a file was not the one the manifest names', 'another']])('because %s, every copy keeps its own description, also after a restart with no network', async (_why, fault) => {
        const names = Object.keys(live.files);
        await start(Object.fromEntries(names.map((n) => [n, fault])));
        expect(await held()).toEqual({ KJV: 'In the beginning, first', places: 'first', events: 'first' });
        expect(await credits()).toEqual(all('first'));
        expect(await panel()).toEqual(['Catena Aurea, first edition', 'Public domain', 'first']);
        expect(await library()).toEqual(['ASV - American Standard Version, first edition | Translation · Strong\'s numbers withdrawn as unreliable · Public domain', 'KJV - King James Version, first edition | Translation · Strong\'s · Public domain']);

        await start(offline);
        expect(await credits()).toEqual(all('first'));
        expect(await panel()).toEqual(['Catena Aurea, first edition', 'Public domain', 'first']);

        await start();
        expect(await credits()).toEqual(all('second'));
        expect(await panel()).toEqual(['Catena Aurea, second edition', 'CC BY 4.0', 'second']);
        expect(await library()).toEqual(['ASV - American Standard Version, second edition | Translation · Strong\'s numbers withdrawn as unreliable · CC BY 4.0', 'KJV - King James Version, second edition | Translation · Strong\'s · CC BY 4.0']);
    });

    it('because the disk is full, for the texts and for the catalog', async () => {
        await onAFullDisk(start);
        expect(await held()).toEqual({ KJV: 'In the beginning, first', places: 'first', events: 'first' });
        expect(await credits()).toEqual(all('first'));
        await start(offline);
        expect(await credits()).toEqual(all('first'));
        expect(await panel()).toEqual(['Catena Aurea, first edition', 'Public domain', 'first']);
    });

    it('only in part: what came is described anew, and both versions of a resource that is now half of each are credited', async () => {
        await start({ 'kjv.json': 'gone', 'events.json': 'gone', 'catena.json': 'gone' });
        expect(await held()).toEqual({ KJV: 'In the beginning, first', places: 'second', events: 'first' });
        const expected = all('second', {
            'King James Version': [line('King James Version', 'first')],
            'Catena Aurea': [line('Catena Aurea', 'first')],
            Theographic: [line('Theographic', 'first', 'Installed in part'), line('Theographic', 'second', 'Installed in part')],
        });
        expect(await credits()).toEqual(expected);
        await start(offline);
        expect(await credits()).toEqual(expected);

        faults = {};
        await retryDataset('events');
        expect((await credits()).filter((c) => c.startsWith('Theographic'))).toEqual([line('Theographic', 'second')]);
    });
});

describe('a description that changed while the text did not', () => {
    it('arrives without a download, in Credits, in the panel and in the Library', async () => {
        live = deployOf('first');
        for (const r of live.manifest.resources) r.license.name = 'CC BY 4.0';
        for (const d of live.manifest.datasets) if (d.translation) d.translation.license = 'CC BY 4.0';
        fakeFetch.mockClear();
        await start();
        expect(fakeFetch.mock.calls.map(([url]) => String(url))).toEqual(['/data/manifest.json']);
        expect((await credits()).map((c) => c.split(' | ')[1])).toEqual(TITLES.map(() => 'CC BY 4.0'));
        expect(await panel()).toEqual(['Catena Aurea, first edition', 'CC BY 4.0', 'first']);
        expect((await library()).every((l) => l.endsWith('CC BY 4.0'))).toBe(true);
        await start(offline);
        expect((await credits()).map((c) => c.split(' | ')[1])).toEqual(TITLES.map(() => 'CC BY 4.0'));
    });
});

describe('a correction that has arrived', () => {
    it('is not taken back by a download in a tab that still holds the manifest from before it', async () => {
        const plain = deployOf('first'), corrected = deployOf('first');
        for (const r of corrected.manifest.resources) r.license.name = 'CC BY 4.0';
        live = corrected;
        await start();
        await removeTranslation('ASV');
        live = plain;
        resetDataManifest();
        await installTranslation('ASV');
        expect((await credits()).map((c) => c.split(' | ')[1])).toEqual(TITLES.map((t) => (t === 'American Standard Version' ? 'Public domain' : 'CC BY 4.0')));
    });

    it('is not taken back by a run from before it that ends later, in another tab', async () => {
        const corrected = deployOf('first').manifest;
        for (const r of corrected.resources) r.license.name = 'CC BY 4.0';
        // This tab's run has the older manifest and is held up at the one file the device lacks
        live = deployOf('first');
        await db.datasets.delete('dictionary');
        await db.dictionary.clear();
        let arrives!: () => void, asked!: () => void;
        const file = new Promise<void>((done) => { arrives = done; }), waiting = new Promise<void>((done) => { asked = done; });
        const answer = fakeFetch.getMockImplementation()!;
        fakeFetch.mockImplementation(async (input) => {
            if (String(input).endsWith('dictionary.json')) { asked(); await file; }
            return answer(input);
        });
        resetDataManifest();
        const run = seedEnhancements();
        await waiting;
        // The other tab started later: what its run writes first, and then last
        await syncResourceCatalog(corrected);
        arrives();
        await run;
        fakeFetch.mockImplementation(answer);
        const licences = async () => Object.fromEntries((await credits()).map((c) => [c.split(',')[0], c.split(' | ')[1]]));
        expect(await licences()).toEqual({ ...Object.fromEntries(TITLES.map((t) => [t, 'CC BY 4.0'])), "Easton's": 'Public domain' });
        await describeInstalled(corrected, true);
        expect(await licences()).toEqual(Object.fromEntries(TITLES.map((t) => [t, 'CC BY 4.0'])));
    });
});

describe('the sources an open page names for a person or a place', () => {
    const named = () => translationLibrary.resources.get('theographic')?.title;
    it('change with the data, and not before it', async () => {
        await translationLibrary.refresh();
        await start({ 'places.json': 'gone', 'events.json': 'gone' });
        await translationLibrary.refresh();
        expect(named()).toBe('Theographic, first edition');
        faults = {};
        await retryDataset('places');
        await retryDataset('events');
        await vi.waitFor(() => expect(named()).toBe('Theographic, second edition'));
    });

    it('are those of both versions while a resource is held in parts of two', async () => {
        const next = live.manifest.resources.find((r) => r.id === 'theographic')!;
        next.provenance.push({ ...next.provenance[0], sourceId: 'dates', name: 'A table of dates that only the second edition has' });
        await start({ 'places.json': 'gone' });
        expect(await held()).toMatchObject({ places: 'first', events: 'second' });
        await translationLibrary.refresh();
        const credited = (sourceId: string, field: string) => sourceCredits([{ sourceId, fields: [field] }], translationLibrary.resources, false).map((c) => c.name);
        expect(credited('dates', 'date')).toEqual(['A table of dates that only the second edition has']);
        expect(credited('theographic-source', 'verseRefs')).toHaveLength(1);
    });
});

describe('one text of another deploy, installed by hand', () => {
    it('is described as what it is, and a removed one as what the library offers', async () => {
        live = deployOf('first');
        await removeTranslation('ASV');
        expect(await credits()).toEqual(all('first', { 'American Standard Version': [line('American Standard Version', 'first', '-')] }));
        live = deployOf('second');
        await installTranslation('ASV');
        expect(await credits()).toEqual(all('first', { 'American Standard Version': [line('American Standard Version', 'second')] }));
    });

    it('a removed text whose update had failed is offered under the name and licence of the one that would be downloaded', async () => {
        await start({ 'asv.json': 'gone' });
        expect((await library())[0]).toContain('American Standard Version, first edition');
        await removeTranslation('ASV');
        expect((await library())[0]).toBe('ASV - American Standard Version, second edition | Translation · Strong\'s numbers withdrawn as unreliable · CC BY 4.0');
    });
});

describe('a device from v0.4.3, whose receipts say nothing of a resource', () => {
    /** The credits on screen that say they are not the copy's own: "title | Installed". */
    const borrowed = async () => {
        const { container, unmount } = render(CreditsSection);
        await vi.waitFor(() => expect(container.querySelector('.item')).not.toBeNull());
        const items = [...container.querySelectorAll('.item')].filter((i) => i.querySelector('.copy')?.textContent?.includes('came without a description of its own'));
        const said = items.map((i) => [i.querySelector('.t')!.textContent, i.querySelector('.installed')?.textContent, i.querySelector('.version, .fixed')?.textContent ?? 'no version'].join(' | '));
        const silent = [...container.querySelectorAll('.item')].filter((i) => i.querySelector('.installed') && i.querySelectorAll('.source').length === 0);
        expect(silent).toEqual([]);
        unmount();
        return said;
    };
    const before = ['American Standard Version', 'King James Version', 'Cross-references', "Easton's Bible Dictionary", 'Theographic Bible Metadata'].map((t) => `${t} | Installed | no version`);

    beforeEach(async () => {
        await db.resources.clear();
        await db.datasets.delete(CATENA);
        await db.commentaryEntries.clear();
        await db.datasets.toCollection().modify((d) => { delete d.resource; delete d.resourceId; });
    });

    it('credits what it holds though the manifest never came, in the words of the app', async () => {
        await start(offline);
        expect(await borrowed()).toEqual(before);
        // No manifest has said which version of the rest there is to install
        const { container } = render(CreditsSection);
        await vi.waitFor(() => expect(container.querySelector('.item')).not.toBeNull());
        expect([...container.querySelectorAll('.version')].map((v) => v.textContent)).toEqual([]);
    });

    it('credits it on a full disk, where nothing that came could be stored', async () => {
        await onAFullDisk(start);
        expect(await held()).toEqual({ KJV: 'In the beginning, first', places: 'first', events: 'first' });
        expect(await borrowed()).toEqual(before);
        await start(offline);
        expect(await borrowed()).toEqual(before);
    });

    it('has everything described after a clean update', async () => {
        await start();
        expect(await borrowed()).toEqual([]);
        expect(await credits()).toEqual(all('second'));
    });

    it('says of a text whose update failed that these are not its own words, and the Library keeps the name it came with', async () => {
        await start({ 'kjv.json': 'gone' });
        expect(await borrowed()).toEqual(['King James Version, second edition | Installed | no version']);
        expect(await credits()).toEqual(all('second'));
        expect((await library())[1]).toContain('KJV - King James Version, first edition');
        await start(offline);
        expect(await borrowed()).toEqual(['King James Version, second edition | Installed | no version']);
        await start();
        expect(await borrowed()).toEqual([]);
        expect((await library())[1]).toContain('KJV - King James Version, second edition');
    });
});
