import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { DatasetManifest, ResourceDescriptor } from '@codex-scriptura/core';
import {
    findDataset,
    getDataManifest,
    isDatasetManifest,
    isDatasetManifestEntry,
    isResourceDescriptor,
    refreshDataManifest,
    resetDataManifest,
    translationCatalog,
    commentaryCatalog,
    fetchJsonAsset,
    SilentDownloadError,
    SILENCE_LIMIT_MS,
} from './data-manifest';

const resource = (id: string, type: ResourceDescriptor['type'], title: string): ResourceDescriptor => ({
    id,
    type,
    title,
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: title, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
    version: 'r1',
});

const manifest: DatasetManifest = {
    format: 2,
    resources: [resource('cross-references', 'cross-references', 'Cross-references'), resource('kjv', 'translation', 'King James Version')],
    datasets: [
        {
            id: 'cross-references',
            version: 'abc',
            contentHash: 'abc'.padEnd(64, '0'),
            recordCount: 3,
            files: ['cross-references-part1.json', 'cross-references-part2.json'],
            resourceId: 'cross-references',
        },
        {
            id: 'translation:kjv',
            version: 'def',
            contentHash: 'def'.padEnd(64, '0'),
            recordCount: 1,
            files: ['kjv-verses.json'],
            books: { Gen: 1 },
            translation: { id: 'KJV', name: 'King James Version', abbreviation: 'KJV', language: 'en', license: 'Public domain', description: '', strongs: true, aligned: true },
            resourceId: 'kjv',
        },
    ],
};

function fakeFetch(files: Record<string, unknown>): typeof fetch {
    return vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        const name = url.slice(url.lastIndexOf('/') + 1);
        if (!(name in files)) return new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response(JSON.stringify(files[name]), { status: 200 });
    }) as unknown as typeof fetch;
}

beforeEach(() => {
    resetDataManifest();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

/** A response whose body arrives in pieces, each after `gap` ms; without a last piece it never ends. */
function pieces(value: unknown, count: number, gap: number, ends = true): Response {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const size = Math.ceil(bytes.length / count);
    let i = 0;
    return new Response(new ReadableStream({
        async pull(controller) {
            await new Promise((r) => setTimeout(r, gap));
            if (i < (ends ? count : count - 1)) controller.enqueue(bytes.subarray(i * size, ++i * size));
            else if (ends) controller.close();
            else await new Promise(() => {});
        },
    }));
}

describe('a download (issue #596)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const records = Array.from({ length: 200 }, (_, id) => ({ id, name: 'Beth-lehem Ἰησοῦς' }));

    it('may take as long as it likes while something keeps arriving', async () => {
        const answer = fetchJsonAsset('places.json', async () => pieces(records, 60, SILENCE_LIMIT_MS - 1000));
        await vi.advanceTimersByTimeAsync(61 * SILENCE_LIMIT_MS);
        expect(await answer).toEqual(records);
    });

    it.each<[string, () => Promise<Response>]>([
        ['never answers', () => new Promise<Response>(() => {})],
        ['sends headers and no body', async () => pieces(records, 1, 0, false)],
        ['stops half way', async () => pieces(records, 2, 1000, false)],
    ])('is given up when it %s, and the request is dropped', async (_what, respond) => {
        let signal: AbortSignal | null | undefined;
        const outcome = fetchJsonAsset('places.json', (_url, init) => { signal = init?.signal; return respond(); }).catch((err) => err);
        await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
        expect(signal?.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1002);
        expect(signal?.aborted).toBe(true);
        expect(await outcome).toBeInstanceOf(SilentDownloadError);
    });
});

describe('a page that was asleep or held up for longer than the silence limit', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('reads what arrived meanwhile before it judges the download', async () => {
        // The timers that are due run first when the page wakes, and only then the bytes that were waiting
        const due: (() => void)[] = [];
        vi.stubGlobal('setTimeout', (fn: () => void) => due.push(fn));
        vi.stubGlobal('clearTimeout', (n: number | undefined) => { if (n) due[n - 1] = () => {}; });
        let body!: ReadableStreamDefaultController<Uint8Array>;
        const answer = fetchJsonAsset('places.json', async () => new Response(new ReadableStream({ start(c) { body = c; } })));
        await new Promise((r) => setImmediate(r));
        for (const fn of [...due]) fn();
        body.enqueue(new TextEncoder().encode('[1, 2]'));
        body.close();
        expect(await answer).toEqual([1, 2]);
    });

    describe('(the clock goes on, the timers do not)', () => {
        beforeEach(() => { vi.useFakeTimers(); });
        afterEach(() => { vi.useRealTimers(); });
        /** A download that has the headers and has waited `silent` ms for the first bytes when the lid is closed for `away` ms. */
        async function asleep(silent: number, away: number) {
            let signal: AbortSignal | null | undefined;
            let body!: ReadableStreamDefaultController<Uint8Array>;
            const outcome = fetchJsonAsset('places.json', async (_url, init) => { signal = init?.signal; return new Response(new ReadableStream({ start(c) { body = c; } })); }).catch((err) => err);
            await vi.advanceTimersByTimeAsync(silent);
            vi.setSystemTime(Date.now() + away);
            return { outcome, dropped: () => signal?.aborted, arrive: () => { body.enqueue(new TextEncoder().encode('[1, 2]')); body.close(); } };
        }

        it.each([[2000], [SILENCE_LIMIT_MS - 2000], [SILENCE_LIMIT_MS - 500]])('gives the connection the full limit again on waking, %i ms into the silence', async (silent) => {
            const { outcome, dropped, arrive } = await asleep(silent, 3_600_000);
            await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1);
            expect(dropped()).toBe(false);
            arrive();
            expect(await outcome).toEqual([1, 2]);
        });

        it('gives the download up all the same when nothing comes after that', async () => {
            const { outcome, dropped } = await asleep(SILENCE_LIMIT_MS / 2, 3_600_000);
            await vi.advanceTimersByTimeAsync(2 * SILENCE_LIMIT_MS);
            expect(dropped()).toBe(true);
            expect(await outcome).toBeInstanceOf(SilentDownloadError);
        });
    });

    it('is not what a hidden tab is, whose timers run up to a second late', async () => {
        vi.useFakeTimers();
        const outcome = fetchJsonAsset('places.json', () => new Promise<Response>(() => {})).catch((err) => err);
        await vi.advanceTimersByTimeAsync(1000);
        vi.setSystemTime(Date.now() + 1000);
        await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS - 1000);
        vi.useRealTimers();
        expect(await Promise.race([outcome, new Promise((r) => setTimeout(r, 50, 'still waiting'))])).toBeInstanceOf(SilentDownloadError);
    });
});

describe('refreshDataManifest', () => {
    const later: DatasetManifest = { ...manifest, datasets: [manifest.datasets[0]] };
    const answering = (...answers: unknown[]) => vi.fn(async () => {
        const next = answers.shift();
        if (next === undefined) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify(next));
    }) as unknown as typeof fetch;

    it('asks again although one is at hand, and what comes is the one everybody gets from then on', async () => {
        const f = answering(manifest, later);
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(await refreshDataManifest(f)).toEqual(later);
        expect(await getDataManifest(f)).toEqual(later);
        expect(f).toHaveBeenCalledTimes(2);
    });

    it('keeps the one at hand when no new one can be had', async () => {
        const f = answering(manifest);
        await getDataManifest(f);
        expect(await refreshDataManifest(f)).toEqual(manifest);
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(f).toHaveBeenCalledTimes(2);
    });

    it('is one request for all who ask while it is out, whichever way they ask', async () => {
        const f = answering(manifest, later);
        await getDataManifest(f);
        expect(await Promise.all([refreshDataManifest(f), getDataManifest(f), refreshDataManifest(f)])).toEqual([later, later, later]);
        expect(f).toHaveBeenCalledTimes(2);
    });
});

describe('getDataManifest', () => {
    it('does not keep a failure: the next to ask tries again, and those who ask together share one request', async () => {
        const answers = [() => Promise.reject(new TypeError('Failed to fetch')), async () => new Response('<h1>Accept the terms</h1>'), async () => new Response(JSON.stringify(manifest))];
        const f = vi.fn(() => answers.shift()!()) as unknown as typeof fetch;
        expect(await Promise.all([getDataManifest(f), getDataManifest(f)])).toEqual([null, null]);
        expect(f).toHaveBeenCalledTimes(1);
        expect(await getDataManifest(f)).toBeNull();
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(f).toHaveBeenCalledTimes(3);
    });

    it('fetches once and caches', async () => {
        const f = fakeFetch({ 'manifest.json': manifest });
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(await getDataManifest(f)).toEqual(manifest);
        expect(f).toHaveBeenCalledTimes(1);
    });

    it('is null when the host serves the SPA page instead of the manifest', async () => {
        expect(await getDataManifest(fakeFetch({}))).toBeNull();
    });

    it('rejects a manifest with an unexpected shape', async () => {
        expect(await getDataManifest(fakeFetch({ 'manifest.json': { format: 1, datasets: [] } }))).toBeNull();
        expect(isDatasetManifest({ format: 2, resources: [], datasets: [{ id: 'x' }] })).toBe(false);
        expect(isDatasetManifest({ format: 2, resources: [], datasets: 'nope' })).toBe(false);
        expect(isDatasetManifest({ format: 2, datasets: [] })).toBe(false);
        expect(isDatasetManifest(null)).toBe(false);
        expect(isDatasetManifest(manifest)).toBe(true);
    });

    it('rejects a manifest whose datasets name a resource it does not describe, or whose descriptor is incomplete (issue #51)', () => {
        expect(isDatasetManifest({ ...manifest, resources: [manifest.resources[0]] })).toBe(false);
        expect(isDatasetManifest({ ...manifest, resources: [...manifest.resources, { id: 'broken' }] })).toBe(false);
    });
});

describe('isResourceDescriptor', () => {
    const good = manifest.resources[1];

    it('accepts a complete descriptor', () => {
        expect(isResourceDescriptor(good)).toBe(true);
        expect(isResourceDescriptor({ ...good, author: 'x', publisher: 'y', description: 'z', language: 'en' })).toBe(true);
    });

    it('requires a known resource type', () => {
        expect(isResourceDescriptor({ ...good, type: 'commentary' })).toBe(true);
        expect(isResourceDescriptor({ ...good, type: 'blob' })).toBe(false);
        expect(isResourceDescriptor({ ...good, type: '' })).toBe(false);
    });

    it('requires a complete acquisition record on every source (issue #85)', () => {
        const source = good.provenance[0];
        const { acquisition: _a, ...noAcq } = source;
        expect(isResourceDescriptor({ ...good, provenance: [noAcq] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, acquisition: { ...source.acquisition, basis: 'stolen' } }] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, acquisition: { ...source.acquisition, basis: 'permission' } }] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, acquisition: { ...source.acquisition, basis: 'permission', permissionRecord: 'ledger:1' } }] })).toBe(true);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, acquisition: { ...source.acquisition, thirdPartyTranscriptionReused: 'no' } }] })).toBe(false);
    });

    it('accepts a provenance attribution or license notice only as a non-empty string', () => {
        const source = good.provenance[0];
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, attribution: 'Credit Example' }] })).toBe(true);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, attribution: '' }] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, licenseNotice: 'Copyright (c) 2011, Example' }] })).toBe(true);
        expect(isResourceDescriptor({ ...good, provenance: [{ ...source, licenseNotice: '' }] })).toBe(false);
    });

    it('requires id, type, title, version, a license with spdx and name, and at least one full provenance source', () => {
        for (const key of ['id', 'type', 'title', 'version', 'license', 'provenance'] as const) {
            const copy: Record<string, unknown> = { ...good };
            delete copy[key];
            expect(isResourceDescriptor(copy), `missing ${key}`).toBe(false);
        }
        expect(isResourceDescriptor({ ...good, license: { spdx: 'public-domain' } })).toBe(false);
        expect(isResourceDescriptor({ ...good, license: 'Public domain' })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ sourceId: 'x', name: 'x', url: '' , license: 'public-domain' }] })).toBe(false);
        expect(isResourceDescriptor({ ...good, provenance: [{ sourceId: 'x', name: 'x', url: 'https://x' }] })).toBe(false);
    });
});

describe('isDatasetManifestEntry', () => {
    const good = manifest.datasets[0];
    const without = (key: string) => {
        const copy: Record<string, unknown> = { ...good };
        delete copy[key];
        return copy;
    };

    it('accepts a complete entry', () => {
        expect(isDatasetManifestEntry(good)).toBe(true);
        expect(isDatasetManifestEntry(manifest.datasets[1])).toBe(true);
    });

    it('requires every identity field', () => {
        for (const key of ['id', 'version', 'contentHash', 'recordCount', 'files', 'resourceId']) {
            expect(isDatasetManifestEntry(without(key)), `missing ${key}`).toBe(false);
        }
        expect(isDatasetManifestEntry({ ...good, id: '' })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, version: '' })).toBe(false);
    });

    it('requires a 64-character SHA-256 hex hash', () => {
        expect(isDatasetManifestEntry({ ...good, contentHash: 'abc' })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, contentHash: 'G'.repeat(64) })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, contentHash: 'ABC'.padEnd(64, '0') })).toBe(false);
    });

    it('requires a non-negative integer record count', () => {
        expect(isDatasetManifestEntry({ ...good, recordCount: -1 })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, recordCount: 1.5 })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, recordCount: '3' })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, recordCount: 0 })).toBe(true);
    });

    it('refuses a translation of no records: there is no Bible without verses (issue #441)', () => {
        const kjv = manifest.datasets[1];
        expect(isDatasetManifestEntry({ ...kjv, recordCount: 0, books: {} })).toBe(false);
        expect(isDatasetManifest({ ...manifest, datasets: [good, { ...kjv, recordCount: 0, books: {} }] })).toBe(false);
        // A dataset that is not a text may have come out empty, as the genealogy does without its source
        expect(isDatasetManifestEntry({ ...good, id: 'genealogy', recordCount: 0 })).toBe(true);
    });

    it('takes the hashes of the files as optional, and then wants one SHA-256 for each (issue #441)', () => {
        const [a, b] = ['a', 'b'].map((c) => c.repeat(64));
        expect(isDatasetManifestEntry({ ...good, fileHashes: [a, b] })).toBe(true);
        for (const fileHashes of [[a], [a, b, a], [], [a, 'B'.repeat(64)], [a, null], a, null]) {
            expect(isDatasetManifestEntry({ ...good, fileHashes }), JSON.stringify(fileHashes)).toBe(false);
        }
    });

    it('accepts an absent or non-negative integer byte count only', () => {
        expect(isDatasetManifestEntry({ ...good, bytes: 1024 })).toBe(true);
        expect(isDatasetManifestEntry({ ...good, bytes: -1 })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, bytes: '1024' })).toBe(false);
    });

    it('requires a non-empty list of non-empty file names', () => {
        expect(isDatasetManifestEntry({ ...good, files: [] })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, files: ['a.json', ''] })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, files: [1] })).toBe(false);
    });

    it('requires a derivedFrom block, when present, to carry the source id and a full hash', () => {
        expect(isDatasetManifestEntry({ ...good, derivedFrom: { id: 'cross-references', contentHash: 'c'.repeat(64) } })).toBe(true);
        expect(isDatasetManifestEntry({ ...good, derivedFrom: { id: '', contentHash: 'c'.repeat(64) } })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, derivedFrom: { id: 'cross-references', contentHash: 'short' } })).toBe(false);
    });

    it('accepts a content format only as a non-empty string (issue #83)', () => {
        expect(isDatasetManifestEntry({ ...good, contentFormat: 'codex-commentary-markdown/1' })).toBe(true);
        expect(isDatasetManifestEntry({ ...good, contentFormat: '' })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, contentFormat: 1 })).toBe(false);
    });

    it('requires a translation block, when present, to carry an id', () => {
        expect(isDatasetManifestEntry({ ...good, translation: {} })).toBe(false);
        expect(isDatasetManifestEntry({ ...good, translation: { id: 'KJV' } })).toBe(true);
    });
});

describe('commentaryCatalog', () => {
    it('lists the datasets whose resource is a commentary, with the resource', () => {
        const mh = resource('matthew-henry', 'commentary', 'Matthew Henry');
        const m: DatasetManifest = {
            ...manifest,
            resources: [...manifest.resources, mh],
            datasets: [...manifest.datasets, { ...manifest.datasets[0], id: 'commentary:matthew-henry', files: ['mh.json'], resourceId: 'matthew-henry', contentFormat: 'codex-commentary-markdown/1' }],
        };
        expect(commentaryCatalog(m)).toEqual([{ entry: expect.objectContaining({ id: 'commentary:matthew-henry' }), resource: mh }]);
        expect(commentaryCatalog(manifest)).toEqual([]);
        expect(commentaryCatalog(null)).toEqual([]);
    });
});

describe('translationCatalog', () => {
    it('lists translation entries with their dataset id', () => {
        expect(translationCatalog(manifest)).toEqual([
            expect.objectContaining({ id: 'KJV', datasetId: 'translation:kjv', resourceId: 'kjv', strongs: true, aligned: true }),
        ]);
        expect(translationCatalog(null)).toEqual([]);
    });
});
