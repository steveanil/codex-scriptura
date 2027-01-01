/**
 * Installed-dataset identity (issue #310, decision D1).
 *
 * One `datasets` row per manifest id the profile holds. Identity is
 * id + version + contentHash; a receipt with another recordCount than the
 * manifest's is not that copy, whatever it says. The Dexie
 * schema version no longer decides when a dataset re-seeds: on every boot
 * each row is compared with the deploy manifest and only mismatches are
 * replaced. Schema versions move only when the storage shape changes.
 */

import Dexie, { liveQuery, type EntityTable, type Observable, type Table } from 'dexie';
import type { CrossReference, DatasetManifestEntry, DatasetPart, InstalledDataset, LexiconEntry, ResourceDescriptor, StrongsPosting, Translation, VerseRecord } from '@codex-scriptura/core';
import { BOOKS, LEGACY_DATASET_VERSION, parseOsisId, strongsIndexDatasetId } from '@codex-scriptura/core';
import { db } from './database.js';

export type DatasetState = 'missing' | 'current' | 'stale' | 'legacy';

/** Compare a profile's row with the deploy's entry. Pure, so the states are unit-testable. */
export function compareDataset(installed: InstalledDataset | undefined, entry: DatasetManifestEntry): DatasetState {
    if (!installed) return 'missing';
    if (installed.version === LEGACY_DATASET_VERSION || installed.contentHash === null) return 'legacy';
    if (installed.version !== entry.version || installed.contentHash !== entry.contentHash) return 'stale';
    // v0.4.3 wrote the manifest's identity over whatever number of records had arrived
    if (installed.recordCount !== entry.recordCount) return 'stale';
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

/**
 * A receipt can stand over other rows than it was written for. A version from
 * before #445 wrote it without a look at them, so another tab that cleared
 * the table a moment earlier left it over none; and a tab may write on when
 * all is done, one with such a version or one in a browser without Web Locks.
 * So with its `plan`, a dataset has its rows counted the first time it is
 * looked at after an install, and never again. It takes about 0.3 s for the
 * cross-references, half of that for a translation and 20 ms for the others.
 * A mixture of two versions that has the right number of rows is not found.
 */
export async function getDatasetState(entry: DatasetManifestEntry, plan?: Pick<StreamInstallPlan<never>, 'tables' | 'stored'>): Promise<DatasetState> {
    const held = await db.datasets.get(entry.id);
    const state = compareDataset(held, entry);
    if (state !== 'current' || held?.counted || !plan) return state;
    let sound = false;
    try {
        return await db.transaction('rw', [...plan.tables, db.datasets], async () => {
            // Another tab may have replaced or removed the copy since
            const now = compareDataset(await db.datasets.get(entry.id), entry);
            if (now !== 'current') return now;
            if ((await plan.stored()) !== entry.recordCount) return 'missing';
            sound = true;
            await db.datasets.update(entry.id, { counted: true });
            return 'current';
        });
    } catch (err) {
        if (!sound) throw err;
        // The mark only saves the next start the count. A full disk that refuses it says nothing against the copy
        console.warn(`[datasets] ${entry.id}: its rows were counted, and that could not be stored:`, err);
        return 'current';
    }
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
    /** What sets a record apart from every other of its dataset. Two with the same key would be stored as one and counted as two, so they are refused. */
    keyOf: (record: T) => string;
    /** How many of the dataset's rows the device holds, and none of a neighbour's in the same table. */
    stored: () => Promise<number>;
    /** Runs in the last transaction with the identity row, e.g. to write a catalog record with the final count. */
    finish?: (recordCount: number) => Promise<unknown>;
    /**
     * An installed copy stays, whole and readable, until its replacement has
     * arrived and been checked; the two then change places in one transaction
     * and a failed write or a closed tab leaves the old one. The price: every
     * part in memory at once, and a read of these tables waits for the whole
     * swap. `true` is for data the reader must never be without; 'in-one-file'
     * for data that is in memory anyway when it arrives as a single file and
     * whose swap was measured to be short (issue #440). A plan without it
     * loses its old copy when the first part is written, not before.
     */
    keepUntilReplaced?: boolean | 'in-one-file';
    /** For data that is never rightly empty: an install of no records is refused even when the manifest says zero. */
    neverEmpty?: boolean;
    /**
     * Makes the check for one install. It is given each part's records in
     * order, before any of them is written, and answers why they may not be
     * installed, or null. One per install, so it can compare across parts.
     */
    refuse?: () => (records: T[]) => string | null;
};

const sameCopy = (a: InstalledDataset | undefined, b: InstalledDataset | undefined) =>
    a?.version === b?.version && a?.contentHash === b?.contentHash && a?.installedAt === b?.installedAt;

const receiptFor = (entry: DatasetManifestEntry, recordCount: number, resource: ResourceDescriptor | undefined): InstalledDataset => ({
    id: entry.id,
    version: entry.version,
    contentHash: entry.contentHash,
    installedAt: Date.now(),
    recordCount,
    ...(resource ? { resourceId: resource.id, resource } : {}),
});

/**
 * The parts of one install, each handed on only when it may be written
 * (issue #441). A record the plan refuses, one that comes twice, or a number
 * of records that is not the manifest's, throws. The number is checked with
 * the last part, so a dataset that came in one piece is refused before any
 * of it is stored.
 */
async function* checkedParts<T>(
    entry: DatasetManifestEntry,
    plan: StreamInstallPlan<T>,
    parts: AsyncIterable<DatasetPart<T>>,
    outcome: string,
): AsyncGenerator<DatasetPart<T>> {
    const refuse = plan.refuse?.();
    const fail = (reason: string) => { throw new Error(`${entry.id}: ${outcome}, because ${reason}`); };
    const sizes: Array<{ part: string; records: number }> = [];
    const keys = new Set<string>();
    const checkTotal = () => {
        const total = sizes.reduce((sum, { records }) => sum + records, 0);
        if (total !== entry.recordCount) {
            const each = sizes.length > 1 ? ` (${sizes.map(({ part, records }) => `${part}: ${records}`).join(', ')})` : '';
            fail(`it holds ${total} records and the manifest says ${entry.recordCount}${each}`);
        }
        if (total === 0 && plan.neverEmpty) fail('it holds no records');
    };
    for await (const part of parts) {
        const name = entry.files.length === part.count ? entry.files[part.index] : `part ${part.index + 1}`;
        const reason = refuse?.(part.records);
        if (reason) fail(`${name}: ${reason}`);
        for (const record of part.records) {
            const key = plan.keyOf(record);
            if (keys.has(key)) fail(`${name}: ${key} is in it twice`);
            keys.add(key);
        }
        sizes.push({ part: name, records: part.records.length });
        if (part.index + 1 === part.count) checkTotal();
        yield part;
    }
    // Again for a source that yielded no part, or stopped before its last
    checkTotal();
}

/**
 * Install a dataset part by part (issue #168): each part lands in its own
 * transaction and the identity row is written last. The whole dataset is
 * never in memory at once. An interruption after the first part leaves no
 * identity row, so the dataset reads as `missing` and is reinstalled from
 * scratch on the next boot; a half-written table is never mistaken for a
 * current one. The previous copy and its identity row go when the first
 * part has arrived and been checked, so an update that never gets that far
 * takes nothing away.
 *
 * An installed dataset whose plan says `keepUntilReplaced` is replaced
 * whole instead (see `replaceInstalled`): whatever goes wrong, the copy the
 * device holds stays as it was.
 *
 * Either way every part is checked before it is written (`checkedParts`), and
 * one that is refused fails the install, so no receipt is written.
 *
 * Two tabs may be at the same dataset (the callers keep them apart where the
 * browser can, see `withLock` in the app's seed.ts). A tab that finds the
 * other one's receipt stops there, and the receipt is written only over as
 * many rows as it vouches for: the other tab may have cleared the first parts
 * and gone away.
 *
 * `resource` is what the manifest says of the work the dataset is part of. It
 * goes on the receipt, so a copy and its description come and go as one.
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
    resource?: ResourceDescriptor,
): Promise<InstalledDataset | undefined> {
    const held = await db.datasets.get(entry.id);
    const whole = plan.keepUntilReplaced === 'in-one-file' ? entry.files.length === 1 : plan.keepUntilReplaced;
    if (held && whole) return replaceInstalled(entry, held, plan, parts, onProgress, resource);

    const removePrevious = async () => {
        await plan.clear();
        await db.datasets.delete(entry.id);
    };
    let removed = false;
    let recordCount = 0;
    for await (const part of checkedParts(entry, plan, parts, 'the install was refused')) {
        const theirs = await db.datasets.get(entry.id);
        if (theirs && (removed || !sameCopy(theirs, held))) return theirs;
        if (!removed) await db.transaction('rw', [...plan.tables, db.datasets], removePrevious);
        removed = true;
        recordCount += await db.transaction('rw', plan.tables, () =>
            plan.insertPart(part.records, (fraction) => onProgress?.((part.index + fraction) / part.count)));
        onProgress?.((part.index + 1) / part.count);
    }

    const row = receiptFor(entry, recordCount, resource);
    await db.transaction('rw', [...plan.tables, db.datasets], async () => {
        if (!removed) await removePrevious();
        await plan.finish?.(recordCount);
        const stored = await plan.stored();
        if (stored !== recordCount) throw new Error(`${entry.id}: the install was given up, because the device holds ${stored} of its ${recordCount} records; another tab may be at it too`);
        await db.datasets.put(row);
    });
    onProgress?.(1);
    return row;
}

/**
 * Replace an installed copy in one step. Every part is collected and the
 * whole is checked before the database is touched, and the one transaction
 * that follows either commits the new copy with its receipt or, on any
 * error, a row too few or a closed tab, leaves the old one with its own.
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
    resource?: ResourceDescriptor,
): Promise<InstalledDataset | undefined> {
    const records: T[] = [];
    for await (const part of checkedParts(entry, plan, parts, 'the update was refused and the installed copy kept')) {
        for (const record of part.records) records.push(record);
        // Collecting is the first half of the bar, writing the second
        onProgress?.((part.index + 1) / part.count / 2);
    }

    // Only Dexie calls are awaited in here; anything else would let the transaction commit early
    const row = await db.transaction('rw', [...plan.tables, db.datasets], async () => {
        const now = await db.datasets.get(entry.id);
        if (!sameCopy(now, held)) {
            console.log(`[datasets] ${entry.id}: the installed copy was ${now ? 'replaced' : 'removed'} in another tab; this update was not written`);
            return now;
        }
        await plan.clear();
        const recordCount = await plan.insertPart(records, (fraction) => onProgress?.((1 + fraction) / 2));
        await plan.finish?.(recordCount);
        const stored = await plan.stored();
        if (stored !== entry.recordCount) throw new Error(`${entry.id}: the update was given up and the installed copy kept, because the device would hold ${stored} of its ${entry.recordCount} records`);
        const receipt = receiptFor(entry, recordCount, resource);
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
        keyOf: (r) => r.id,
        stored: () => table.count(),
        keepUntilReplaced: 'in-one-file',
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

const KNOWN_BOOKS = new Set(BOOKS.map((b) => b.osisId));

const isVerseId = (id: string) => {
    const ref = parseOsisId(id);
    return ref !== undefined && KNOWN_BOOKS.has(ref.book) && ref.chapter > 0 && ref.verse > 0;
};

/** Install plan for the cross-references. One that does not lead from a verse to a verse is refused: nothing could open it. */
export function crossReferencePlan(): StreamInstallPlan<CrossReference> {
    return {
        ...wholeTablePlan(db.crossReferences),
        refuse: () => (records) => {
            const wrong = records.find((r) => !isVerseId(r.sourceVerse) || !isVerseId(r.targetVerse));
            return wrong ? `"${wrong.id}" leads from "${wrong.sourceVerse}" to "${wrong.targetVerse}", which are not two verses` : null;
        },
    };
}

/**
 * What is wrong with a verse record, or null when it can be read and found.
 * No limit on chapters or verses: translations number them differently, and
 * the pipeline checks that against each one's own reference.
 */
function verseProblem(v: VerseRecord, translationId: string): string | null {
    const text = (value: unknown) => typeof value === 'string' && value.length > 0;
    if (!text(v.osisId) || !text(v.book) || !text(v.text) || !Number.isInteger(v.chapter) || !Number.isInteger(v.verse)) return 'is not a complete verse';
    if (v.chapter < 1 || v.verse < 1) return 'has a chapter or verse number below 1';
    if (!KNOWN_BOOKS.has(v.book)) return `is in the unknown book "${v.book}"`;
    const reference = `${v.book}.${v.chapter}.${v.verse}`;
    if (v.osisId !== reference) return `contradicts itself: its fields say ${reference}`;
    if (v.translationId !== translationId || v.id !== `${translationId}.${reference}`) return `is filed as ${v.id} of ${v.translationId}`;
    if (v.verseEnd !== undefined && (!Number.isInteger(v.verseEnd) || v.verseEnd < v.verse)) return `starts at verse ${v.verse} and ends at verse ${v.verseEnd}`;
    return null;
}

/** The check for one install of a translation: every verse can be read and found. Records are counted across parts. */
function refuseVerses(translationId: string): (verses: VerseRecord[]) => string | null {
    let n = 0;
    return (verses) => {
        for (const v of verses) {
            n++;
            const problem = verseProblem(v, translationId);
            if (problem) return `record ${n} (${v.osisId || 'no reference'}) ${problem}`;
        }
        return null;
    };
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
        keyOf: (v) => v.osisId,
        stored: () => db.verses.where('translationId').equals(translation.id).count(),
        finish: (verseCount) => db.translations.put({ ...translation, verseCount }),
        keepUntilReplaced: true,
        neverEmpty: true,
        refuse: () => refuseVerses(translation.id),
    };
}

/** A translation's Strong's postings as a range of the primary key: deleted in one step, where an index deletes a few hundred rows at a time. */
const postingsOf = (translationId: string) =>
    db.strongsPostings.where('[translationId+strongsId]').between([translationId, Dexie.minKey], [translationId, Dexie.maxKey]);

/** Drop a translation's Strong's postings and their receipt. Call inside a transaction over `strongsPostings` and `datasets`. */
export async function clearStrongsIndex(translationId: string): Promise<void> {
    await postingsOf(translationId).delete();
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
        clear: () => postingsOf(translationId).delete(),
        insertPart: async (records) => {
            await db.strongsPostings.bulkPut(records.map((r) => ({ translationId, ...r })));
            return records.length;
        },
        keyOf: (r) => r.strongsId,
        stored: () => postingsOf(translationId).count(),
        keepUntilReplaced: 'in-one-file',
    };
}

const LEXICON_LETTER = { hebrew: 'H', greek: 'G' } as const;

/**
 * Install plan for one language of the Strong's lexicon; the two share a
 * table. Its rows are cleared as a range of the primary key, the ids that
 * start with the letter of the language, which is what keeps the swap short.
 * An id that breaks that rule would never be cleared again, so it is refused.
 */
export function lexiconPlan(language: keyof typeof LEXICON_LETTER): StreamInstallPlan<LexiconEntry> {
    const letter = LEXICON_LETTER[language];
    return {
        tables: [db.lexicon],
        clear: () => db.lexicon.where('id').startsWith(letter).delete(),
        insertPart: async (records) => { await db.lexicon.bulkPut(records); return records.length; },
        keyOf: (r) => r.id,
        stored: () => db.lexicon.where('id').startsWith(letter).count(),
        keepUntilReplaced: 'in-one-file',
        refuse: () => (records) => {
            const wrong = records.find((r) => typeof r.id !== 'string' || !r.id.startsWith(letter) || r.language !== language);
            return wrong ? `"${wrong.id}" (${wrong.language}) is no ${language} entry; their ids start with ${letter}` : null;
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
