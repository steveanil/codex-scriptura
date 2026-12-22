import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, RawVerse, ResourceDescriptor, StrongsPosting, TranslationMeta } from '@codex-scriptura/core';
import { strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { db, getInstalledDataset } from '@codex-scriptura/db';
import { resetDataManifest } from './data-manifest';
import { seedCritical, seedEnhancements } from './seed';
import { seedStatus } from './stores/seedStatus.svelte';
import { translationLibrary } from './stores/translationLibrary.svelte';

// A device that holds one translation from an earlier deploy, starting a
// newer app: with no network, with a database that refuses writes, and with
// an update that goes wrong (issues #562, #440). Every test starts from an
// empty database; the texts are synthetic.

type Deploy = Record<string, unknown>;

let deploy: Deploy = {};
/** Status answered for a file instead of its content. */
let statuses: Record<string, number> = {};
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    if (statuses[name]) return new Response('unavailable', { status: statuses[name] });
    // A static host answers an unknown path with the app's own page and status 200
    if (!(name in deploy)) return new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
    return new Response(JSON.stringify(deploy[name]), { status: 200 });
});

const resource = (id: string): ResourceDescriptor => ({
    id, type: 'translation', title: id, version: `${id}-r1`,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});

type Copy = { release: 'old' | 'new'; flags: Partial<TranslationMeta>; parts: RawVerse[][]; postings?: StrongsPosting[] };

/** What a deploy serves for one translation: its verses in parts and, when tagged, its Strong's postings. */
function deployOf(id: string, { release, flags, parts, postings }: Copy): Deploy {
    const low = id.toLowerCase();
    const identity = (kind: string) => {
        const seed = [...`${release}${kind}${low}`].map((c) => c.charCodeAt(0).toString(16)).join('');
        return { version: seed.slice(0, 12), contentHash: seed.padEnd(64, '0').slice(0, 64) };
    };
    const verseFiles = parts.map((_, i) => `${low}-verses-${release}-part${i + 1}.json`);
    const verses: DatasetManifestEntry = {
        id: translationDatasetId(id), ...identity('v'), recordCount: parts.flat().length, bytes: 100, files: verseFiles, resourceId: low,
        translation: { id, name: `${id} text`, abbreviation: id, language: 'en', license: 'PD', description: '', ...flags },
    };
    const index: DatasetManifestEntry[] = postings ? [{
        id: strongsIndexDatasetId(id), ...identity('i'), recordCount: postings.length, bytes: 100, files: [`strongs-index-${low}-${release}.json`], resourceId: low,
        derivedFrom: { id: verses.id, contentHash: verses.contentHash },
    }] : [];
    const manifest: DatasetManifest = { format: 2, resources: [resource(low)], datasets: [verses, ...index] };
    return {
        'manifest.json': manifest,
        ...Object.fromEntries(verseFiles.map((f, i) => [f, parts[i]])),
        ...(postings ? { [`strongs-index-${low}-${release}.json`]: postings } : {}),
    };
}

const verse = (n: number, text: string, extra: Partial<RawVerse> = {}): RawVerse => ({ osisId: `Gen.1.${n}`, book: 'Gen', chapter: 1, verse: n, text, ...extra });
const OLD_VERSES = [
    verse(1, 'In the beginning God', { lemmas: 'H7225 H8064', align: '[[7,16,"H7225"],[17,20,"H8064"]]' }),
    verse(2, 'And the earth was waste', { lemmas: 'H8064 H1961', align: '[[8,13,"H8064"]]' }),
    verse(3, 'And God said', { lemmas: 'H8064', align: '[[4,7,"H8064"]]' }),
];
const OLD_POSTINGS: StrongsPosting[] = [{ strongsId: 'H7225', osisIds: ['Gen.1.1'] }, { strongsId: 'H8064', osisIds: ['Gen.1.1', 'Gen.1.2', 'Gen.1.3'] }];
const tagged: Copy = { release: 'old', flags: { strongs: true, aligned: true }, parts: [OLD_VERSES.slice(0, 2), OLD_VERSES.slice(2)], postings: OLD_POSTINGS };

/** Start the app over a deploy, the way the layout does: a new page load, so the manifest is asked for again. */
async function start(over: Deploy, failing: Record<string, number> = {}): Promise<void> {
    deploy = over;
    statuses = failing;
    resetDataManifest();
    seedStatus.failures.length = 0;
    await seedCritical();
}

/** The device before the update: this translation and nothing else, with its numbers, postings and a cached search index. */
async function installOnly(id: string): Promise<void> {
    await db.kv.put({ id: 'wantedTranslations', value: [id] });
    await start(deployOf(id, tagged));
    await seedEnhancements();
    const receipt = (await getInstalledDataset(translationDatasetId(id)))!;
    await db.searchIndexes.put({ id: `minisearch:${id}`, translationId: id, serializedIndex: '{}', key: receipt.version, createdAt: 1 });
    expect(await held(id)).toMatchObject({ verses: { length: 3 }, postings: { length: 2 }, indexes: { length: 1 } });
    expect(await db.translations.get(id)).toMatchObject({ strongs: true, aligned: true, verseCount: 3 });
}

/** Everything the device holds of one translation, apart from its catalog record. */
async function held(id: string) {
    return {
        verses: await db.verses.where('translationId').equals(id).toArray(),
        postings: await db.strongsPostings.where('translationId').equals(id).toArray(),
        indexes: await db.searchIndexes.where('translationId').equals(id).toArray(),
        receipt: await getInstalledDataset(translationDatasetId(id)),
        postingsReceipt: await getInstalledDataset(strongsIndexDatasetId(id)),
    };
}

async function capabilities(id: string) {
    await translationLibrary.refresh();
    const { strongs, aligned, strongsWithdrawn } = translationLibrary.catalog.find((t) => t.id === id)!;
    return { strongs, aligned, strongsWithdrawn };
}
const WITHDRAWN = { strongs: undefined, aligned: undefined, strongsWithdrawn: true };

const warn = vi.spyOn(console, 'warn');

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
beforeEach(async () => {
    warn.mockReset().mockImplementation(() => {});
    await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => { seedStatus.failures.length = 0; });
afterAll(() => { vi.unstubAllGlobals(); });

describe.each(['ASV', 'BSB'])('a device holding only the %s with numbers, starting the app that withdraws them (issue #562)', (id) => {
    it('offline: opens on the text and offers no numbers, though no record on the device was changed', async () => {
        await installOnly(id);
        const before = await held(id);
        const put = vi.spyOn(db.translations, 'put');

        await start({});

        expect(put).not.toHaveBeenCalled();
        put.mockRestore();
        expect(await held(id)).toEqual(before);
        expect(await db.translations.get(id)).toMatchObject({ strongs: true, aligned: true });
        expect(await capabilities(id)).toEqual(WITHDRAWN);
        expect(translationLibrary.isInstalled(id)).toBe(true);
    });

    it('a catalog record the database refuses to update is named in a warning, and the numbers are withdrawn all the same', async () => {
        await installOnly(id);
        const put = vi.spyOn(db.translations, 'put').mockRejectedValue(new Error('the disk is full'));

        // Same text, so the only write this start asks for is the catalog record
        const sameText = deployOf(id, { ...tagged, postings: undefined, flags: { strongsWithdrawn: true } });
        await start(sameText);

        put.mockRestore();
        expect(warn.mock.calls.filter(([message]) => String(message).includes(`catalog record of ${id} `))).toHaveLength(1);
        expect(await db.translations.get(id)).toMatchObject({ strongs: true, aligned: true });
        expect(await capabilities(id)).toEqual(WITHDRAWN);
    });
});
