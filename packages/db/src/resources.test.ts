import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { DatasetManifest, DatasetManifestEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { db, describeInstalled, getInstalledResourceIds, getResource, getResources, syncResourceCatalog } from './index.js';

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

        expect((await getResources()).map((r) => r.id).sort()).toEqual(['kjv', 'web']);
        expect((await db.datasets.get('translation:kjv'))?.resourceId).toBe('kjv');
        expect((await db.datasets.get('strongs-index:kjv'))?.resourceId).toBe('kjv');
        expect(await db.datasets.get('translation:web')).toBeUndefined();
    });

    it('reports installed resources from the receipts that name them', async () => {
        await db.datasets.bulkPut([
            { id: 'translation:kjv', version: 'v1', contentHash: hash('a'), installedAt: 1, recordCount: 1, resourceId: 'kjv' },
            { id: 'strongs-index:kjv', version: 'v1', contentHash: hash('b'), installedAt: 1, recordCount: 1, resourceId: 'kjv' },
            { id: 'persons', version: 'v1', contentHash: hash('c'), installedAt: 1, recordCount: 1 },
        ]);
        expect([...(await getInstalledResourceIds())]).toEqual(['kjv']);
    });

    it('replaces a descriptor whose version moved', async () => {
        await syncResourceCatalog(manifest([resource('kjv', 'r1')], [entry('translation:kjv', 'kjv')]));
        await syncResourceCatalog(manifest([resource('kjv', 'r2')], [entry('translation:kjv', 'kjv')]));
        expect((await getResource('kjv'))?.version).toBe('r2');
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
        expect((await getResources()).map((r) => r.id).sort()).toEqual(['kjv', 'oeb', 'web']);

        await syncResourceCatalog(manifest([resource('kjv')], [entry('translation:kjv', 'kjv')]));
        expect((await getResources()).map((r) => r.id).sort()).toEqual(['kjv', 'web']);
    });
});

describe('describeInstalled, for one dataset installed by hand', () => {
    const receipt = (id: string, copy: string, resourceId?: string) => ({ id, version: 'v1', contentHash: hash(copy), installedAt: 1, recordCount: 1, ...(resourceId ? { resourceId } : {}) });
    const deploy = manifest([resource('kjv', 'new'), resource('web', 'new'), resource('people', 'new'), resource('ylt', 'new'), resource('oeb', 'new')],
        [entry('translation:kjv', 'kjv'), entry('translation:web', 'web'), entry('persons', 'people'), entry('places', 'people'), entry('translation:ylt', 'ylt'), entry('translation:oeb', 'oeb')]);
    const described = async () => Object.fromEntries((await getResources()).map((r) => [r.id, r.version]));

    it('describes it, and of the rest only what has no descriptor and is held in this very copy', async () => {
        await db.resources.bulkPut([resource('kjv', 'old'), resource('web', 'old')]);
        // The WEB is another copy, the YLT the same; of the people one dataset is and one is not; there is no OEB
        await db.datasets.bulkPut([receipt('translation:kjv', 'a', 'kjv'), receipt('translation:web', 'z', 'web'), receipt('persons', 'a'), receipt('places', 'z'), receipt('translation:ylt', 'a')]);
        await describeInstalled(deploy, 'translation:kjv');
        expect(await described()).toEqual({ kjv: 'new', web: 'old', ylt: 'new' });
        expect((await db.datasets.toArray()).map((r) => [r.id, r.resourceId])).toEqual([['persons', 'people'], ['places', undefined], ['translation:kjv', 'kjv'], ['translation:web', 'web'], ['translation:ylt', 'ylt']]);
    });

    it('changes nothing about it while the device holds another copy, or none', async () => {
        await db.resources.bulkPut([resource('web', 'old'), resource('oeb', 'old')]);
        await db.datasets.put(receipt('translation:web', 'z', 'web'));
        await describeInstalled(deploy, 'translation:web');
        await describeInstalled(deploy, 'translation:oeb');
        expect(await described()).toEqual({ web: 'old', oeb: 'old' });
    });
});
