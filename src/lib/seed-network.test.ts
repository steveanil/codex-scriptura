import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as builtInResources from 'virtual:resource-catalog';
import type { DatasetManifest, DatasetManifestEntry, RawVerse, ResourceDescriptor } from '@codex-scriptura/core';
import { translationDatasetId } from '@codex-scriptura/core';
import { db, getCommentaryForChapter, getInstalledCommentaries, getInstalledDataset, getInstalledTranslationIds, getResources } from '@codex-scriptura/db';
import { creditGroups } from './credits';
import { SILENCE_LIMIT_MS, getDataManifest, resetDataManifest } from './data-manifest';
import { CriticalSeedError, installTranslation, removeTranslation, resumeEnhancements, retryDataset, seedCritical, seedEnhancements } from './seed';
import { datasetStatus } from './stores/datasetStatus.svelte';
import { seedStatus } from './stores/seedStatus.svelte';

// What the network does to a start (issue #596): it answers late, never, or
// with something else. A device that holds a translation opens regardless.
// Only the timers are faked, so the database runs as it always does.

const resource = (id: string, type: ResourceDescriptor['type'] = 'translation'): ResourceDescriptor => ({
    id, type, title: id, version: `${id}-r1`,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});
const TRANSLATIONS = ['ASV', 'KJV'];
const SHARED = ['places', 'events'];

type Release = 'one' | 'two' | 'three';
const SEEDS = { one: 'a1', two: 'b2', three: 'c3' };
const version = (release: Release) => SEEDS[release].padEnd(12, '0');

/** A deploy of two translations in two parts each, the places and the events. */
function deployOf(release: Release, description = ''): Record<string, unknown> {
    const seed = SEEDS[release];
    const identity = { version: seed.padEnd(12, '0'), contentHash: seed.padEnd(64, '0'), bytes: 100 };
    const verse = (id: string, n: number): RawVerse => ({ translation: id, osisId: `Gen.1.${n}`, book: 'Gen', chapter: 1, verse: n, text: `${id} ${release} ${n}` });
    const files: Record<string, unknown> = {};
    const datasets: DatasetManifestEntry[] = [];
    for (const id of TRANSLATIONS) {
        const names = [1, 2].map((n) => `${id.toLowerCase()}-verses-${release}-part${n}.json`);
        names.forEach((name, i) => { files[name] = [verse(id, i + 1)]; });
        datasets.push({ id: translationDatasetId(id), ...identity, recordCount: 2, files: names, resourceId: id.toLowerCase(), translation: { id, name: `${id} text`, abbreviation: id, language: 'en', license: 'PD', description } });
    }
    for (const id of SHARED) {
        files[`${id}-${release}.json`] = [{ id: `${id}_1`, name: release }];
        datasets.push({ id, ...identity, recordCount: 1, files: [`${id}-${release}.json`], resourceId: 'theographic' });
    }
    const manifest: DatasetManifest = { format: 2, resources: [resource('asv'), resource('kjv'), resource('theographic', 'entities')], datasets };
    return { 'manifest.json': manifest, ...files };
}

/** The same deploy as the pipeline publishes it: the files keep their names from one deploy to the next, and the manifest has the hash of each. */
function published(release: Release): Record<string, unknown> {
    const deploy = deployOf(release);
    const manifest = deploy['manifest.json'] as DatasetManifest;
    const files: Record<string, unknown> = {};
    const datasets = manifest.datasets.map((d) => {
        const names = d.files.map((f) => f.replace(`-${release}`, ''));
        names.forEach((name, i) => { files[name] = deploy[d.files[i]]; });
        return { ...d, files: names, fileHashes: names.map((name) => createHash('sha256').update(JSON.stringify(files[name])).digest('hex')) };
    });
    return { 'manifest.json': { ...manifest, datasets }, ...files };
}

type Answer = 'never' | 'offline' | 'portal' | 'cut off' | 'other format' | { after: Promise<unknown> };
let deploy: Record<string, unknown> = {};
let answers: Record<string, Answer | undefined> = {};
/** Every request, with whether the app has given it up. */
let requests: { name: string; signal?: AbortSignal | null }[] = [];
const asked = (part: string) => requests.filter((r) => r.name.includes(part)).map((r) => r.name);
const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const name = String(input).split('/').pop()!;
    requests.push({ name, signal: init?.signal });
    const how = answers[name];
    if (how === 'never') return new Promise<Response>(() => {});
    if (how === 'offline') throw new TypeError('Failed to fetch');
    if (how === 'portal' || !(name in deploy)) return new Response('<!doctype html><h1>Accept the terms</h1>', { status: 200 });
    if (how === 'cut off') return new Response(JSON.stringify(deploy[name]).slice(0, 40), { status: 200 });
    if (how === 'other format') return new Response(JSON.stringify({ ...(deploy[name] as object), format: 3 }), { status: 200 });
    if (how) await how.after;
    return new Response(JSON.stringify(deploy[name]), { status: 200 });
});

/** The manifest was read just before a deploy landed: it still names the files of the one before. */
const landedAfterManifest = (before: Release, now: Release) => ({ ...deployOf(now), 'manifest.json': deployOf(before)['manifest.json'] });

/** The app is opened: a new page load over this deploy, with the network as `how` says. */
async function open(over: Record<string, unknown>, how: typeof answers = {}): Promise<void> {
    deploy = over;
    answers = how;
    requests = [];
    resetDataManifest();
    seedStatus.failures.length = 0;
    datasetStatus.plan([]);
    await seedCritical();
}
async function deviceWith(over: Record<string, unknown>): Promise<void> {
    await db.kv.put({ id: 'wantedTranslations', value: TRANSLATIONS });
    await open(over);
    await seedEnhancements();
    expect(await getInstalledTranslationIds()).toEqual(TRANSLATIONS);
    expect(seedStatus.failures).toEqual([]);
}
const text = async (id: string) => (await db.verses.where('translationId').equals(id).toArray()).map((v) => v.text);
const silence = () => vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(() => { vi.useRealTimers(); });
afterAll(() => { vi.unstubAllGlobals(); });

describe('a device that holds a translation', () => {
    it('opens without asking the network for anything', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'manifest.json': 'never' });
        expect(requests).toEqual([]);
        expect(datasetStatus.criticalDone).toBe(true);
    });

    it.each<[string, Answer]>([['never answers', 'never'], ['fails at once', 'offline'], ['is a login page', 'portal'], ['is cut off', 'cut off'], ['has an unknown format', 'other format']])('when the manifest %s, keeps what it has and says nothing', async (_what, how) => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'manifest.json': how });
        const rest = seedEnhancements();
        if (how === 'never') {
            await vi.waitFor(() => expect(asked('manifest')).toHaveLength(1));
            await silence();
        }
        await rest;
        expect(requests.map((r) => r.name)).toEqual(['manifest.json']);
        expect(requests[0].signal?.aborted).toBe(true);
        expect([datasetStatus.phase, seedStatus.failures]).toEqual(['done', []]);
        expect(await text('KJV')).toEqual(['KJV one 1', 'KJV one 2']);
    });

    it('takes a late manifest as it comes: one run, one request a file, whoever asks meanwhile', async () => {
        await deviceWith(deployOf('one'));
        let answer!: () => void;
        await open(deployOf('two'), { 'manifest.json': { after: new Promise<void>((r) => { answer = r; }) } });
        const runs = [seedEnhancements(), seedEnhancements(), resumeEnhancements()];
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(1));
        await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1000);
        expect(await text('KJV')).toEqual(['KJV one 1', 'KJV one 2']);
        answer();
        await Promise.all(runs);
        expect(requests.map((r) => r.name).sort()).toEqual(Object.keys(deploy).sort());
        expect(await text('KJV')).toEqual(['KJV two 1', 'KJV two 2']);
        expect(seedStatus.failures).toEqual([]);
    });

    it('is told of a catalog that changed under the open reader, and only then', async () => {
        await deviceWith(deployOf('one'));
        const told = vi.fn();
        await open(deployOf('one'));
        await seedEnhancements(told);
        expect(told).not.toHaveBeenCalled();
        await open(deployOf('one', 'now with a description'));
        await seedEnhancements(told);
        expect(told).toHaveBeenCalledTimes(1);
        expect((await db.translations.get('KJV'))?.description).toBe('now with a description');
    });

    it('goes on when the connection is back, and only if something was left', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'manifest.json': 'offline' });
        await seedEnhancements();
        answers = { 'places-two.json': 'offline' };
        await resumeEnhancements();
        expect(await text('KJV')).toEqual(['KJV two 1', 'KJV two 2']);
        expect(seedStatus.failures.map((f) => f.dataset)).toEqual(['Places']);

        answers = {};
        requests = [];
        await resumeEnhancements();
        expect(requests.map((r) => r.name)).toEqual(['manifest.json', 'places-two.json']);
        expect(seedStatus.failures).toEqual([]);
        expect((await getInstalledDataset('places'))?.recordCount).toBe(1);

        requests = [];
        await resumeEnhancements();
        expect(requests).toEqual([]);
    });

    it('goes on from a new manifest when the last one named files a deploy has replaced since', async () => {
        await deviceWith(deployOf('one'));
        await open(landedAfterManifest('two', 'three'));
        await seedEnhancements();
        expect(seedStatus.failures.map((f) => f.dataset)).toEqual(['KJV text', 'ASV text', 'Places', 'Events']);

        deploy = deployOf('three');
        await resumeEnhancements();
        expect(await text('KJV')).toEqual(['KJV three 1', 'KJV three 2']);
        expect((await getInstalledDataset('events'))?.version).toBe(version('three'));
        expect(seedStatus.failures).toEqual([]);
    });

    it('reports a dataset that fails once, however many ask for the run it failed in', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'places-two.json': 'offline' });
        await Promise.all([seedEnhancements(), seedEnhancements(), resumeEnhancements()]);
        // The last of them found the run over and one dataset left out, and tried that again
        expect(asked('places')).toHaveLength(2);
        expect(seedStatus.failures.map((f) => f.dataset)).toEqual(['Places']);
    });

    it('is updated although the screen that lists its catalog could not be refreshed', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two', 'now with a description'));
        await seedEnhancements(() => { throw new Error('the list could not be read'); });
        expect(await text('KJV')).toEqual(['KJV two 1', 'KJV two 2']);
        expect((await getInstalledDataset('events'))?.version).toBe(version('two'));
        expect(seedStatus.failures).toEqual([]);
    });

    it('says that a licence changed, though no translation did', async () => {
        await deviceWith(deployOf('one'));
        const corrected = deployOf('one');
        (corrected['manifest.json'] as DatasetManifest).resources[1].license.name = 'Public domain outside the United Kingdom';
        const told = vi.fn(async () => { expect((await getResources()).find((d) => d.resource.id === 'kjv')?.resource.license.name).toBe('Public domain outside the United Kingdom'); });
        await open(corrected);
        await seedEnhancements(told);
        expect(told).toHaveBeenCalledTimes(1);
    });
});

describe('a dataset the device lacks', () => {
    it('is on its way until the manifest is given up, and then can be tried again', async () => {
        await deviceWith(deployOf('one'));
        await db.datasets.delete('places');
        await vi.waitFor(() => expect(datasetStatus.isInstalled('places')).toBe(false));
        await open(deployOf('one'), { 'manifest.json': 'never' });
        const rest = seedEnhancements();
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(1));
        expect(datasetStatus.state('places')).toBe('loading');
        // The manifest alone says which commentaries there are, so none of them is known to be missing from the library
        expect(datasetStatus.state('commentary:catena-aurea')).toBe('loading');
        await silence();
        await rest;
        expect(datasetStatus.state('places')).toBe('failed');
        expect(datasetStatus.state('commentary:catena-aurea')).toBe('failed');

        answers = {};
        await retryDataset('places');
        expect((await getInstalledDataset('places'))?.recordCount).toBe(1);
        expect(datasetStatus.failed).not.toHaveProperty('places');

        await resumeEnhancements();
        expect(datasetStatus.state('commentary:catena-aurea')).toBe('absent');
    });

    it('is retried under the name it has now, when a deploy landed after the manifest was read', async () => {
        await deviceWith(deployOf('one'));
        await db.datasets.delete('places');
        await open(landedAfterManifest('one', 'two'));
        await seedEnhancements();
        expect(datasetStatus.failed).toHaveProperty('places');

        deploy = deployOf('two');
        await retryDataset('places');
        expect((await getInstalledDataset('places'))?.version).toBe(version('two'));
        expect(datasetStatus.failed).not.toHaveProperty('places');
    });
});

describe('a download from the Library', () => {
    /** The KJV is on the device and nothing else; the manifest at hand is the first deploy's, and the second one is live. */
    async function deployLandsWhileOpen() {
        await db.kv.put({ id: 'wantedTranslations', value: ['KJV'] });
        await open(deployOf('one'));
        await seedEnhancements();
        deploy = deployOf('two');
        requests = [];
    }

    it('gets the names a later deploy gave the files', async () => {
        await deployLandsWhileOpen();
        await installTranslation('ASV');
        expect(await text('ASV')).toEqual(['ASV two 1', 'ASV two 2']);
        expect((await db.kv.get('wantedTranslations'))?.value).toEqual(['KJV', 'ASV']);
    });

    it('takes the text and what the catalog says of it from one manifest, though a newer one came while it waited', async () => {
        await deployLandsWhileOpen();
        deploy = deployOf('two', 'as of two');
        let answer!: () => void;
        answers = { 'asv-verses-two-part1.json': { after: new Promise<void>((r) => { answer = r; }) } };
        const first = installTranslation('ASV');
        await vi.waitFor(() => expect(asked('asv')).toHaveLength(1));
        const waiting = installTranslation('ASV');
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(2));
        for (let i = 0; i < 5; i++) await db.kv.count();
        deploy = { ...deploy, ...deployOf('three', 'as of three') };
        const latest = installTranslation('ASV');
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(3));
        answer();
        await Promise.all([first, waiting, latest]);
        expect([await text('ASV'), (await db.translations.get('ASV'))?.description]).toEqual([['ASV three 1', 'ASV three 2'], 'as of three']);
    });

    it('goes by the manifest at hand when a new one cannot be had, whose files may well be there', async () => {
        await deployLandsWhileOpen();
        deploy = deployOf('one');
        answers = { 'manifest.json': 'offline' };
        await installTranslation('ASV');
        expect(await text('ASV')).toEqual(['ASV one 1', 'ASV one 2']);
    });
});

describe('a download that goes silent', () => {
    it('is given up and reported, and the ones after it still come', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'kjv-verses-two-part1.json': 'never', 'places-two.json': 'never' });
        const rest = seedEnhancements();
        await vi.waitFor(() => expect(asked('kjv')).toHaveLength(1));
        await silence();
        await vi.waitFor(() => expect(asked('places')).toHaveLength(1));
        await silence();
        await rest;
        expect(seedStatus.failures.map((f) => [f.dataset, f.message, f.kept])).toEqual([
            ['KJV text', 'SilentDownloadError: kjv-verses-two-part1.json: nothing arrived for 30 seconds', true],
            ['Places', 'SilentDownloadError: places-two.json: nothing arrived for 30 seconds', true],
        ]);
        expect([await text('KJV'), await text('ASV')]).toEqual([['KJV one 1', 'KJV one 2'], ['ASV two 1', 'ASV two 2']]);
        expect((await getInstalledDataset('events'))?.version).toBe('b2'.padEnd(12, '0'));
        expect(requests.every((r) => r.signal?.aborted)).toBe(true);
    });

    it('does not keep its translation from being removed, and is then no failure', async () => {
        await deviceWith(deployOf('one'));
        await open(deployOf('two'), { 'kjv-verses-two-part2.json': 'never' });
        await db.table('settings').put({ id: 'default', activeTranslation: 'ASV' });
        const rest = seedEnhancements();
        await vi.waitFor(() => expect(asked('kjv-verses-two-part2')).toHaveLength(1));

        await removeTranslation('KJV');
        expect(await getInstalledTranslationIds()).toEqual(['ASV']);
        await rest;
        expect(requests.filter((r) => r.name.includes('kjv')).every((r) => r.signal?.aborted)).toBe(true);
        expect([await text('KJV'), (await db.kv.get('wantedTranslations'))?.value]).toEqual([[], ['ASV']]);
        expect(seedStatus.failures).toEqual([]);
        expect(datasetStatus.queue.map((d) => d.id)).not.toContain('translation:kjv');
        expect((await getInstalledDataset('events'))?.version).toBe('b2'.padEnd(12, '0'));
    });
});

describe('a first install', () => {
    it.each<[string, typeof answers, RegExp]>([
        ['the manifest', { 'manifest.json': 'never' }, /could not be downloaded/],
        ['the translation', { 'kjv-verses-one-part2.json': 'never' }, /KJV text could not be installed/],
    ])('offers a retry once %s goes silent, and the retry starts over', async (_what, how, message) => {
        const first = open(deployOf('one'), how);
        const outcome = first.then(() => 'open', (err) => err);
        await vi.waitFor(() => expect(asked(Object.keys(how)[0])).toHaveLength(1));
        await silence();
        const err = await outcome;
        expect(err).toBeInstanceOf(CriticalSeedError);
        expect(err.message).toMatch(message);

        // Try again, in the same page
        answers = {};
        await seedCritical();
        expect(await text('KJV')).toEqual(['KJV one 1', 'KJV one 2']);
        await seedEnhancements();
        expect([seedStatus.failures, datasetStatus.failed]).toEqual([[], {}]);
        expect((await getInstalledDataset('events'))?.recordCount).toBe(1);
    });

    it('that a deploy cut across gets the new names with its retry', async () => {
        await expect(open(landedAfterManifest('one', 'two'))).rejects.toThrow(CriticalSeedError);
        deploy = deployOf('two');
        requests = [];
        await seedCritical();
        expect(requests.map((r) => r.name)).toEqual(['manifest.json', 'kjv-verses-two-part1.json', 'kjv-verses-two-part2.json']);
        expect(await text('KJV')).toEqual(['KJV two 1', 'KJV two 2']);
        // The rest of this start works from the manifest the retry read
        await seedEnhancements();
        expect(asked('manifest')).toHaveLength(1);
        expect((await getInstalledDataset('events'))?.version).toBe(version('two'));
    });

    it('does not carry the failure of the attempt before into its retry', async () => {
        await expect(open(deployOf('one'), { 'kjv-verses-one-part1.json': 'offline' })).rejects.toThrow(CriticalSeedError);
        expect([seedStatus.failures.map((f) => f.dataset), Object.keys(datasetStatus.failed)]).toEqual([['KJV text'], ['translation:kjv']]);

        let answer!: () => void;
        answers = { 'manifest.json': { after: new Promise<void>((r) => { answer = r; }) } };
        const retry = seedCritical();
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(2));
        expect([seedStatus.failures, datasetStatus.failed]).toEqual([[], {}]);
        answer();
        await retry;
        expect(seedStatus.failures).toEqual([]);
    });
});

describe('a deploy that lands between the manifest and its files, which keep their names (issue #441)', () => {
    /** The manifest is still the one before; every file is the new deploy's, with as many sound records. */
    const landed = (before: Release, now: Release) => ({ ...published(now), 'manifest.json': published(before)['manifest.json'] });
    const heldOf = async (id: string) => [await getInstalledDataset(id), id === 'places' ? await db.places.toArray() : await text(id.slice('translation:'.length).toUpperCase())];
    const ALL = ['translation:asv', 'translation:kjv', 'places', 'events'];
    const versions = async () => Promise.all(ALL.map(async (id) => (await getInstalledDataset(id))?.version));

    it.each<[string, () => Promise<unknown>]>([
        ['the next start', async () => { await open(published('three')); await seedEnhancements(); }],
        ['a retry of each', async () => { for (const id of ALL) await retryDataset(id); }],
        ['the connection coming back', () => resumeEnhancements()],
    ])('on a device that holds the datasets: every file is refused and every copy stays, and %s installs the new deploy', async (_what, again) => {
        await deviceWith(published('one'));
        const before = await Promise.all(ALL.map(heldOf));
        await open(landed('two', 'three'));
        await seedEnhancements();
        expect(seedStatus.failures.map((f) => [f.dataset, f.kept])).toEqual([['KJV text', true], ['ASV text', true], ['Places', true], ['Events', true]]);
        expect(seedStatus.failures.every((f) => f.message.includes('is not the file the manifest describes'))).toBe(true);
        expect(await Promise.all(ALL.map(heldOf))).toEqual(before);
        // One manifest from the plan to the last file
        expect(asked('manifest')).toHaveLength(1);

        deploy = published('three');
        await again();
        expect(await versions()).toEqual(ALL.map(() => version('three')));
        expect([await text('KJV'), await text('ASV')]).toEqual([['KJV three 1', 'KJV three 2'], ['ASV three 1', 'ASV three 2']]);
        expect(seedStatus.failures).toEqual([]);
    });

    it('on a first install: the text of the other deploy is not taken for this one, and trying again in the same page installs it', async () => {
        const err = await open(landed('one', 'two')).then(() => 'open', (e) => e);
        expect(err).toBeInstanceOf(CriticalSeedError);
        expect(seedStatus.failures.map((f) => [f.dataset, f.message, f.kept])).toEqual([['KJV text', expect.stringContaining('kjv-verses-part1.json is not the file the manifest describes'), false]]);
        expect(await getInstalledTranslationIds()).toEqual([]);

        deploy = published('two');
        await seedCritical();
        await seedEnhancements();
        expect(await text('KJV')).toEqual(['KJV two 1', 'KJV two 2']);
        expect(await Promise.all(['translation:kjv', 'places', 'events'].map(async (id) => (await getInstalledDataset(id))?.version))).toEqual([version('two'), version('two'), version('two')]);
        expect(seedStatus.failures).toEqual([]);
    });
});

describe('a retry while the background run is on its way', () => {
    it('works from the manifest of that run, which would otherwise come by later and put its older copy back', async () => {
        await deviceWith(deployOf('one'));
        await db.datasets.delete('places');
        let answer!: () => void;
        await open(deployOf('two'), { 'kjv-verses-two-part1.json': { after: new Promise<void>((r) => { answer = r; }) } });
        const rest = seedEnhancements();
        await vi.waitFor(() => expect(asked('kjv-verses-two-part1')).toHaveLength(1));

        // A deploy lands, and both sets of files can still be had
        deploy = { ...deployOf('two'), ...deployOf('three') };
        await retryDataset('places');
        expect((await getInstalledDataset('places'))?.version).toBe(version('two'));
        answer();
        await rest;
        expect(asked('manifest')).toHaveLength(1);
        expect(requests.map((r) => r.name).filter((name) => name.includes('three'))).toEqual([]);

        // With the run over, whoever asks gets the new one
        await db.datasets.delete('places');
        await retryDataset('places');
        expect((await getInstalledDataset('places'))?.version).toBe(version('three'));
    });

    it('does not install the same dataset twice', async () => {
        await deviceWith(deployOf('one'));
        await db.datasets.bulkDelete(['places', 'events']);
        let answer!: () => void;
        await open(deployOf('one'), { 'places-one.json': { after: new Promise<void>((r) => { answer = r; }) } });
        const retry = retryDataset('places');
        await vi.waitFor(() => expect(asked('places')).toHaveLength(1));
        const warned = vi.mocked(console.warn).mock.calls;
        warned.length = 0;
        const rest = seedEnhancements();
        // The people come before the places, and this deploy has none
        await vi.waitFor(() => expect(warned.flat().join()).toContain('"persons" is not in the deploy manifest'));
        for (let i = 0; i < 50; i++) await db.places.count();
        answer();
        await Promise.all([retry, rest]);
        expect(asked('places')).toEqual(['places-one.json']);
        expect(await db.places.count()).toBe(1);
        expect((await getInstalledDataset('events'))?.recordCount).toBe(1);
    });
});

const CATENA = 'commentary:catena-aurea';

/** The same deploy with a commentary, a lexicon and the cross-references, each a resource of its own. */
function fullDeployOf(release: Release): Record<string, unknown> {
    const files = deployOf(release);
    const manifest = files['manifest.json'] as DatasetManifest;
    const { version, contentHash } = manifest.datasets[0];
    const add = (id: string, of: ResourceDescriptor, record: object, rest: Partial<DatasetManifestEntry> = {}) => {
        const file = `${of.id}-${release}.json`;
        files[file] = [record];
        manifest.resources.push(of);
        manifest.datasets.push({ id, version, contentHash, bytes: 100, recordCount: 1, files: [file], resourceId: of.id, ...rest });
    };
    add('cross-references', resource('openbible', 'cross-references'), { id: 'x1', sourceVerse: 'Gen.1.1', targetVerse: 'John.1.1' });
    add('lexicon-greek', resource('strongs-greek', 'lexicon'), { id: 'G26', strongsNumber: 'G26', language: 'greek' });
    add(CATENA, resource('catena-aurea', 'commentary'), { id: 'john-1-1', startRef: 'John.1.1', endRef: 'John.1.2', content: `As of ${release}.` }, { contentFormat: 'codex-commentary-markdown/1' });
    for (const of of manifest.resources) of.version = `${of.id}-${release}`;
    return files;
}

// What a dataset is, whose work it is and under which terms is in its resource
// descriptor. With no network a commentary is found through it, and Credits
// has nothing else to go by.
describe('what a person installs by hand, after a start that got no manifest', () => {
    /** A device with a translation from a release before the commentary, and from before descriptors were stored. */
    async function startedWithoutManifest(over: Record<string, unknown>) {
        await deviceWith(deployOf('one'));
        await db.resources.clear();
        await db.datasets.toCollection().modify((d) => { delete d.resource; delete d.resourceId; });
        await open(over, { 'manifest.json': 'offline' });
        await seedEnhancements();
        expect(datasetStatus.state(CATENA)).toBe('failed');
        // The server answers again, and the browser has no event to say so
        answers = {};
    }
    const restartOffline = async () => {
        await open(deploy, { 'manifest.json': 'offline' });
        await seedEnhancements();
    };
    const commentaries = async () => (await getInstalledCommentaries()).map((c) => [c.datasetId, c.resource.version]);
    const reading = async () => (await getCommentaryForChapter('John', 1)).map((e) => e.content);
    const credited = async () => creditGroups(await getResources()).flatMap((g) => g.items).filter((i) => i.installed !== 'none').map((i) => i.resource.id).sort();
    /** What is on the device and has no description of its own, so that Credits gives the app's and says so. */
    const undescribed = async () => (await getResources(builtInResources)).filter((d) => d.installed === 'undescribed').map((d) => d.resource.id).sort();

    it('a commentary is listed, read and credited after a restart with no network', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        await retryDataset(CATENA);
        expect(await reading()).toEqual(['As of two.']);

        await restartOffline();
        expect(await commentaries()).toEqual([[CATENA, 'catena-aurea-two']]);
        expect(await reading()).toEqual(['As of two.']);
        expect(await credited()).toContain('catena-aurea');
    });

    it.each<[string, () => Promise<void>, string]>([
        ['the cross-references', () => retryDataset('cross-references'), 'openbible'],
        ['a lexicon', () => retryDataset('lexicon-greek'), 'strongs-greek'],
        ['a translation from the Library', async () => { await removeTranslation('ASV'); await installTranslation('ASV'); }, 'asv'],
        ['a translation whose update is tried again', () => retryDataset('translation:asv'), 'asv'],
    ])('%s: credited after a restart with no network, and so is what this deploy did not change; an older text has the words of the app itself', async (_what, install, id) => {
        const deployed = fullDeployOf('two'), before = deployOf('one');
        const manifest = deployed['manifest.json'] as DatasetManifest;
        const unchanged = (d: DatasetManifestEntry) => (SHARED.includes(d.id) ? (before['manifest.json'] as DatasetManifest).datasets.find((b) => b.id === d.id)! : d);
        await startedWithoutManifest({ ...before, ...deployed, 'manifest.json': { ...manifest, datasets: manifest.datasets.map(unchanged) } });
        expect([await credited(), await undescribed()]).toEqual([[], ['asv', 'kjv', 'theographic']]);
        await install();
        await restartOffline();
        expect(await credited()).toEqual([id, 'theographic'].sort());
        expect(await undescribed()).toEqual(['asv', 'kjv'].filter((t) => t !== id));
    });

    it('a commentary whose receipt and description cannot be stored is not installed either, says so, and can be tried again', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        const write = vi.spyOn(db.datasets, 'put').mockImplementation((() => Promise.reject(new DOMException('The disk is full', 'QuotaExceededError'))) as never);
        await retryDataset(CATENA);
        write.mockRestore();
        expect([await getInstalledDataset(CATENA), await commentaries()]).toEqual([undefined, []]);
        expect(datasetStatus.failed[CATENA]).toContain('The disk is full');

        await retryDataset(CATENA);
        await restartOffline();
        expect(await commentaries()).toEqual([[CATENA, 'catena-aurea-two']]);
    });

    it('a commentary is listed although the rest of the catalog could not be stored', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        const write = vi.spyOn(db.resources, 'bulkPut').mockRejectedValue(new Error('no'));
        await retryDataset(CATENA);
        write.mockRestore();
        await restartOffline();
        expect(await commentaries()).toEqual([[CATENA, 'catena-aurea-two']]);
    });

    it('and so is anything else, while what the device had before is described from the next start with a connection', async () => {
        await startedWithoutManifest({ ...deployOf('one'), ...fullDeployOf('one') });
        const write = vi.spyOn(db.datasets, 'update').mockRejectedValue(new Error('no'));
        await retryDataset('lexicon-greek');
        write.mockRestore();
        expect(datasetStatus.resourceCatalogStale).toBe(true);
        expect((await getInstalledDataset('lexicon-greek'))?.recordCount).toBe(1);
        await restartOffline();
        expect([await credited(), await undescribed()]).toEqual([['strongs-greek'], ['asv', 'kjv', 'theographic']]);

        await open(deploy);
        await seedEnhancements();
        await restartOffline();
        expect([(await credited()).length, await undescribed()]).toEqual([6, []]);
        expect(datasetStatus.resourceCatalogStale).toBe(false);
    });

    it('a removal asked for after a download wins, however long the descriptors take', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        let over = false;
        const busy = db.transaction('rw', db.resources, async () => { while (!over) await db.resources.count(); });
        requests = [];
        const download = installTranslation('ASV').catch(() => {});
        await vi.waitFor(() => expect(asked('manifest')).toHaveLength(1));
        for (let i = 0; i < 20; i++) await db.kv.count();
        const removal = removeTranslation('ASV');
        over = true;
        await Promise.all([busy, download, removal]);
        expect([await getInstalledTranslationIds(), await text('ASV')]).toEqual([['KJV'], []]);
    });

    it('a commentary cut short is not listed, and the next start with a connection brings all of it', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        answers = { 'catena-aurea-two.json': 'cut off' };
        await retryDataset(CATENA);
        expect(datasetStatus.failed).toHaveProperty([CATENA]);
        await restartOffline();
        expect([await commentaries(), await reading()]).toEqual([[], []]);

        await open(deploy);
        await seedEnhancements();
        await restartOffline();
        expect([await commentaries(), await reading()]).toEqual([[[CATENA, 'catena-aurea-two']], ['As of two.']]);
    });

    it('the text and what is said of it come from one manifest, though a deploy landed since the list was read', async () => {
        await startedWithoutManifest(fullDeployOf('two'));
        await getDataManifest();
        deploy = fullDeployOf('three');
        await retryDataset(CATENA);
        await restartOffline();
        expect([await commentaries(), await reading()]).toEqual([[[CATENA, 'catena-aurea-three']], ['As of three.']]);
    });
});

// The page may have been open since before a deploy, or hold an older
// manifest than another tab. A run brings the whole device in line with one
// manifest; what is installed by hand is one dataset, and everything else on
// the device stays the copy it was.
describe('what is said of the rest of the device, when one thing is installed by hand', () => {
    /** The version each resource is described at; two when the device holds parts of two. */
    const described = async () => {
        const versions: Record<string, string> = {};
        for (const { resource: { id, version } } of await getResources()) versions[id] = [versions[id], version.replace(`${id}-`, '')].filter(Boolean).sort().join(' and ');
        return versions;
    };
    const all = (release: Release, but: Record<string, string> = {}) => ({ asv: release, kjv: release, theographic: release, openbible: release, 'strongs-greek': release, 'catena-aurea': release, ...but });

    it.each<[string, () => Promise<void>, Record<string, string>]>([
        ['a retry', () => retryDataset('events'), { theographic: 'one and two' }],
        ['a download from the Library', async () => { await removeTranslation('ASV'); await installTranslation('ASV'); }, { asv: 'two' }],
    ])('stays as it was after a deploy: %s', async (_what, install, changed) => {
        await deviceWith(fullDeployOf('one'));
        deploy = fullDeployOf('two');
        await install();
        expect(await described()).toEqual(all('one', changed));
        expect((await getInstalledDataset(CATENA))?.version).toBe(version('one'));
    });

    it('is not taken back to an older deploy by a tab that still holds its manifest', async () => {
        await deviceWith(fullDeployOf('two'));
        await removeTranslation('ASV');
        resetDataManifest();
        deploy = fullDeployOf('one');
        await getDataManifest();
        answers = { 'manifest.json': 'offline' };
        await installTranslation('ASV');
        expect(await described()).toEqual(all('two', { asv: 'one' }));
    });

    it('nor is a text whose update did not arrive given the words for the new one', async () => {
        await deviceWith(fullDeployOf('one'));
        deploy = fullDeployOf('two');
        answers = { 'kjv-verses-two-part2.json': 'offline' };
        await retryDataset('translation:kjv');
        expect([await text('KJV'), await described()]).toEqual([['KJV one 1', 'KJV one 2'], all('one')]);
    });

    it('keeps the notice that the catalog may lag, which only a run that stored all of it takes away', async () => {
        await deviceWith(fullDeployOf('one'));
        await open(fullDeployOf('two'), { 'events-two.json': 'offline' });
        const write = vi.spyOn(db.resources, 'bulkPut').mockRejectedValue(new Error('no'));
        await seedEnhancements();
        write.mockRestore();
        expect(datasetStatus.resourceCatalogStale).toBe(true);
        answers = {};
        await retryDataset('events');
        expect((await described()).theographic).toBe('two');
        expect(datasetStatus.resourceCatalogStale).toBe(true);
        await resumeEnhancements();
        await open(deploy);
        await seedEnhancements();
        expect([datasetStatus.resourceCatalogStale, await described()]).toEqual([false, all('two')]);
    });
});
