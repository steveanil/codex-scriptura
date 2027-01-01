import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, RawVerse, ResourceDescriptor, StrongsPosting, TranslationMeta } from '@codex-scriptura/core';
import { countsOccurrences, strongsIndexDatasetId, translationDatasetId } from '@codex-scriptura/core';
import { db, getChapter, getInstalledDataset, installDatasetStream, removeTranslationData, singlePart, strongsSearch, translationInstallPlan } from '@codex-scriptura/db';
import { resetDataManifest } from './data-manifest';
import { seedCritical, seedEnhancements } from './seed';
import { datasetStatus } from './stores/datasetStatus.svelte';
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
/** Runs when a verses file is asked for, before it is answered: a stall, or what another tab does meanwhile. */
let onVerses: (() => Promise<unknown>) | null = null;
/** Undoes a staged write failure; also after a test that failed, so the next one starts on a working database. */
let repair: (() => void) | undefined;
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    if (name.includes('-verses-')) await onVerses?.();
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

const verse = (n: number, text: string, extra: Partial<RawVerse> = {}): RawVerse => ({ translation: '', osisId: `Gen.1.${n}`, book: 'Gen', chapter: 1, verse: n, text, ...extra });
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

const versesAsked = () => fakeFetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('-verses-new'));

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
    fakeFetch.mockClear();
    await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => { seedStatus.failures.length = 0; onVerses = null; repair?.(); repair = undefined; });
afterAll(() => { vi.unstubAllGlobals(); });

describe.each(['ASV', 'BSB'])('a device holding only the %s with numbers, starting the app that withdraws them (issue #562)', (id) => {
    it('offline: opens on the text and offers no numbers, though no record on the device was changed', async () => {
        await installOnly(id);
        const before = await held(id);
        const put = vi.spyOn(db.translations, 'put');

        await start({});
        await seedEnhancements();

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
        await seedEnhancements();

        put.mockRestore();
        expect(warn.mock.calls.filter(([message]) => String(message).includes(`catalog record of ${id} `))).toHaveLength(1);
        expect(await db.translations.get(id)).toMatchObject({ strongs: true, aligned: true });
        expect(await capabilities(id)).toEqual(WITHDRAWN);
    });
});

/** The corrected copy: the same verses without numbers, one more of them, in two parts and with no postings. */
const NEW_VERSES = [...OLD_VERSES.map(({ osisId, verse: n, text }) => ({ ...verse(n, `${text}.`), osisId })), verse(4, 'And God saw the light.')];
const corrected: Copy = { release: 'new', flags: { strongsWithdrawn: true }, parts: [NEW_VERSES.slice(0, 2), NEW_VERSES.slice(2)] };

type Fault = { over?: (d: Deploy, id: string) => void; statuses?: (id: string) => Record<string, number>; breakWrites?: () => () => void; reason: RegExp };
const part = (id: string, n: number) => `${id.toLowerCase()}-verses-new-part${n}.json`;

/** Write the hash of every file into the manifest, as the pipeline does. A file changed after this is not the one the manifest describes. */
function hashFiles(d: Deploy): void {
    for (const e of (d['manifest.json'] as DatasetManifest).datasets) e.fileHashes = e.files.map((f) => createHash('sha256').update(JSON.stringify(d[f])).digest('hex'));
}

/** Everything that can go wrong between a new manifest and a finished replacement. */
const FAULTS: Record<string, Fault> = {
    'the second file answers HTTP 503': { statuses: (id) => ({ [part(id, 2)]: 503 }), reason: /part2\.json is missing or not JSON/ },
    'every file answers HTTP 503': { statuses: (id) => ({ [part(id, 1)]: 503, [part(id, 2)]: 503 }), reason: /part1\.json is missing or not JSON/ },
    'the host answers with the app page instead of a file': { over: (d, id) => { delete d[part(id, 2)]; }, reason: /part2\.json is missing or not JSON/ },
    'the files hold fewer verses than the manifest says': { over: (d, id) => { d[part(id, 2)] = NEW_VERSES.slice(2, 3); }, reason: /holds 3 records and the manifest says 4/ },
    'a later verse has no text': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], { ...NEW_VERSES[3], text: '' }]; }, reason: /record 4 \(Gen\.1\.4\) is not a complete verse/ },
    'a later record is not a verse at all': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], null]; }, reason: /part2\.json records lack the expected keys .*first at record 2/ },
    'a verse arrives twice': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], NEW_VERSES[2]]; }, reason: /Gen\.1\.3 is in it twice/ },
    // The right number of records, and none of them the verses they say they are (issue #441)
    'a later verse is numbered 0': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], { ...NEW_VERSES[3], osisId: 'Gen.1.0', verse: 0 }]; }, reason: /record 4 \(Gen\.1\.0\) has a chapter or verse number below 1/ },
    'a later verse is in no known book': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], { ...NEW_VERSES[3], osisId: 'Hez.1.4', book: 'Hez' }]; }, reason: /record 4 \(Hez\.1\.4\) is in the unknown book "Hez"/ },
    'a later verse is not the one its reference names': { over: (d, id) => { d[part(id, 2)] = [NEW_VERSES[2], { ...NEW_VERSES[3], chapter: 2 }]; }, reason: /record 4 \(Gen\.1\.4\) contradicts itself: its fields say Gen\.2\.4/ },
    "the second file is another translation's": { over: (d, id) => { d[part(id, 2)] = NEW_VERSES.slice(2).map((v) => ({ ...v, translation: 'WEB' })); }, reason: /part2\.json holds verses of WEB/ },
    // As many verses, each sound, with other words: only the hash of the file tells
    'the second file is from another deploy': { over: (d, id) => { hashFiles(d); d[part(id, 2)] = [NEW_VERSES[2], { ...NEW_VERSES[3], text: 'And God saw the night.' }]; }, reason: /part2\.json is not the file the manifest describes/ },
    'the database fails half way through the swap': {
        breakWrites: () => {
            const write = db.verses.bulkPut.bind(db.verses) as (items: readonly unknown[]) => PromiseLike<unknown>;
            const failing = vi.spyOn(db.verses, 'bulkPut').mockImplementation((async (items: readonly unknown[]) => { await write(items.slice(0, 2)); throw new Error('the disk is full'); }) as never);
            return () => failing.mockRestore();
        },
        reason: /the disk is full/,
    },
};

describe.each(['ASV', 'BSB'])('a device holding only the %s, when its update goes wrong', (id) => {
    it.each(Object.entries(FAULTS))('%s: the old text opens, online and offline, and the next start updates it', async (_what, fault) => {
        await installOnly(id);
        const before = await held(id);
        const update = deployOf(id, corrected);
        fault.over?.(update, id);
        repair = fault.breakWrites?.();

        // The start with the failing update opens before anything is downloaded; then the update fails, and says the installed copy is still in use
        await start(update, fault.statuses?.(id));
        expect(datasetStatus.phase).toBe('enhancing');
        expect(versesAsked()).toEqual([]);
        expect(await held(id)).toEqual(before);
        await seedEnhancements();
        repair?.();
        // The postings go whatever became of the update: this deploy no longer tags the translation
        const kept = { ...before, postings: [], postingsReceipt: undefined };
        expect(await held(id)).toEqual(kept);
        expect(seedStatus.failures).toEqual([{ dataset: `${id} text`, message: expect.stringMatching(fault.reason), kept: true }]);
        expect(await capabilities(id)).toEqual(WITHDRAWN);
        expect((await db.translations.get(id))?.verseCount).toBe(3);

        // A later start without a network opens on the same copy
        await start({});
        await seedEnhancements();
        expect(await held(id)).toEqual(kept);
        expect(translationLibrary.isInstalled(id)).toBe(true);
        expect(await capabilities(id)).toEqual(WITHDRAWN);

        // And the next one that reaches the deploy replaces the text, with its postings and search index
        await start(deployOf(id, corrected));
        await seedEnhancements();
        expect(seedStatus.failures).toEqual([]);
        const after = await held(id);
        expect(after.verses.map((v) => [v.text, v.lemmas, v.align])).toEqual(NEW_VERSES.map((v) => [v.text, undefined, undefined]));
        expect(after.receipt).toMatchObject({ recordCount: 4 });
        expect(after.receipt?.contentHash).not.toBe(before.receipt?.contentHash);
        expect([after.postings, after.indexes, after.postingsReceipt]).toEqual([[], [], undefined]);
        expect(await capabilities(id)).toEqual(WITHDRAWN);
    });
});

// v0.4.3 warned about a wrong number of records, installed them all the same, and wrote the identity of the manifest over them
describe('a device whose receipt has the identity of the deploy and another number of verses', () => {
    async function installShort() {
        await installOnly('KJV');
        await db.verses.delete('KJV.Gen.1.3');
        await db.datasets.update('translation:kjv', { recordCount: 2 });
        return held('KJV');
    }

    it('gets the text again, with its postings, and is then left alone', async () => {
        await installShort();
        await start(deployOf('KJV', tagged));
        await seedEnhancements();
        const after = await held('KJV');
        expect([after.verses.length, after.receipt?.recordCount, after.postings.length]).toEqual([3, 3, 2]);
        expect(seedStatus.failures).toEqual([]);

        fakeFetch.mockClear();
        await start(deployOf('KJV', tagged));
        await seedEnhancements();
        expect(fakeFetch.mock.calls.map(([url]) => String(url))).toEqual(['/data/manifest.json']);
    });

    it('keeps what it has when the text cannot be had, and gets no postings made for the whole text', async () => {
        const before = await installShort();
        await db.transaction('rw', db.strongsPostings, db.datasets, async () => { await db.strongsPostings.clear(); await db.datasets.delete('strongs-index:kjv'); });
        await start(deployOf('KJV', tagged), { 'kjv-verses-old-part1.json': 503 });
        await seedEnhancements();
        expect(await held('KJV')).toEqual({ ...before, postings: [], postingsReceipt: undefined });
        expect(seedStatus.failures).toEqual([expect.objectContaining({ dataset: 'KJV text', kept: true })]);
    });
});

describe.each(['ASV', 'BSB'])('a device holding only the %s, when the deploy says that text has no verses (issue #441)', (id) => {
    it('the manifest is refused and the text stays as it is, until a manifest that can be believed', async () => {
        await installOnly(id);
        const before = await held(id);

        await start(deployOf(id, { ...corrected, parts: [[]] }));
        await seedEnhancements();
        expect(await held(id)).toEqual(before);
        expect((await getChapter(id, 'Gen', 1)).map((v) => v.text)).toEqual(OLD_VERSES.map((v) => v.text));
        expect((await db.translations.get(id))?.verseCount).toBe(3);
        expect(versesAsked()).toEqual([]);
        expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(expect.stringContaining('manifest.json has an unexpected shape'));
        expect(await capabilities(id)).toEqual(WITHDRAWN);

        await start(deployOf(id, corrected));
        await seedEnhancements();
        expect((await getChapter(id, 'Gen', 1)).map((v) => v.text)).toEqual(NEW_VERSES.map((v) => v.text));
        expect(seedStatus.failures).toEqual([]);
    });
});

describe.each(['ASV', 'BSB'])('a device holding only the %s, when the download of its update stalls', (id) => {
    it('opens at once on the text it has, which stays readable until the update lands behind the reader', async () => {
        await installOnly(id);
        const before = await held(id);
        let answer!: () => void;
        onVerses = () => new Promise<void>((resolve) => { answer = resolve; });

        const opened = await Promise.race([start(deployOf(id, corrected)).then(() => 'open'), new Promise((r) => setTimeout(r, 1500, 'still waiting'))]);
        expect(opened).toBe('open');
        const update = seedEnhancements();
        await vi.waitFor(() => expect(versesAsked()).toHaveLength(1));

        expect((await getChapter(id, 'Gen', 1)).map((v) => v.text)).toEqual(OLD_VERSES.map((v) => v.text));
        expect(await held(id)).toEqual(before);
        expect(await capabilities(id)).toEqual(WITHDRAWN);
        expect(datasetStatus.state(translationDatasetId(id))).toBe('installed');
        expect(seedStatus.failures).toEqual([]);

        onVerses = null;
        answer();
        await update;
        expect((await getChapter(id, 'Gen', 1)).map((v) => v.text)).toEqual(NEW_VERSES.map((v) => v.text));
        expect(seedStatus.failures).toEqual([]);
        expect(datasetStatus.phase).toBe('done');
    });
});

describe('an update while another tab changes the same translation', () => {
    it('removed there during the download: it stays removed, and nothing is reported or left to do', async () => {
        await installOnly('ASV');
        await start(deployOf('ASV', corrected));
        onVerses = async () => {
            onVerses = null;
            await removeTranslationData('ASV');
            await db.kv.put({ id: 'wantedTranslations', value: [] });
        };
        await seedEnhancements();

        expect(await held('ASV')).toEqual({ verses: [], postings: [], indexes: [], receipt: undefined, postingsReceipt: undefined });
        expect((await db.translations.get('ASV'))?.verseCount).toBe(0);
        expect(seedStatus.failures).toEqual([]);
        expect(datasetStatus.queue.map((d) => d.id)).not.toContain('translation:asv');
    });

    it('updated there first: that copy is left as it is', async () => {
        await installOnly('ASV');
        const next = deployOf('ASV', corrected);
        await start(next);
        const entry = (next['manifest.json'] as DatasetManifest).datasets[0];
        const theirs = NEW_VERSES.map((v) => ({ id: `ASV.${v.osisId}`, translationId: 'ASV', book: v.book, chapter: v.chapter, verse: v.verse, osisId: v.osisId, text: `${v.text} (the other tab)` }));
        let afterTheirs: Awaited<ReturnType<typeof held>> | undefined;
        onVerses = async () => {
            onVerses = null;
            const resource = (next['manifest.json'] as DatasetManifest).resources.find((r) => r.id === entry.resourceId);
            await installDatasetStream(entry, translationInstallPlan((await db.translations.get('ASV'))!), singlePart(theirs), undefined, resource);
            afterTheirs = await held('ASV');
        };
        await seedEnhancements();

        expect(afterTheirs?.verses).toHaveLength(4);
        expect(await held('ASV')).toEqual(afterTheirs);
        expect(seedStatus.failures).toEqual([]);
        await vi.waitFor(() => expect(datasetStatus.remaining.map((d) => d.id)).not.toContain('translation:asv'));
    });
});

describe.each<[string, string[]]>([['is empty', []], ['names nothing in the catalog', ['GONE']]])('a stored list of wanted translations that %s', (_what, stored) => {
    it('falls back to the KJV for good, so its updates arrive', async () => {
        await db.kv.put({ id: 'wantedTranslations', value: stored });
        const untagged = (release: Copy['release'], parts: RawVerse[][]) => deployOf('KJV', { release, flags: {}, parts });
        await start(untagged('old', [NEW_VERSES.slice(0, 3)]));
        await seedEnhancements();
        expect((await held('KJV')).verses).toHaveLength(3);

        await start(untagged('new', [NEW_VERSES]));
        await seedEnhancements();
        expect((await held('KJV')).verses).toHaveLength(4);
        expect((await db.kv.get('wantedTranslations'))?.value).toEqual(['KJV']);
    });
});

describe('the flags on offer are those of the verses on the device', () => {
    const untagged: Copy = { release: 'old', flags: {}, parts: [OLD_VERSES.map(({ lemmas: _l, align: _a, ...v }) => v)] };
    const nowTagged: Copy = { release: 'new', flags: { strongs: true, aligned: true }, parts: [OLD_VERSES], postings: OLD_POSTINGS };
    const flags = () => {
        const { strongs, aligned } = translationLibrary.catalog.find((t) => t.id === 'KJV')!;
        return { strongs, aligned };
    };

    it('a translation gains them with the verses that carry them, not from the manifest of an update that failed', async () => {
        await db.kv.put({ id: 'wantedTranslations', value: ['KJV'] });
        await start(deployOf('KJV', untagged));
        await seedEnhancements();
        await translationLibrary.refresh();

        await start(deployOf('KJV', nowTagged), { 'kjv-verses-new-part1.json': 503 });
        await seedEnhancements();
        await translationLibrary.refresh();
        expect(seedStatus.failures).toHaveLength(1);
        expect(flags()).toEqual({ strongs: undefined, aligned: undefined });

        // The good update brings them, and the library follows on its own
        await start(deployOf('KJV', nowTagged));
        expect(flags()).toEqual({ strongs: undefined, aligned: undefined });
        await seedEnhancements();
        await vi.waitFor(() => expect(flags()).toEqual({ strongs: true, aligned: true }));
        expect((await strongsSearch('KJV', 'H7225')).map((r) => r.verse.osisId)).toEqual(['Gen.1.1']);
    });

    it('a translation loses them as soon as the manifest says so, before its update', async () => {
        await installOnly('KJV');
        let answer!: () => void;
        onVerses = () => new Promise<void>((resolve) => { answer = resolve; });
        await start(deployOf('KJV', { ...untagged, release: 'new' }));
        const update = seedEnhancements();
        await vi.waitFor(() => expect(versesAsked()).toHaveLength(1));
        await translationLibrary.refresh();
        expect(flags()).toEqual({ strongs: undefined, aligned: undefined });
        expect((await held('KJV')).verses).toHaveLength(3);
        answer();
        await update;
    });
});

// The app's own policy calls the KJV tagged per word, so any limit seen here comes from the record on the device
describe('how a translation was tagged is recorded with the copy it is true of (issue #576)', () => {
    const typed: Copy = { ...tagged, flags: { strongs: true, aligned: true, strongsTagging: 'word-type' } };
    const retagged: Copy = { release: 'new', flags: { strongs: true, aligned: true, strongsTagging: 'word' }, parts: [OLD_VERSES], postings: OLD_POSTINGS };
    const recorded = async () => (await db.translations.get('KJV'))!.strongsTagging;
    const offered = async () => { await translationLibrary.refresh(); return translationLibrary.catalog.find((t) => t.id === 'KJV')!.strongsTagging; };
    const holdOld = async (copy: Copy) => {
        await db.kv.put({ id: 'wantedTranslations', value: ['KJV'] });
        await start(deployOf('KJV', copy));
        await seedEnhancements();
    };

    it('the install writes it, and a retagged translation stays limited until its new copy is on the device', async () => {
        await holdOld(typed);
        expect([await recorded(), await offered()]).toEqual(['word-type', 'word-type']);

        await start(deployOf('KJV', retagged), { 'kjv-verses-new-part1.json': 503 });
        await seedEnhancements();
        expect((await held('KJV')).verses).toHaveLength(3);
        expect([await recorded(), await offered()]).toEqual(['word-type', 'word-type']);

        await start(deployOf('KJV', retagged));
        await seedEnhancements();
        expect(await recorded()).toBe('word');
        expect(countsOccurrences(await offered())).toBe(true);
    });

    it('a copy from before it was declared takes a limit from the manifest, but is never called tagged per word', async () => {
        await holdOld(tagged);
        expect(await recorded()).toBeUndefined();
        await start(deployOf('KJV', retagged), { 'kjv-verses-new-part1.json': 503 });
        await seedEnhancements();
        expect(await recorded()).toBeUndefined();
        await start(deployOf('KJV', { ...retagged, flags: typed.flags }), { 'kjv-verses-new-part1.json': 503 });
        await seedEnhancements();
        expect(await recorded()).toBe('word-type');
    });
});

describe('a tagged translation whose update fails', () => {
    // The next KJV: the same verses with one added, and postings built from that copy
    const next: Copy = {
        release: 'new', flags: { strongs: true, aligned: true },
        parts: [[...OLD_VERSES, verse(4, 'And God saw the light', { lemmas: 'H7220', align: '[[8,11,"H7220"]]' })]],
        postings: [...OLD_POSTINGS, { strongsId: 'H7220', osisIds: ['Gen.1.4'] }],
    };
    const answer = async (strongsId: string) => (await strongsSearch('KJV', strongsId)).map((r) => r.verse.osisId);

    it("keeps its old postings beside its old verses and still answers a Strong's search, until the update succeeds", async () => {
        await installOnly('KJV');
        const before = await held('KJV');

        await start(deployOf('KJV', next), { 'kjv-verses-new-part1.json': 503 });
        await seedEnhancements();
        expect(await held('KJV')).toEqual(before);
        expect(await answer('H8064')).toEqual(['Gen.1.1', 'Gen.1.2', 'Gen.1.3']);
        expect(await capabilities('KJV')).toEqual({ strongs: true, aligned: true, strongsWithdrawn: undefined });
        // The new postings belong to a text this device does not have yet
        expect(fakeFetch.mock.calls.map(([url]) => String(url))).not.toContain('/data/strongs-index-kjv-new.json');

        await start(deployOf('KJV', next));
        await seedEnhancements();
        expect(await answer('H7220')).toEqual(['Gen.1.4']);
        expect(seedStatus.failures).toEqual([]);
    });
});

describe('what the progress strip says during an update', () => {
    it('the translation being replaced is in use and shown as on its way', async () => {
        await installOnly('ASV');
        await vi.waitFor(() => expect(datasetStatus.isInstalled('translation:asv')).toBe(true));
        const seen: unknown[] = [];
        fakeFetch.mockImplementationOnce(async () => new Response(JSON.stringify(deployOf('ASV', corrected)['manifest.json'])));
        fakeFetch.mockImplementationOnce(async () => {
            await new Promise((r) => setTimeout(r, 0));
            seen.push([datasetStatus.state('translation:asv'), datasetStatus.isUpdating('translation:asv'), datasetStatus.active?.id, datasetStatus.remaining[0]?.id]);
            return new Response(JSON.stringify(corrected.parts[0]));
        });
        await start(deployOf('ASV', corrected));
        await seedEnhancements();
        expect(seen).toEqual([['installed', true, 'translation:asv', 'translation:asv']]);
        expect(datasetStatus.isUpdating('translation:asv')).toBe(false);
        expect(datasetStatus.remaining.map((d) => d.id)).not.toContain('translation:asv');
    });
});
