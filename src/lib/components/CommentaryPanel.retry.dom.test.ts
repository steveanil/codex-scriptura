// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import type { DatasetManifest, DatasetManifestEntry, ResourceDescriptor } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';
import { resetDataManifest } from '$lib/data-manifest';
import { seedCritical, seedEnhancements } from '$lib/seed';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { seedStatus } from '$lib/stores/seedStatus.svelte';
import CommentaryPanel from './CommentaryPanel.svelte';
import CreditsSection from './settings/CreditsSection.svelte';

// Retry in the panel, with the real installer, database and status store:
// what it brings has to be there after a restart with no network. Only the
// server is a stand-in.

const resource = (id: string, type: ResourceDescriptor['type'], title: string): ResourceDescriptor => ({
    id, type, title, version: `${id}-r1`,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: title, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
});
const entry = (id: string, resourceId: string, rest: Partial<DatasetManifestEntry>): DatasetManifestEntry =>
    ({ id, version: 'a1'.padEnd(12, '0'), contentHash: 'a1'.padEnd(64, '0'), recordCount: 1, files: [`${resourceId}.json`], resourceId, ...rest });

const BIBLE = entry('translation:kjv', 'kjv', { translation: { id: 'KJV', name: 'King James Version', abbreviation: 'KJV', language: 'en', license: 'PD', description: '' } });
const CATENA = entry('commentary:catena-aurea', 'catena-aurea', { contentFormat: 'codex-commentary-markdown/1' });
const before: DatasetManifest = { format: 2, resources: [resource('kjv', 'translation', 'King James Version')], datasets: [BIBLE] };
const now: DatasetManifest = { format: 2, resources: [...before.resources, resource('catena-aurea', 'commentary', 'Catena Aurea')], datasets: [BIBLE, CATENA] };
const FILES: Record<string, unknown> = {
    'kjv.json': [{ translation: 'KJV', osisId: 'John.1.1', book: 'John', chapter: 1, verse: 1, text: 'In the beginning was the Word' }],
    'catena-aurea.json': [{ id: 'john-1-1', startRef: 'John.1.1', endRef: 'John.1.2', content: '> In the beginning.\n\n**Chrysostom.** While the others begin with the Incarnation.' }],
};

/** What the server answers: a manifest, 503 for everything, or no answer because there is no network. */
let server: DatasetManifest | 'busy' | 'gone' = before;
let requests: string[] = [];
const fakeFetch = vi.fn(async (input: string | URL | Request) => {
    const name = String(input).split('/').pop()!;
    requests.push(name);
    if (server === 'gone') throw new TypeError('Failed to fetch');
    if (server === 'busy') return new Response('Service unavailable', { status: 503 });
    return new Response(JSON.stringify(name === 'manifest.json' ? server : FILES[name]), { status: 200 });
});

/** The app is started, and the commentary opened on John 1. */
async function start(answers: typeof server): Promise<HTMLElement> {
    cleanup();
    server = answers;
    requests = [];
    resetDataManifest();
    seedStatus.failures.length = 0;
    datasetStatus.plan([]);
    await seedCritical();
    await seedEnhancements();
    return render(CommentaryPanel, { bookId: 'John', chapter: 1 }).container;
}
const passage = (c: HTMLElement) => vi.waitFor(() => expect(c.querySelector('.entry')?.textContent).toContain('While the others begin with the Incarnation.'));
const retry = async (c: HTMLElement) => {
    await vi.waitFor(() => expect(c.querySelector('[role="alert"] button')).not.toBeNull());
    requests = [];
    await fireEvent.click(c.querySelector('[role="alert"] button')!);
};
const credits = async () => {
    const { container } = render(CreditsSection);
    await vi.waitFor(() => expect(container.querySelector('.item')).not.toBeNull());
    return [...container.querySelectorAll('.item')].map((i) => `${i.querySelector('.t')!.textContent}${i.querySelector('.installed') ? ', installed' : ''}`);
};

beforeAll(() => {
    vi.stubGlobal('fetch', fakeFetch);
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await start(before);
    const c = await start('busy');
    await vi.waitFor(() => expect(c.querySelector('[role="alert"]')?.textContent).toContain('The library data could not be reached.'));
    server = now;
});
afterEach(cleanup);
afterAll(() => { vi.unstubAllGlobals(); });

describe('a commentary the panel\'s Retry installs, when the server is back and no other run has been', () => {
    it('is opened and credited after a restart with no network, and came with one manifest', async () => {
        const c = document.body.firstElementChild as HTMLElement;
        await retry(c);
        await passage(c);
        const asked = requests;

        await passage(await start('gone'));
        expect(await credits()).toEqual(['King James Version, installed', 'Catena Aurea, installed']);
        expect(asked).toEqual(['manifest.json', 'catena-aurea.json']);
    });

    it('is not taken for installed when what describes it could not be stored; it says so, and Retry puts it right', async () => {
        const c = document.body.firstElementChild as HTMLElement;
        const full = () => Promise.reject(new DOMException('The disk is full', 'QuotaExceededError'));
        const writes = [vi.spyOn(db.resources, 'bulkPut').mockImplementation(full as never), vi.spyOn(db.resources, 'put').mockImplementation(full as never)];
        await retry(c);
        await vi.waitFor(() => expect(c.querySelector('[role="alert"]')?.textContent).toMatch(/The Catena Aurea could not be loaded\..*The disk is full/s));
        expect(await db.datasets.get(CATENA.id)).toBeUndefined();

        writes.forEach((w) => w.mockRestore());
        await retry(c);
        await passage(c);
        await passage(await start('gone'));
        expect(await credits()).toContain('Catena Aurea, installed');
    });
});
