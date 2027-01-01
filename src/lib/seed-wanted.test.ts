import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, RawVerse, ResourceDescriptor } from '@codex-scriptura/core';
import { translationDatasetId } from '@codex-scriptura/core';
import { db, getInstalledDataset, getInstalledTranslationIds } from '@codex-scriptura/db';
import { resetDataManifest } from './data-manifest';
import { installTranslation, removeTranslation, seedCritical, seedEnhancements } from './seed';
import { seedStatus } from './stores/seedStatus.svelte';

// The list of translations a device keeps up to date (issue #597): who may
// change it, and what a start does with one that does not match the device.
// Every test starts from an empty database; the texts are synthetic.

const IDS = ['ASV', 'KJV', 'WEB'];
const file = (id: string, release: string) => `${id.toLowerCase()}-verses-${release}.json`;

const resource = (id: string): ResourceDescriptor => ({
    id, type: 'translation', title: id, version: `${id}-r1`,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});

/** A deploy of every translation, one verse each. `release` is what tells one deploy from the next. */
function deployOf(release: 'one' | 'two', ids = IDS): Record<string, unknown> {
    const seed = release === 'one' ? 'a1' : 'b2';
    const datasets = ids.map((id): DatasetManifestEntry => ({
        id: translationDatasetId(id), version: seed.padEnd(12, '0'), contentHash: seed.padEnd(64, '0'), recordCount: 1, bytes: 100, files: [file(id, release)], resourceId: id.toLowerCase(),
        translation: { id, name: `${id} text`, abbreviation: id, language: 'en', license: 'PD', description: '' },
    }));
    const manifest: DatasetManifest = { format: 2, resources: ids.map((id) => resource(id.toLowerCase())), datasets };
    const verse = (id: string): RawVerse => ({ translation: id, osisId: 'Gen.1.1', book: 'Gen', chapter: 1, verse: 1, text: `${id} ${release}` });
    return { 'manifest.json': manifest, ...Object.fromEntries(ids.map((id) => [file(id, release), [verse(id)]])) };
}

let deploy: Record<string, unknown> | null = null;
/** Files whose answer waits on a promise, to stage a stall or what another tab does meanwhile. */
let gates: Record<string, Promise<unknown>> = {};
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    if (!deploy) throw new TypeError('Failed to fetch');
    await gates[name];
    return new Response(name in deploy ? JSON.stringify(deploy[name]) : '<!doctype html>', { status: 200 });
});
const asked = (id: string) => fakeFetch.mock.calls.filter(([url]) => String(url).includes(`${id.toLowerCase()}-verses`)).length;
/** A download that gets no answer while the test runs. It is let go afterwards, or the next test would wait for its lock. */
const endStalls: (() => void)[] = [];
const stall = (name: string) => { gates[name] = new Promise<void>((resolve) => { endStalls.push(resolve); }); };
const answer = () => { for (const end of endStalls.splice(0)) end(); };
let starting: Promise<unknown> = Promise.resolve();

/** Start the app the way the layout does, up to where the reader opens. No deploy: offline. */
async function start(over: Record<string, unknown> | null): Promise<void> {
    deploy = over;
    resetDataManifest();
    fakeFetch.mockClear();
    seedStatus.failures.length = 0;
    await seedCritical();
}
const opens = (over: Record<string, unknown>) => {
    starting = start(over);
    return Promise.race([starting.then(() => 'open'), new Promise((r) => setTimeout(r, 1500, 'still waiting'))]);
};

const list = async () => (await db.kv.get('wantedTranslations'))?.value;
const setList = (value: string[]) => db.kv.put({ id: 'wantedTranslations', value });
const text = async (id: string) => (await db.verses.get(`${id}.Gen.1.1`))?.text;

/** A device that holds these translations from the first deploy and has the reader set to `active`. */
async function deviceWith(ids: string[], active: string): Promise<void> {
    await db.table('settings').put({ id: 'default', activeTranslation: active });
    await setList([ids[0]]);
    await start(deployOf('one'));
    await seedEnhancements();
    for (const id of ids.slice(1)) await installTranslation(id);
    expect(await getInstalledTranslationIds()).toEqual([...ids].sort());
    expect(await list()).toEqual(ids);
}

/** Another tab: the same database under its own copy of every module. */
async function otherTab() {
    vi.resetModules();
    const tab = { ...(await import('./seed')), db: (await import('@codex-scriptura/db')).db };
    expect(tab.db).not.toBe(db);
    await tab.db.open();
    // A slow device: much can happen after the list is read. Further reads fill the time, because they keep a transaction open
    for (const { kv } of [db, tab.db]) {
        const get = kv.get.bind(kv) as unknown as (id: string) => Promise<unknown>;
        vi.spyOn(kv, 'get').mockImplementation((async (id: string) => {
            const record = await get(id);
            for (let i = 0; i < 200; i++) await kv.count();
            return record;
        }) as never);
    }
    return tab;
}

/** Let another tab act between two transactions of this one: after the first that leaves `when` true. */
function betweenTransactions(when: () => Promise<boolean>, act: () => Promise<unknown>): void {
    const transaction = db.transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(db, 'transaction').mockImplementation((async (...args: unknown[]) => {
        const result = await transaction(...args);
        if (await when()) {
            spy.mockRestore();
            await act();
        }
        return result;
    }) as never);
}

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
beforeEach(async () => {
    gates = {};
    await Promise.all(db.tables.map((t) => t.clear()));
});
afterEach(async () => {
    vi.restoreAllMocks();
    answer();
    await starting;
});
afterAll(() => { vi.unstubAllGlobals(); });

describe('removing a translation offline', () => {
    it('takes that one off the list and leaves the others, which the next online start updates', async () => {
        await deviceWith(['KJV', 'ASV', 'WEB'], 'KJV');
        await start(null);
        await removeTranslation('ASV');
        expect(await list()).toEqual(['KJV', 'WEB']);

        await start(deployOf('two'));
        await seedEnhancements();
        expect([await text('KJV'), await text('WEB'), await text('ASV')]).toEqual(['KJV two', 'WEB two', undefined]);
        expect(await list()).toEqual(['KJV', 'WEB']);
    });

    it('does not make the next online start wait for a KJV that was never on the device, nor download it', async () => {
        await deviceWith(['ASV', 'WEB'], 'ASV');
        await start(null);
        await removeTranslation('WEB');
        expect(await list()).toEqual(['ASV']);

        stall(file('KJV', 'two'));
        expect(await opens(deployOf('two'))).toBe('open');
        await seedEnhancements();
        expect(asked('KJV')).toBe(0);
        expect(await text('ASV')).toBe('ASV two');
    });
});

describe('a list that does not match the device', () => {
    it('gets back the installed translations it lost, and loses the KJV that took their place', async () => {
        await deviceWith(['ASV', 'WEB'], 'ASV');
        await setList(['KJV']);

        stall(file('KJV', 'two'));
        expect(await opens(deployOf('two'))).toBe('open');
        await seedEnhancements();
        expect(asked('KJV')).toBe(0);
        expect(await list()).toEqual(['ASV', 'WEB']);
        expect([await text('ASV'), await text('WEB')]).toEqual(['ASV two', 'WEB two']);
    });

    it('keeps the KJV that took their place once it is installed', async () => {
        await deviceWith(['ASV', 'KJV'], 'ASV');
        await setList(['KJV']);
        await start(deployOf('two'));
        await seedEnhancements();
        expect(await list()).toEqual(['KJV', 'ASV']);
        expect([await text('ASV'), await text('KJV')]).toEqual(['ASV two', 'KJV two']);
    });

    // An update by an earlier version removed the old copy first, so one that failed left the translation on the list alone
    it.each([['the KJV the reader is set to', 'KJV', 'ASV'], ['any other', 'WEB', 'ASV']])('%s, lost to a failed update, comes back behind the reader', async (_what, lost, held) => {
        await deviceWith([held, lost], lost);
        await db.datasets.delete(translationDatasetId(lost));
        await db.verses.where('translationId').equals(lost).delete();

        stall(file(lost, 'two'));
        expect(await opens(deployOf('two'))).toBe('open');
        const rest = seedEnhancements();
        await vi.waitFor(() => expect(asked(lost)).toBe(1));
        answer();
        await rest;
        expect(await text(lost)).toBe(`${lost} two`);
        expect(await list()).toEqual([held, lost]);
    });

    it('that names a translation the deploy no longer has leaves it installed and downloads nothing in its place', async () => {
        await deviceWith(['ASV'], 'ASV');
        stall(file('KJV', 'two'));
        expect(await opens(deployOf('two', ['KJV', 'WEB']))).toBe('open');
        await seedEnhancements();
        expect(asked('KJV')).toBe(0);
        expect([await text('ASV'), await list()]).toEqual(['ASV one', ['ASV']]);
    });
});

describe('settings on a device without a text (a lost database, issue #633)', () => {
    it('the translation they name is the one that downloads and opens', async () => {
        await db.table('settings').put({ id: 'default', activeTranslation: 'WEB' });
        await start(deployOf('one'));
        expect(await getInstalledTranslationIds()).toEqual(['WEB']);
        expect(await list()).toEqual(['WEB']);
    });

    it('the KJV does when they name one the deploy does not have', async () => {
        await db.table('settings').put({ id: 'default', activeTranslation: 'GONE' });
        await start(deployOf('one'));
        expect(await getInstalledTranslationIds()).toEqual(['KJV']);
    });
});

describe('a removal', () => {
    it('is not undone by the next start', async () => {
        await deviceWith(['KJV', 'WEB'], 'KJV');
        await removeTranslation('WEB');
        await start(deployOf('two'));
        await seedEnhancements();
        expect(asked('WEB')).toBe(0);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV'], ['KJV']]);
    });

    it('cut short while the text is being deleted leaves the translation in use, and the next start keeps it up to date', async () => {
        await deviceWith(['KJV', 'WEB'], 'KJV');
        vi.spyOn(db.translations, 'update').mockRejectedValueOnce(new Error('the tab was closed'));
        await expect(removeTranslation('WEB')).rejects.toThrow('the tab was closed');
        expect(await text('WEB')).toBe('WEB one');
        expect(await getInstalledDataset('translation:web')).toBeDefined();

        await start(deployOf('two'));
        await seedEnhancements();
        expect([await text('WEB'), await list()]).toEqual(['WEB two', ['KJV', 'WEB']]);
    });

    it('on a full disk, where the list cannot be written until the text is gone, is not undone either', async () => {
        await deviceWith(['KJV', 'WEB'], 'KJV');
        vi.spyOn(db.kv, 'put').mockRejectedValueOnce(new Error('the disk is full'));
        await removeTranslation('WEB').catch(() => {});
        await start(deployOf('two'));
        await seedEnhancements();
        expect(asked('WEB')).toBe(0);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV'], ['KJV']]);
    });
});

describe('two tabs', () => {
    it('each removing a translation at the same moment: both are gone from the list', async () => {
        await deviceWith(['KJV', 'ASV', 'WEB'], 'KJV');
        const other = await otherTab();
        await Promise.all([removeTranslation('ASV'), other.removeTranslation('WEB')]);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV'], ['KJV']]);
    });

    it('one installing while the other removes another: the list has the one and not the other', async () => {
        await deviceWith(['KJV', 'ASV'], 'KJV');
        const other = await otherTab();
        await Promise.all([installTranslation('WEB'), other.removeTranslation('ASV')]);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV', 'WEB'], ['KJV', 'WEB']]);
    });

    it('one removing what the other has just installed: it stays removed', async () => {
        await deviceWith(['KJV'], 'KJV');
        const other = await otherTab();
        betweenTransactions(async () => (await other.db.datasets.get('translation:web')) !== undefined, () => other.removeTranslation('WEB'));
        await installTranslation('WEB');
        expect(asked('WEB')).toBe(1);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV'], ['KJV']]);
    });

    it('one starting while the other is about to delete a translation: it is not listed again', async () => {
        await deviceWith(['KJV', 'WEB'], 'KJV');
        const other = await otherTab();
        let started = false;
        betweenTransactions(async () => true, async () => { await other.seedCritical(); started = true; });
        await removeTranslation('WEB');
        expect(started).toBe(true);
        expect([await list(), await getInstalledTranslationIds()]).toEqual([['KJV'], ['KJV']]);
    });

    it('one removing a translation while the other downloads its update: it stays removed', async () => {
        await deviceWith(['KJV', 'WEB'], 'KJV');
        const other = await otherTab();
        await start(deployOf('two'));
        gates[file('WEB', 'two')] = vi.waitFor(() => expect(asked('WEB')).toBe(1)).then(() => other.removeTranslation('WEB'));
        await seedEnhancements();
        expect([await list(), await getInstalledTranslationIds(), await text('WEB')]).toEqual([['KJV'], ['KJV'], undefined]);
        expect(seedStatus.failures).toEqual([]);
    });
});
