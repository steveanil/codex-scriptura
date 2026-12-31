// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import type { DatasetManifest, DatasetManifestEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { db, syncResourceCatalog } from '@codex-scriptura/db';
import CreditsSection from './CreditsSection.svelte';

// The reader and Settings are open before a start has brought the resource
// descriptors in line with the deploy (issue #596), so Credits is on screen
// when they arrive. The database is real.

const resource = (id: string, license = 'Public domain'): ResourceDescriptor => ({
    id, type: 'translation', title: id.toUpperCase(), version: `${id}-r1`,
    license: { spdx: 'public-domain', name: license },
    provenance: [{ sourceId: `${id}-text`, name: id, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});
const entry = (id: string): DatasetManifestEntry => ({ id: `translation:${id}`, version: 'v1', contentHash: 'a'.repeat(64), recordCount: 1, files: [`${id}.json`], resourceId: id });
const manifest = (...resources: ResourceDescriptor[]): DatasetManifest => ({ format: 2, resources, datasets: resources.map((r) => entry(r.id)) });
const shown = (c: HTMLElement) => [...c.querySelectorAll('.item')].map((i) => [i.querySelector('.t')!.textContent, i.querySelector('.license')!.textContent, i.querySelector('.installed') !== null]);

beforeEach(async () => { await Promise.all([db.resources.clear(), db.datasets.clear()]); });
afterEach(cleanup);

describe('CreditsSection', () => {
    it('shows the descriptors that arrive while it is open', async () => {
        const { container } = render(CreditsSection);
        await vi.waitFor(() => expect(container.textContent).toContain('Nothing catalogued yet.'));
        await syncResourceCatalog(manifest(resource('kjv'), resource('web')));
        await vi.waitFor(() => expect(shown(container)).toEqual([['KJV', 'Public domain', false], ['WEB', 'Public domain', false]]));
        expect(container.textContent).not.toContain('Nothing catalogued yet.');
    });

    it('follows a corrected licence, and a translation that lands', async () => {
        await syncResourceCatalog(manifest(resource('kjv')));
        const { container } = render(CreditsSection);
        await vi.waitFor(() => expect(shown(container)).toEqual([['KJV', 'Public domain', false]]));
        await syncResourceCatalog(manifest(resource('kjv', 'Crown copyright in the United Kingdom')));
        await db.datasets.put({ id: 'translation:kjv', version: 'v1', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 1, resourceId: 'kjv' });
        await vi.waitFor(() => expect(shown(container)).toEqual([['KJV', 'Crown copyright in the United Kingdom', true]]));
    });

    it('says why when they cannot be read', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const read = vi.spyOn(db.resources, 'toArray').mockRejectedValue(new Error('IndexedDB is closed'));
        const { container } = render(CreditsSection);
        await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('IndexedDB is closed'));
        read.mockRestore();
        log.mockRestore();
    });
});
