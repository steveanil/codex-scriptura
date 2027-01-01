import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, RawVerse, ResourceDescriptor } from '@codex-scriptura/core';
import { webLocks } from '../../tests/stubs/web-locks';

// Two tabs of the app at the same dataset (issue #445). A tab here is its own
// copy of every module, over one database and one set of Web Locks: Node's own
// from version 24 on, a stand-in before.

const resource = (id: string, type: ResourceDescriptor['type']): ResourceDescriptor => ({
    id, type, title: id, version: `${id}-r1`,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});
const identity = { version: 'a1'.padEnd(12, '0'), contentHash: 'a1'.padEnd(64, '0') };
const verse = (id: string): RawVerse => ({ translation: id, osisId: 'Gen.1.1', book: 'Gen', chapter: 1, verse: 1, text: id });
const PARTS = [1, 2, 3].map((n) => `cross-references-part${n}.json`);
const translation = (id: string): DatasetManifestEntry => ({ id: `translation:${id.toLowerCase()}`, ...identity, recordCount: 1, files: [`${id.toLowerCase()}.json`], resourceId: id.toLowerCase(), translation: { id, name: id, abbreviation: id, language: 'en', license: 'PD', description: '' } });
const manifest: DatasetManifest = {
    format: 2,
    resources: [resource('kjv', 'translation'), resource('asv', 'translation'), resource('cross-references', 'cross-references'), resource('mh', 'commentary')],
    datasets: [translation('KJV'), translation('ASV'), { id: 'cross-references', ...identity, recordCount: 3, files: PARTS, resourceId: 'cross-references' }],
};
const one = (id: string, resourceId: string, extra: Partial<DatasetManifestEntry> = {}): DatasetManifestEntry => ({ id, ...identity, recordCount: 1, files: [`${id.replace(':', '-')}.json`], resourceId, ...extra });
/** What the deploy has besides, one of each kind that comes in one file. */
const ONE_FILE = [
    one('naves-topics', 'cross-references'), one('lexicon-greek', 'cross-references'), one('verse-degrees', 'cross-references'),
    one('commentary:mh', 'mh', { contentFormat: 'codex-commentary-markdown/1' }), one('strongs-index:kjv', 'kjv', { derivedFrom: { id: 'translation:kjv', contentHash: identity.contentHash } }),
];
const files: Record<string, unknown> = {
    'naves-topics.json': [{ id: 't1', name: 'Love', sections: [] }], 'verse-degrees.json': [{ osisId: 'Gen.1.1', degree: 1 }], 'strongs-index-kjv.json': [{ strongsId: 'H430', osisIds: ['Gen.1.1'] }],
    'lexicon-greek.json': [{ id: 'G26', strongsNumber: 'G26', language: 'greek', lemma: 'x', transliteration: 'x', gloss: 'love', description: '' }],
    'commentary-mh.json': [{ id: 'a', startRef: 'Gen.1.1', endRef: 'Gen.1.1', content: 'x' }],
    'manifest.json': manifest, 'kjv.json': [verse('KJV')], 'asv.json': [verse('ASV')],
    ...Object.fromEntries(PARTS.map((name, i) => [name, [{ id: `x${i + 1}`, sourceVerse: 'Gen.1.1', targetVerse: `John.1.${i + 1}`, type: 'theme', votes: 1 }]])),
};

/** Every data file asked for, in order, and what holds an answer back: the n-th request of a file waits for `held[file][n]`. */
let asked: string[] = [];
let held: Record<string, Array<Promise<unknown> | undefined>> = {};
const requests = (name: string) => asked.filter((f) => f === name).length;
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    const n = requests(name);
    asked.push(name);
    await held[name]?.[n];
    return name in files ? new Response(JSON.stringify(files[name])) : new Response('<!doctype html>');
});
const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
const never = new Promise<never>(() => {});

async function openTab() {
    vi.resetModules();
    const [{ db, getInstalledDataset }, seed, { seedStatus }] = [await import('@codex-scriptura/db'), await import('./seed'), await import('./stores/seedStatus.svelte')];
    return { ...seed, db, receipt: () => getInstalledDataset('cross-references'), rows: async () => (await db.crossReferences.toCollection().primaryKeys()).join(), failures: () => seedStatus.failures.map((f) => f.message) };
}
type Tab = Awaited<ReturnType<typeof openTab>>;
const LOCK = (id: string) => `codex-scriptura:${id}`;
/** Resolves once some tab waits for another one's turn at this dataset to end. */
const waiting = async (id: string) => { while (!(await navigator.locks.query()).pending?.some((l) => l.name === LOCK(id))) await new Promise((r) => setImmediate(r)); };
let thaw = () => {};
/** A tab that took its turn and does nothing any more, until the test is over. */
const frozenTab = (id: string) => { const { wait, open } = gate(); thaw = open; void navigator.locks.request(LOCK(id), () => wait); };

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    if (!globalThis.navigator?.locks) vi.stubGlobal('navigator', { locks: webLocks() });
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
let reader: Tab;
beforeEach(async () => {
    asked = [];
    held = {};
    reader = await openTab();
    await Promise.all(reader.db.tables.map((t) => t.clear()));
    // The device holds the KJV, so every tab opens at once
    await reader.seedCritical();
    asked = [];
});
afterEach(() => { thaw(); vi.useRealTimers(); });
afterAll(() => { vi.unstubAllGlobals(); });

describe('two tabs that need the same dataset', () => {
    it('the second waits for the first, clears nothing, and downloads nothing that is there by then', async () => {
        const [one, two] = [await openTab(), await openTab()];
        const part2 = gate();
        held[PARTS[1]] = [part2.wait];
        const first = one.seedEnhancements();
        await vi.waitFor(async () => expect(await one.rows()).toBe('x1'));

        const second = two.seedEnhancements();
        await waiting('cross-references');
        expect(await two.rows()).toBe('x1');
        part2.open();
        await Promise.all([first, second]);

        expect(PARTS.map(requests)).toEqual([1, 1, 1]);
        expect([await two.rows(), (await two.receipt())?.recordCount]).toEqual(['x1,x2,x3', 3]);
        expect([...one.failures(), ...two.failures()]).toEqual([]);
    });

    it('on a new device, two tabs opened together download the text once, and both open on it', async () => {
        await Promise.all(reader.db.tables.map((t) => t.clear()));
        const [one, two] = [await openTab(), await openTab()];
        const kjv = gate();
        held['kjv.json'] = [kjv.wait];
        const both = [one.seedCritical()];
        await vi.waitFor(() => expect(requests('kjv.json')).toBe(1));
        both.push(two.seedCritical());
        await waiting('KJV');
        kjv.open();
        await Promise.all(both);
        expect(requests('kjv.json')).toBe(1);
        expect((await two.db.datasets.get('translation:kjv'))?.recordCount).toBe(1);
    });

    it('a tab that does nothing any more is waited for a minute, and then the other goes ahead', async () => {
        const two = await openTab();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        frozenTab('cross-references');
        const all = two.seedEnhancements();
        await waiting('cross-references');
        await vi.advanceTimersByTimeAsync(59_000);
        expect(requests(PARTS[0])).toBe(0);
        await vi.advanceTimersByTimeAsync(1_000);
        await all;
        expect((await two.receipt())?.recordCount).toBe(3);
        expect(two.failures()).toEqual([]);
    });

    it('a removal does not wait for another tab', async () => {
        const two = await openTab();
        await two.installTranslation('ASV');
        frozenTab('ASV');
        await two.db.datasets.update('translation:asv', { version: 'older' });
        const update = two.retryDataset('translation:asv');
        await waiting('ASV');
        await two.removeTranslation('ASV');
        await update;
        expect([await two.db.datasets.get('translation:asv'), await two.db.verses.where('translationId').equals('ASV').count()]).toEqual([undefined, 0]);
        expect(two.failures()).toEqual([]);
    });

    it('a removal does not wait for another tab when several operations are queued before it', async () => {
        const two = await openTab();
        await two.installTranslation('ASV');
        frozenTab('ASV');
        await two.db.datasets.update('translation:asv', { version: 'older' });
        asked = [];
        const updates = [two.retryDataset('translation:asv'), two.retryDataset('translation:asv')];
        await waiting('ASV');
        // Takes the same steps after them, so when it is through both are in the queue
        await two.retryDataset('cross-references');
        await two.removeTranslation('ASV');
        await Promise.all(updates);
        expect([await two.db.datasets.get('translation:asv'), await two.db.verses.where('translationId').equals('ASV').count()]).toEqual([undefined, 0]);
        expect([two.failures(), requests('asv.json')]).toEqual([[], 0]);
    });
});

describe('a device on which a tab wrote on after another had finished the dataset', () => {
    it('counts the rows at the next start, installs the dataset again when they are not the number of the receipt, and leaves a sound copy alone', async () => {
        await reader.seedEnhancements();
        // A tab with an earlier version of the app writes one more of its parts, and is closed
        await reader.db.crossReferences.put({ id: 'x9', sourceVerse: 'Gen.1.1', targetVerse: 'John.1.9', type: 'theme', votes: 1 });

        const start = async () => {
            asked = [];
            const tab = await openTab();
            const counts = vi.spyOn(tab.db.crossReferences, 'count');
            await tab.seedCritical();
            await tab.seedEnhancements();
            expect([await tab.rows(), (await tab.receipt())?.recordCount]).toEqual(['x1,x2,x3', 3]);
            return { downloaded: asked.filter((f) => f !== 'manifest.json'), counted: counts.mock.calls.length };
        };
        // Once before the install and once over what it wrote
        expect(await start()).toEqual({ downloaded: PARTS, counted: 2 });
        expect(await start()).toEqual({ downloaded: [], counted: 1 });
        expect(await start()).toEqual({ downloaded: [], counted: 0 });
    });
});

describe('a device on which two tabs once left a full receipt over half a dataset', () => {
    // Every kind of dataset that comes in one file, with the table its rows are in
    it.each<[string, string]>([['naves-topics', 'topics'], ['lexicon-greek', 'lexicon'], ['strongs-index:kjv', 'strongsPostings'], ['verse-degrees', 'aggregates'], ['commentary:mh', 'commentaryEntries'], ['translation:kjv', 'verses']])('%s, in one file, with nothing under its receipt: is there after the next start, and counted once', async (id, table) => {
        manifest.datasets.push(...ONE_FILE);
        manifest.datasets[0].translation!.strongs = true;
        try {
            const earlier = await openTab();
            await earlier.seedEnhancements();
            expect(await earlier.db.datasets.get(id)).toMatchObject({ recordCount: 1 });
            await earlier.db.table(table).clear();
            await earlier.db.datasets.update(id, { counted: undefined });
            for (const downloads of [[manifest.datasets.find((d) => d.id === id)!.files[0]], []]) {
                asked = [];
                const later = await openTab();
                await later.seedCritical();
                await later.seedEnhancements();
                expect(later.failures()).toEqual([]);
                expect(await later.db.table(table).count()).toBeGreaterThan(0);
                expect(asked.filter((f) => f !== 'manifest.json')).toEqual(expect.arrayContaining(downloads));
                if (!downloads.length) expect(asked).toEqual(['manifest.json']);
            }
        } finally {
            manifest.datasets.splice(-ONE_FILE.length);
            delete manifest.datasets[0].translation!.strongs;
        }
    });

    it('gets the whole dataset at the next start', async () => {
        await reader.seedEnhancements();
        await reader.db.crossReferences.delete('x2');
        await reader.db.datasets.update('cross-references', { counted: undefined });
        expect((await reader.receipt())?.recordCount).toBe(3);
        asked = [];

        const later = await openTab();
        await later.seedCritical();
        await later.seedEnhancements();
        expect([await later.rows(), (await later.receipt())?.recordCount]).toEqual(['x1,x2,x3', 3]);
        // And a start after that, on a sound copy, downloads nothing
        asked = [];
        const last = await openTab();
        await last.seedCritical();
        await last.seedEnhancements();
        expect(asked).toEqual(['manifest.json']);
    });
});

describe('two tabs in a browser without Web Locks', () => {
    beforeEach(() => { vi.stubGlobal('navigator', {}); });
    // Takes the stub off `fetch` as well, which the next test needs again
    afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('fetch', fakeFetch); });

    it('the second clears what the first has written and stalls: the first writes no receipt over the rest, and the next start installs all of it', async () => {
        const [one, two] = [await openTab(), await openTab()];
        const part3 = gate();
        // The first tab waits for its last file; the second gets one file and then nothing
        held[PARTS[2]] = [part3.wait];
        held[PARTS[1]] = [undefined, never];
        const first = one.seedEnhancements();
        await vi.waitFor(async () => expect(await one.rows()).toBe('x1,x2'));
        void two.seedEnhancements();
        await vi.waitFor(async () => { expect(requests(PARTS[1])).toBe(2); expect(await two.rows()).toBe('x1'); });
        part3.open();
        await first;

        expect(await one.rows()).toBe('x1,x3');
        expect(await one.receipt()).toBeUndefined();
        expect(one.failures()).toEqual([expect.stringContaining('the device holds 2 of its 3 records')]);

        held = {};
        const later = await openTab();
        await later.seedCritical();
        await later.seedEnhancements();
        expect([await later.rows(), (await later.receipt())?.recordCount]).toEqual(['x1,x2,x3', 3]);
    });

    it('the second finishes while the first is held up: the first leaves the finished copy alone', async () => {
        const [one, two] = [await openTab(), await openTab()];
        const part2 = gate();
        held[PARTS[1]] = [part2.wait];
        const first = one.seedEnhancements();
        await vi.waitFor(async () => expect(await one.rows()).toBe('x1'));
        await two.seedEnhancements();
        const theirs = await two.receipt();
        expect(theirs?.recordCount).toBe(3);
        const put = vi.spyOn(one.db.crossReferences, 'bulkPut');
        part2.open();
        await first;
        expect(put).not.toHaveBeenCalled();
        expect(await one.receipt()).toEqual(theirs);
        expect(one.failures()).toEqual([]);
    });
});
