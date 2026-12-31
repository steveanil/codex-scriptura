import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { DatasetManifestEntry } from '@codex-scriptura/core';
import { manifestSource, mapParts, hasShape, DatasetPartError } from './dataset-stream';

const entry: DatasetManifestEntry = {
    id: 'cross-references',
    version: 'abc',
    contentHash: 'abc'.padEnd(64, '0'),
    recordCount: 3,
    files: ['cross-references-part1.json', 'cross-references-part2.json'],
    resourceId: 'cross-references',
};

function fakeFetch(files: Record<string, unknown>, log: string[] = []): typeof fetch {
    return vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        const name = url.slice(url.lastIndexOf('/') + 1);
        log.push(name);
        if (!(name in files)) return new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response(JSON.stringify(files[name]), { status: 200 });
    }) as unknown as typeof fetch;
}

async function collect<T>(parts: AsyncIterable<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const p of parts) out.push(p);
    return out;
}

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('manifestSource', () => {
    it('ends every download it has begun when the stream is left early or cancelled', async () => {
        const signals: Record<string, AbortSignal> = {};
        const f = (async (input: string, init: RequestInit) => {
            const part = input.includes('part1') ? 'part1' : 'part2';
            signals[part] = init.signal!;
            return part === 'part1' ? new Response('[1, 2]') : new Promise<Response>(() => {});
        }) as unknown as typeof fetch;

        for await (const part of manifestSource<number>(entry, { fetchFn: f })) {
            expect(part.records).toEqual([1, 2]);
            expect(signals.part2.aborted).toBe(false);
            break;
        }
        await vi.waitFor(() => expect(signals.part2.aborted).toBe(true));

        const cancel = new AbortController();
        const all = collect(manifestSource<number>(entry, { fetchFn: f, cancel: cancel.signal }));
        await vi.waitFor(() => expect(signals.part2.aborted).toBe(false));
        cancel.abort(new Error('no longer wanted'));
        await expect(all).rejects.toThrow('no longer wanted');
        expect(signals.part2.aborted).toBe(true);
    });

    it('yields parts in manifest order with their position, never concatenating', async () => {
        const f = fakeFetch({ 'cross-references-part1.json': [1, 2], 'cross-references-part2.json': [3] });
        const parts = await collect(manifestSource<number>(entry, { fetchFn: f }));
        expect(parts).toEqual([
            { records: [1, 2], index: 0, count: 2 },
            { records: [3], index: 1, count: 2 },
        ]);
    });

    it('prefetches the next part while the current one is being consumed', async () => {
        const log: string[] = [];
        const f = fakeFetch({ 'cross-references-part1.json': [1, 2], 'cross-references-part2.json': [3] }, log);
        const gen = manifestSource<number>(entry, { fetchFn: f });
        await gen.next();
        expect(log).toEqual(['cross-references-part1.json', 'cross-references-part2.json']);
    });

    it('throws rather than yielding a truncated dataset when a part is missing', async () => {
        const f = fakeFetch({ 'cross-references-part1.json': [1, 2] });
        const gen = manifestSource<number>(entry, { fetchFn: f });
        await expect(gen.next()).resolves.toMatchObject({ value: { index: 0 } });
        await expect(gen.next()).rejects.toBeInstanceOf(DatasetPartError);
    });

    it('throws when a part is not a record array', async () => {
        const f = fakeFetch({ 'cross-references-part1.json': { not: 'array' }, 'cross-references-part2.json': [3] });
        await expect(collect(manifestSource(entry, { fetchFn: f }))).rejects.toThrow(/not a record array/);
    });

    it('checks the shape of each part\'s records', async () => {
        const f = fakeFetch({ 'cross-references-part1.json': [{ id: 'a', sourceVerse: 'x', targetVerse: 'y' }], 'cross-references-part2.json': [{ id: 'b' }] });
        const gen = manifestSource(entry, { fetchFn: f, shape: ['id', 'sourceVerse', 'targetVerse'] });
        await gen.next();
        await expect(gen.next()).rejects.toThrow(/lack the expected keys/);
    });

    it.each<[string, unknown]>([
        ['lacks a key', { id: 'x500', sourceVerse: 'Gen.1.1' }],
        ['has a key with nothing in it', { id: 'x500', sourceVerse: 'Gen.1.1', targetVerse: null }],
        ['is null', null],
        ['is not an object', 'Gen.1.1'],
    ])('a part whose 500th record %s is refused, and the file and the record are named (issue #441)', async (_what, bad) => {
        const records: unknown[] = Array.from({ length: 1000 }, (_, i) => ({ id: `x${i + 1}`, sourceVerse: 'Gen.1.1', targetVerse: 'Ps.1.1' }));
        records[499] = bad;
        const f = fakeFetch({ 'cross-references-part1.json': records, 'cross-references-part2.json': [] });
        await expect(collect(manifestSource(entry, { fetchFn: f, shape: ['id', 'sourceVerse', 'targetVerse'] })))
            .rejects.toThrow('cross-references: cross-references-part1.json records lack the expected keys (id, sourceVerse, targetVerse), first at record 500');
    });

    it("refuses another translation's file in a translation's place (issue #441)", async () => {
        const kjv: DatasetManifestEntry = {
            ...entry, id: 'translation:kjv', recordCount: 2, files: ['kjv-verses.json'], resourceId: 'kjv',
            translation: { id: 'KJV', name: 'King James Version', abbreviation: 'KJV', language: 'en', license: 'Public domain', description: '' },
        };
        const verse = (translation: string, n: number) => ({ translation, osisId: `Gen.1.${n}`, book: 'Gen', chapter: 1, verse: n, text: 'words' });
        const read = (verses: unknown[]) => collect(manifestSource(kjv, { fetchFn: fakeFetch({ 'kjv-verses.json': verses }), shape: ['osisId'] }));
        await expect(read([verse('KJV', 1), verse('WEB', 2)])).rejects.toThrow('translation:kjv: kjv-verses.json holds verses of WEB, first at record 2');
        expect(await read([verse('KJV', 1), verse('KJV', 2)])).toHaveLength(1);
    });

    it('yields nothing for an entry with no files', async () => {
        expect(await collect(manifestSource({ ...entry, files: [], recordCount: 0 }, { fetchFn: fakeFetch({}) }))).toEqual([]);
    });
});

describe('a manifest with the hash of every file (issue #441)', () => {
    const parts = ['[{"id":"a"},{"id":"b"}]', '[{"id":"c"}]'];
    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
    const hashed = { ...entry, fileHashes: parts.map(sha256) };
    /** A server that has these bytes under the names of the two parts. */
    const serving = (...bodies: string[]) => vi.fn(async (url: string) => new Response(bodies[url.includes('part1') ? 0 : 1])) as unknown as typeof fetch;
    const read = (e: DatasetManifestEntry, ...bodies: string[]) => collect(manifestSource<{ id: string }>(e, { fetchFn: serving(...bodies), shape: ['id'] }));
    const ids = (all: Array<{ records: Array<{ id: string }> }>) => all.map((p) => p.records.map((r) => r.id).join(''));
    afterEach(() => { vi.unstubAllGlobals(); });

    it('yields the files that are the ones it describes', async () => {
        expect(ids(await read(hashed, ...parts))).toEqual(['ab', 'c']);
    });

    it.each<[string, string[], number]>([
        ['another record in its place', [parts[0], '[{"id":"d"}]'], 2],
        ['one byte more, though it reads the same', [`${parts[0]} `, parts[1]], 1],
        ['the two parts in each other\'s place', [parts[1], parts[0]], 1],
        ['the app page of a host that does not have the file', ['<!doctype html>', parts[1]], 1],
    ])('refuses %s', async (_what, bodies, part) => {
        const failed = read(hashed, ...bodies);
        await expect(failed).rejects.toBeInstanceOf(DatasetPartError);
        await expect(failed).rejects.toThrow(`cross-references: cross-references-part${part}.json is not the file the manifest describes`);
    });

    it('takes any file when the manifest has no hashes, as one from an older deploy', async () => {
        expect(ids(await read(entry, parts[0], '[{"id":"d"}]'))).toEqual(['ab', 'd']);
    });

    it('takes any file where the browser offers no crypto.subtle, as on a page without https', async () => {
        vi.stubGlobal('crypto', {});
        expect(ids(await read(hashed, parts[0], '[{"id":"d"}]'))).toEqual(['ab', 'd']);
    });
});

describe('mapParts', () => {
    it('transforms records and keeps part positions', async () => {
        const f = fakeFetch({ 'cross-references-part1.json': [1, 2], 'cross-references-part2.json': [3] });
        const mapped = await collect(mapParts(manifestSource<number>(entry, { fetchFn: f }), (n) => n * 10));
        expect(mapped).toEqual([
            { records: [10, 20], index: 0, count: 2 },
            { records: [30], index: 1, count: 2 },
        ]);
    });
});

describe('hasShape', () => {
    it('requires an object carrying every key', () => {
        expect(hasShape({ id: 1, name: 'x' }, ['id', 'name'])).toBe(true);
        expect(hasShape({ id: 1 }, ['id', 'name'])).toBe(false);
        expect(hasShape('nope', ['id'])).toBe(false);
        expect(hasShape(null, [])).toBe(false);
    });
});
