import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { db, describeInstalled, getResources, syncResourceCatalog } from './index.js';

const hash = (seed: string) => seed.padEnd(64, '0');
const entry = (id: string, resourceId: string): DatasetManifestEntry =>
    ({ id, version: 'v1', contentHash: hash('a'), recordCount: 1, files: [`${id}.json`], resourceId });
const resource = (id: string, version = 'r1'): ResourceDescriptor => ({
    id,
    type: 'translation',
    title: id.toUpperCase(),
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-text`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
    version,
});

/** "kjv r1 whole": what is said of each resource, at which version, and how that stands to the device. */
const said = async () => (await getResources()).map((d) => `${d.resource.id} ${d.resource.version} ${d.installed}`).sort();
const manifest = (resources: ResourceDescriptor[], datasets: DatasetManifestEntry[]): DatasetManifest => ({ format: 2, resources, datasets });

beforeEach(async () => {
    await db.resources.clear();
    await db.datasets.clear();
});

describe('syncResourceCatalog (issue #51)', () => {
    it('writes every shipped descriptor and stamps receipts with their resource', async () => {
        // A receipt from before descriptors existed, and one already stamped
        await db.datasets.bulkPut([
            { id: 'translation:kjv', version: 'v1', contentHash: hash('a'), installedAt: 1, recordCount: 1 },
            { id: 'strongs-index:kjv', version: 'v1', contentHash: hash('b'), installedAt: 1, recordCount: 1, resourceId: 'kjv' },
        ]);
        await syncResourceCatalog(manifest([resource('kjv'), resource('web')], [entry('translation:kjv', 'kjv'), entry('strongs-index:kjv', 'kjv'), entry('translation:web', 'web')]));

        // The postings are of another copy, and nothing was stored with them
        expect(await said()).toEqual(['kjv r1 part', 'web r1 none']);
        expect((await db.datasets.get('translation:kjv'))?.resourceId).toBe('kjv');
        expect((await db.datasets.get('strongs-index:kjv'))?.resourceId).toBe('kjv');
        expect(await db.datasets.get('translation:web')).toBeUndefined();
    });

    it('replaces a descriptor whose version moved', async () => {
        await syncResourceCatalog(manifest([resource('kjv', 'r1')], [entry('translation:kjv', 'kjv')]));
        await syncResourceCatalog(manifest([resource('kjv', 'r2')], [entry('translation:kjv', 'kjv')]));
        expect(await said()).toEqual(['kjv r2 none']);
    });

    it('says whether a descriptor came, changed or went, and writes none that did not', async () => {
        const kjv = (version: string) => manifest([resource('kjv', version)], [entry('translation:kjv', 'kjv')]);
        expect(await syncResourceCatalog(kjv('r1'))).toBe(true);
        const put = vi.spyOn(db.resources, 'bulkPut');
        expect(await syncResourceCatalog(kjv('r1'))).toBe(false);
        expect(put).not.toHaveBeenCalled();
        expect(await syncResourceCatalog(kjv('r2'))).toBe(true);
        expect(await syncResourceCatalog(manifest([resource('web')], [entry('translation:web', 'web')]))).toBe(true);
        expect(put.mock.calls.map(([rows]) => rows.map((r) => r.id))).toEqual([['kjv'], ['web']]);
        put.mockRestore();
    });

    it('drops a descriptor the deploy no longer ships, unless its content is still installed', async () => {
        await db.datasets.put({ id: 'translation:web', version: 'v1', contentHash: hash('c'), installedAt: 1, recordCount: 1, resourceId: 'web' });
        await syncResourceCatalog(manifest([resource('kjv'), resource('web'), resource('oeb')], [entry('translation:kjv', 'kjv'), entry('translation:web', 'web'), entry('translation:oeb', 'oeb')]));
        expect(await said()).toEqual(['kjv r1 none', 'oeb r1 none', 'web r1 undescribed']);

        await syncResourceCatalog(manifest([resource('kjv')], [entry('translation:kjv', 'kjv')]));
        expect(await said()).toEqual(['kjv r1 none', 'web r1 undescribed']);
    });
});

describe('what is said of a copy on the device (issue #634)', () => {
    const receipt = (id: string, copy: string, resource?: ResourceDescriptor) => ({ id, version: 'v1', contentHash: hash(copy), installedAt: 1, recordCount: 1, ...(resource ? { resourceId: resource.id, resource } : {}) });
    // Its copies are the ones with the hash "a"
    const deploy = manifest([resource('kjv', 'new'), resource('web', 'new'), resource('people', 'new'), resource('ylt', 'new'), resource('oeb', 'new')],
        [entry('translation:kjv', 'kjv'), entry('translation:web', 'web'), entry('persons', 'people'), entry('places', 'people'), entry('translation:ylt', 'ylt'), entry('translation:oeb', 'oeb')]);

    it('follows the manifest while that has this very copy, and stays as it is when that has another', async () => {
        await db.datasets.bulkPut([receipt('translation:kjv', 'a', resource('kjv', 'old')), receipt('translation:web', 'z', resource('web', 'old'))]);
        await syncResourceCatalog(deploy);
        expect(await said()).toEqual(['kjv new whole', 'oeb new none', 'people new none', 'web old whole', 'ylt new none']);
    });

    it('is the catalogue\'s when nothing was stored with it, and says so', async () => {
        await db.datasets.bulkPut([receipt('translation:kjv', 'a'), receipt('translation:web', 'z')]);
        await syncResourceCatalog(deploy);
        expect((await said()).filter((s) => !s.endsWith('none'))).toEqual(['kjv new whole', 'web new undescribed']);
    });

    it('is there once for each version a resource is held in', async () => {
        await db.datasets.bulkPut([receipt('persons', 'a', resource('people', 'old')), receipt('places', 'z', resource('people', 'old'))]);
        await syncResourceCatalog(deploy);
        expect((await said()).filter((s) => s.startsWith('people'))).toEqual(['people new part', 'people old part']);
        // The places arrive
        await db.datasets.put(receipt('places', 'a', resource('people', 'new')));
        expect((await said()).filter((s) => s.startsWith('people'))).toEqual(['people new whole']);
    });

    it('of an index goes with the text it was computed from', async () => {
        const indexed = { ...deploy, datasets: [...deploy.datasets, { ...entry('strongs-index:web', 'web'), derivedFrom: { id: 'translation:web', contentHash: hash('a') } }] };
        // The new verses did not arrive, and the new index is the same as the old
        await db.datasets.bulkPut([receipt('translation:web', 'z', resource('web', 'old')), receipt('strongs-index:web', 'a', resource('web', 'old'))]);
        await syncResourceCatalog(indexed);
        expect((await said()).filter((s) => s.startsWith('web'))).toEqual(['web old whole']);
        await db.datasets.put(receipt('translation:web', 'a', resource('web', 'new')));
        await describeInstalled(indexed, true);
        expect((await said()).filter((s) => s.startsWith('web'))).toEqual(['web new whole']);
    });

    it('comes from the app itself when neither the receipt nor the catalogue has it', async () => {
        await db.datasets.bulkPut([receipt('translation:kjv', 'z'), receipt('gone', 'z')]);
        const builtIn = { resources: [resource('kjv', 'app'), resource('web', 'app')], resourceOf: { 'translation:kjv': 'kjv', 'translation:web': 'web' } };
        const from = async () => (await getResources(builtIn)).map((d) => `${d.resource.id} ${d.resource.version} ${d.installed}`);
        expect(await from()).toEqual(['kjv app undescribed', 'web app none']);
        await syncResourceCatalog(deploy);
        expect(await from()).toContain('kjv new undescribed');
    });

    it('is written where nothing is said yet after an install by hand, and nowhere else: the manifest at hand may be an older one', async () => {
        await db.datasets.bulkPut([receipt('translation:kjv', 'a'), receipt('translation:web', 'z', resource('web', 'old')), receipt('translation:ylt', 'a', resource('ylt', 'old'))]);
        expect(await describeInstalled(deploy)).toBe(true);
        expect(await said()).toEqual(['kjv new whole', 'web old whole', 'ylt old whole']);
        const update = vi.spyOn(db.datasets, 'update');
        expect(await describeInstalled(deploy)).toBe(false);
        expect(update).not.toHaveBeenCalled();
        update.mockRestore();
    });
});
