/**
 * Streamed reads of a dataset (issue #168).
 *
 * A dataset arrives as parts: the split JSON files the manifest lists
 * today, `.csdata` chunks later. `manifestSource` yields one part at a
 * time, prefetching the next while the caller inserts the current one, so
 * at most two parts are in memory here (an installed translation's update
 * collects them all). The yielded shape is the seam between
 * transport and storage: `installDatasetStream` in the db package consumes
 * any `AsyncIterable<DatasetPart<T>>`.
 */

import type { DatasetManifestEntry, DatasetPart } from '@codex-scriptura/core';
import { fetchJsonAsset, WrongFileError } from './data-manifest';

export class DatasetPartError extends Error {
    constructor(readonly datasetId: string, readonly file: string, reason: string) {
        super(`${datasetId}: ${file} ${reason}`);
        this.name = 'DatasetPartError';
    }
}

export type SourceOptions = {
    fetchFn?: typeof fetch;
    /** Keys every record must carry, with something in them; every record of each part is checked (a malformed deploy must not seed durable garbage). */
    shape?: readonly string[];
    /** Aborting it drops the downloads and ends the stream with its reason. */
    cancel?: AbortSignal;
};

/** A record shape is plausible when it is an object with something under every required key. */
export function hasShape(record: unknown, shape: readonly string[]): boolean {
    if (!record || typeof record !== 'object') return false;
    return shape.every((key) => (record as Record<string, unknown>)[key] != null);
}

/** Why these records are not a part of the dataset, or null. What needs the whole dataset, its size first, is checked where it is installed. */
function wrongRecords(records: unknown[], entry: DatasetManifestEntry, shape: readonly string[] | undefined): string | null {
    const malformed = shape ? records.findIndex((r) => !hasShape(r, shape)) : -1;
    if (malformed !== -1) return `records lack the expected keys (${shape!.join(', ')}), first at record ${malformed + 1}`;
    // Every verse the pipeline writes names its translation. The seeder stamps its own over it, so this is the last place to see it
    const id = entry.translation?.id;
    const named = (r: unknown) => (r as { translation?: string } | null)?.translation;
    const foreign = id ? records.findIndex((r) => named(r) && named(r) !== id) : -1;
    return foreign === -1 ? null : `holds verses of ${named(records[foreign])}, first at record ${foreign + 1}`;
}

/**
 * Yield the parts of a manifest entry in order. A part that is missing,
 * malformed or not the file the manifest has the hash of throws rather than
 * yielding another dataset than was asked for, so the install it feeds
 * aborts before writing its receipt. What the device then holds is
 * installDatasetStream's business: an installed copy stays as it was, unless
 * a part before this one was already written over it; then the dataset reads
 * as missing and is reinstalled next boot.
 */
export async function* manifestSource<T>(entry: DatasetManifestEntry, opts: SourceOptions = {}): AsyncGenerator<DatasetPart<T>> {
    const { fetchFn = fetch, shape, cancel } = opts;
    const count = entry.files.length;
    // Whatever ends the stream early also ends the download that runs ahead of it
    const requests = new AbortController();
    const onCancel = () => requests.abort(cancel?.reason);
    cancel?.throwIfAborted();
    cancel?.addEventListener('abort', onCancel);
    const load = async (i: number): Promise<T[]> => {
        const file = entry.files[i];
        const records = await fetchJsonAsset<unknown>(file, fetchFn, requests.signal, entry.fileHashes?.[i]).catch((err) => {
            throw err instanceof WrongFileError ? new DatasetPartError(entry.id, file, 'is not the file the manifest describes') : err;
        });
        if (!records) throw new DatasetPartError(entry.id, file, `is missing or not JSON (${i + 1} of ${count})`);
        if (!Array.isArray(records)) throw new DatasetPartError(entry.id, file, 'is not a record array');
        const wrong = wrongRecords(records, entry, shape);
        if (wrong) throw new DatasetPartError(entry.id, file, wrong);
        return records as T[];
    };

    // A prefetch may reject before anyone awaits it; the no-op catch keeps
    // Node from reporting that as unhandled while the real await still throws.
    const prefetch = (i: number) => {
        const p = load(i);
        p.catch(() => {});
        return p;
    };
    try {
        let next: Promise<T[]> | null = count > 0 ? prefetch(0) : null;
        for (let i = 0; i < count; i++) {
            const records = await next!;
            // Start the next download before handing this part to the inserter
            next = i + 1 < count ? prefetch(i + 1) : null;
            yield { records, index: i, count };
        }
    } finally {
        cancel?.removeEventListener('abort', onCancel);
        requests.abort();
    }
}

/** Transform each part's records, keeping the part's position. */
export async function* mapParts<A, B>(parts: AsyncIterable<DatasetPart<A>>, fn: (record: A) => B): AsyncGenerator<DatasetPart<B>> {
    for await (const part of parts) {
        yield { ...part, records: part.records.map(fn) };
    }
}
