/**
 * Installed-dataset identity (issue #310, decision D1).
 *
 * One `datasets` row per manifest id the profile holds. Identity is
 * id + version + contentHash; recordCount is a sanity check. The Dexie
 * schema version no longer decides when a dataset re-seeds: on every boot
 * each row is compared with the deploy manifest and only mismatches are
 * replaced. Schema versions move only when the storage shape changes.
 */

import { liveQuery, type EntityTable, type Observable, type Table } from 'dexie';
import type { DatasetManifestEntry, DatasetPart, InstalledDataset, StrongsPosting, Translation, VerseRecord } from '@codex-scriptura/core';
import { LEGACY_DATASET_VERSION, strongsIndexDatasetId } from '@codex-scriptura/core';
import { db } from './database.js';

export type DatasetState = 'missing' | 'current' | 'stale' | 'legacy';

/** Compare a profile's row with the deploy's entry. Pure, so the states are unit-testable. */
export function compareDataset(installed: InstalledDataset | undefined, entry: DatasetManifestEntry): DatasetState {
    if (!installed) return 'missing';
    if (installed.version === LEGACY_DATASET_VERSION || installed.contentHash === null) return 'legacy';
    if (installed.version !== entry.version || installed.contentHash !== entry.contentHash) return 'stale';
    return 'current';
}

/** A table a dataset installs into (string primary key `id`); the app names tables through this rather than importing dexie itself. */
export type DatasetTable<T extends { id: string }> = EntityTable<T, 'id'>;

/** Every identity row, re-emitted whenever one is written or removed, so the UI can light features up as datasets land. */
export function observeInstalledDatasets(): Observable<InstalledDataset[]> {
    return liveQuery(() => db.datasets.toArray());
}

export async function getInstalledDataset(id: string): Promise<InstalledDataset | undefined> {
    return db.datasets.get(id);
}

export async function listInstalledDatasets(): Promise<InstalledDataset[]> {
    return db.datasets.toArray();
}

export async function getDatasetState(entry: DatasetManifestEntry): Promise<DatasetState> {
    return compareDataset(await db.datasets.get(entry.id), entry);
}

/** Drop a dataset's identity row (its records are the caller's business, e.g. removeTranslationData). */
export async function forgetDataset(id: string): Promise<void> {
    await db.datasets.delete(id);
}

/**
 * How one dataset's records land in the database. Transport-agnostic: the
 * parts come from any `AsyncIterable<DatasetPart<T>>` (split JSON today,
 * `.csdata` chunks later, one array in tests).
 */
export type StreamInstallPlan<T> = {
    /** Tables the install writes; locked for every transaction together with `datasets`. */
    tables: Table[];
    /** Remove the previous copy's rows, in the same transaction as its identity row. */
    clear: () => Promise<unknown>;
    /** Write one part's records inside the caller's transaction; `report` takes the fraction of this part written. Returns how many were written. */
    insertPart: (records: T[], report: (fraction: number) => void) => Promise<number>;
    /** Runs in the last transaction with the identity row, e.g. to write a catalog record with the final count. */
    finish?: (recordCount: number) => Promise<unknown>;
    /**
     * An installed copy stays, whole and readable, until its replacement has
     * arrived and been checked; the two then change places in one transaction.
     * The price is every part of the replacement in memory at once, so it is
     * for data the reader must never be without, not for the large shared
     * datasets (staging those is #440).
     */
    keepUntilReplaced?: boolean;
    /** Why these records may not replace an installed copy, or null. Asked with the whole replacement when `keepUntilReplaced` is set. */
    refuse?: (records: T[]) => string | null;
};

const receiptFor = (entry: DatasetManifestEntry, recordCount: number, resourceId: string | undefined): InstalledDataset => ({
    id: entry.id,
    version: entry.version,
    contentHash: entry.contentHash,
    installedAt: Date.now(),
    recordCount,
    ...(resourceId ? { resourceId } : {}),
});

/**
 * Install a dataset part by part (issue #168): the previous copy and its
 * identity row go in the first transaction, each part lands in its own,
 * and the identity row is written last. The whole dataset is never in
 * memory at once. An interruption at any point leaves no identity row, so
 * the dataset reads as `missing` and is reinstalled from scratch on the
 * next boot; a half-written table is never mistaken for a current one.
 *
 * An installed dataset whose plan says `keepUntilReplaced` is replaced
 * whole instead (see `replaceInstalled`): whatever goes wrong, the copy the
 * device holds stays as it was.
 *
 * Resolves to the receipt the device now holds for the dataset: the one just
 * written, or, when another tab replaced or removed the copy meanwhile,
 * that tab's receipt or undefined.
 */
export async function installDatasetStream<T>(
    entry: DatasetManifestEntry,
    plan: StreamInstallPlan<T>,
    parts: AsyncIterable<DatasetPart<T>>,
    onProgress?: (fraction: number) => void,
    resourceId?: string,
): Promise<InstalledDataset | undefined> {
    const held = plan.keepUntilReplaced ? await db.datasets.get(entry.id) : undefined;
    if (held) return replaceInstalled(entry, held, plan, parts, onProgress, resourceId);

    await db.transaction('rw', [...plan.tables, db.datasets], async () => {
        await plan.clear();
        await db.datasets.delete(entry.id);
    });

    let recordCount = 0;
    for await (const part of parts) {
        recordCount += await db.transaction('rw', plan.tables, () =>
            plan.insertPart(part.records, (fraction) => onProgress?.((part.index + fraction) / part.count)));
        onProgress?.((part.index + 1) / part.count);
    }

    const row = receiptFor(entry, recordCount, resourceId);
    await db.transaction('rw', [...plan.tables, db.datasets], async () => {
        await plan.finish?.(recordCount);
        await db.datasets.put(row);
    });
    onProgress?.(1);
    return row;
}

/**
 * Replace an installed copy in one step. Every part is collected and the
 * whole is checked before the database is touched, and the one transaction
 * that follows either commits the new copy with its receipt or, on any
 * error or a closed tab, leaves the old one with its own.
 *
 * `held` is the receipt of the copy being replaced. The callers' locks reach
 * no further than their own tab, so if another one updated or removed that
 * copy during the download, this writes nothing: it would undo a newer
 * update or bring back a translation the user has just removed.
 */
async function replaceInstalled<T>(
    entry: DatasetManifestEntry,
    held: InstalledDataset,
    plan: StreamInstallPlan<T>,
    parts: AsyncIterable<DatasetPart<T>>,
    onProgress?: (fraction: number) => void,
    resourceId?: string,
): Promise<InstalledDataset | undefined> {
    const records: T[] = [];
    for await (const part of parts) {
        for (const record of part.records) records.push(record);
        // Collecting is the first half of the bar, writing the second
        onProgress?.((part.index + 1) / part.count / 2);
    }
    const reason = records.length !== entry.recordCount
        ? `it holds ${records.length} records and the manifest says ${entry.recordCount}`
        : plan.refuse?.(records);
    if (reason) throw new Error(`${entry.id}: the update was refused and the installed copy kept, because ${reason}`);

    // Only Dexie calls are awaited in here; anything else would let the transaction commit early
    const row = await db.transaction('rw', [...plan.tables, db.datasets], async () => {
        const now = await db.datasets.get(entry.id);
        if (now?.version !== held.version || now.contentHash !== held.contentHash || now.installedAt !== held.installedAt) {
            console.log(`[datasets] ${entry.id}: the installed copy was ${now ? 'replaced' : 'removed'} in another tab; this update was not written`);
            return now;
        }
        await plan.clear();
        const recordCount = await plan.insertPart(records, (fraction) => onProgress?.((1 + fraction) / 2));
        await plan.finish?.(recordCount);
        const receipt = receiptFor(entry, recordCount, resourceId);
        await db.datasets.put(receipt);
        return receipt;
    });
    onProgress?.(1);
    return row;
}

/** One array as a single-part stream, for datasets that arrive whole and for tests. */
export async function* singlePart<T>(records: T[]): AsyncGenerator<DatasetPart<T>> {
    yield { records, index: 0, count: 1 };
}

/** Write `records` in batches, reporting the fraction written after each. */
async function bulkPutBatched<T>(table: { bulkPut(items: T[]): PromiseLike<unknown> }, records: T[], batch: number, report: (fraction: number) => void): Promise<number> {
    for (let i = 0; i < records.length; i += batch) {
        await table.bulkPut(records.slice(i, i + batch));
        report(Math.min(1, (i + batch) / records.length));
    }
    return records.length;
}

const TABLE_BATCH = 10_000;

/** A dataset that owns a whole table: clear it, then write every part. */
export function wholeTablePlan<T extends { id: string }>(table: DatasetTable<T>): StreamInstallPlan<T> {
    return {
        tables: [table],
        clear: () => table.clear(),
        insertPart: (records, report) => bulkPutBatched(table, records, TABLE_BATCH, report),
    };
}

export function installWholeTable<T extends { id: string }>(
    entry: DatasetManifestEntry,
    table: DatasetTable<T>,
    records: T[],
    onProgress?: (fraction: number) => void,
): Promise<InstalledDataset | undefined> {
    return installDatasetStream(entry, wholeTablePlan(table), singlePart(records), onProgress);
}

const VERSE_BATCH = 5_000;

/** Why these verses may not replace an installed translation, or null when every one can be read and found. */
function refuseVerses(verses: VerseRecord[]): string | null {
    const text = (value: unknown) => typeof value === 'string' && value.length > 0;
    const ids = new Set<string>();
    for (const [i, v] of verses.entries()) {
        if (!text(v.osisId) || !text(v.book) || !text(v.text) || !Number.isInteger(v.chapter) || !Number.isInteger(v.verse)) {
            return `record ${i + 1} (${v.osisId || 'no reference'}) is not a complete verse`;
        }
        if (ids.has(v.id)) return `${v.osisId} is in it twice`;
        ids.add(v.id);
    }
    return null;
}

/**
 * Install plan for one translation: its verses, its cached search indexes
 * (they snapshot the verse set, so a stale cache surviving a replaced text
 * would answer searches from the old contents), its catalog verse count
 * (zeroed with the clear, so an interrupted install cannot advertise verses
 * it does not have) and, in the last transaction, the catalog record with
 * the final count. Other translations' caches are never touched.
 *
 * Its Strong's postings go with the verses they were derived from, receipt
 * included, so there is no moment when new verses can be searched through
 * old postings. The matching postings install separately afterwards.
 *
 * An installed translation is replaced whole or not at all, so a failed
 * update never leaves a reader without a Bible; its old postings and search
 * index stay beside the old verses.
 */
export function translationInstallPlan(translation: Translation): StreamInstallPlan<VerseRecord> {
    return {
        tables: [db.verses, db.translations, db.searchIndexes, db.strongsPostings],
        clear: async () => {
            await db.verses.where('translationId').equals(translation.id).delete();
            await db.searchIndexes.where('translationId').equals(translation.id).delete();
            await clearStrongsIndex(translation.id);
            await db.translations.update(translation.id, { verseCount: 0 });
        },
        insertPart: (records, report) => bulkPutBatched(db.verses, records, VERSE_BATCH, report),
        finish: (verseCount) => db.translations.put({ ...translation, verseCount }),
        keepUntilReplaced: true,
        refuse: refuseVerses,
    };
}

/** Drop a translation's Strong's postings and their receipt. Call inside a transaction over `strongsPostings` and `datasets`. */
export async function clearStrongsIndex(translationId: string): Promise<void> {
    await db.strongsPostings.where('translationId').equals(translationId).delete();
    await db.datasets.delete(strongsIndexDatasetId(translationId));
}

/**
 * Remove a translation's Strong's postings and their receipt, when it holds
 * either. Returns whether there was anything to remove, so a boot that finds
 * nothing writes nothing.
 */
export async function removeStrongsIndex(translationId: string): Promise<boolean> {
    return db.transaction('rw', [db.strongsPostings, db.datasets], async () => {
        const held = (await db.datasets.get(strongsIndexDatasetId(translationId))) !== undefined
            || (await db.strongsPostings.where('translationId').equals(translationId).first()) !== undefined;
        if (held) await clearStrongsIndex(translationId);
        return held;
    });
}

/** Install plan for one translation's Strong's postings (issue #166): its own rows only. */
export function strongsIndexPlan(translationId: string): StreamInstallPlan<StrongsPosting> {
    return {
        tables: [db.strongsPostings],
        clear: () => db.strongsPostings.where('translationId').equals(translationId).delete(),
        insertPart: async (records) => {
            await db.strongsPostings.bulkPut(records.map((r) => ({ translationId, ...r })));
            return records.length;
        },
    };
}

export function installTranslationDataset(
    entry: DatasetManifestEntry,
    translation: Translation,
    verses: VerseRecord[],
    onProgress?: (fraction: number) => void,
): Promise<InstalledDataset | undefined> {
    return installDatasetStream(entry, translationInstallPlan(translation), singlePart(verses), onProgress);
}
