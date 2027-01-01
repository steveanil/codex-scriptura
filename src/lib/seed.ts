import { clearBookMatrixCache } from './engines/graph';
import { db, clearTopicIndexCache, aggregatePlan, getInstalledTranslationIds, removeTranslationData, getKv, setKv, getSettings, getDatasetState, compareDataset, getInstalledDataset, listInstalledDatasets, installDatasetStream, wholeTablePlan, crossReferencePlan, translationInstallPlan, strongsIndexPlan, lexiconPlan, removeStrongsIndex, syncResourceCatalog, describeInstalled, commentaryPlan, type StreamInstallPlan, type DatasetTable, type AggregateId } from '@codex-scriptura/db';
import type { VerseRecord, Translation, Person, Place, BibleEvent, DictionaryEntry, CrossReference, Relationship, LexiconEntry, Topic, RawVerse, RawCommentaryEntry, DatasetManifest, DatasetManifestEntry, BookMatrixEntry, VerseDegree, StrongsPosting } from '@codex-scriptura/core';
import { strongsIndexDatasetId, COMMENTARY_CONTENT_FORMAT, toCommentaryEntry } from '@codex-scriptura/core';
import { seedStatus } from './stores/seedStatus.svelte';
import { datasetStatus } from './stores/datasetStatus.svelte';
import { getDataManifest, refreshDataManifest, findDataset, translationCatalog, commentaryCatalog, type TranslationCatalogEntry, type CommentaryCatalogEntry } from './data-manifest';
import { manifestSource, mapParts } from './dataset-stream';

/**
 * Boot seeding (issues #168, #244, #310).
 *
 * Two phases. `seedCritical` sees to what the reader needs to open, and the
 * layout awaits only that. A translation the device already holds is enough:
 * then it asks the network for nothing, not even the manifest, so nothing
 * the network does stands between a reader and their text (issue #596). A
 * device without one waits for the catalog and the active (or default)
 * translation. `seedEnhancements` then works in the background: the
 * manifest, the catalog, the updates of the translations on the device,
 * cross-references, genealogy, the lexicon, the topical index and the
 * Theographic entities; features that need one of those watch
 * `datasetStatus` and light up when it lands.
 *
 * Every dataset streams part by part through `installDatasetStream`, so
 * the whole of a 37 MB file is never in memory twice, and a failure leaves
 * the dataset `missing` for the next boot rather than half-trusted. What
 * the device already holds, a translation or a shared dataset that comes in
 * one file, is replaced whole or not at all, so a failed update leaves the
 * copy the reader has; the cross-references keep theirs until the first
 * part of the new one is in. The dataset receipt is the only thing that
 * means "installed"; rows without one are an interrupted install.
 */

/** Boot cannot continue: no complete translation to open the reader on. The layout shows the retry screen. */
export class CriticalSeedError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'CriticalSeedError';
    }
}

// ─── Dataset catalogue ─────────────────────────────────────
// Human labels for the boot screen and the keys every record must carry
// (a malformed deploy must not seed durable garbage).

type DatasetMeta = { label: string; shape: readonly string[] };

const SHARED_DATASETS: Record<string, DatasetMeta> = {
    'cross-references': { label: 'Cross-references', shape: ['id', 'sourceVerse', 'targetVerse'] },
    'book-matrix': { label: 'Book connections', shape: ['from', 'to', 'count'] },
    'verse-degrees': { label: 'Passage connection counts', shape: ['osisId', 'degree'] },
    genealogy: { label: 'Genealogy', shape: ['id', 'personFrom', 'personTo', 'type'] },
    'lexicon-hebrew': { label: "Strong's Hebrew lexicon", shape: ['id', 'strongsNumber', 'language'] },
    'lexicon-greek': { label: "Strong's Greek lexicon", shape: ['id', 'strongsNumber', 'language'] },
    'naves-topics': { label: 'Topical index', shape: ['id', 'name', 'sections'] },
    persons: { label: 'People', shape: ['id', 'name'] },
    places: { label: 'Places', shape: ['id', 'name'] },
    events: { label: 'Events', shape: ['id', 'name'] },
    dictionary: { label: 'Dictionary', shape: ['id', 'term'] },
};

/** Boot order of the shared datasets: what the reader shows first comes first. */
const SHARED_ORDER = ['cross-references', 'persons', 'places', 'events', 'dictionary', 'genealogy', 'lexicon-hebrew', 'lexicon-greek', 'naves-topics'];

const VERSE_SHAPE = ['osisId', 'book', 'chapter', 'verse', 'text'] as const;
const POSTING_SHAPE = ['strongsId', 'osisIds'] as const;
const COMMENTARY_SHAPE = ['id', 'startRef', 'endRef', 'content'] as const;

const strongsIndexLabel = (m: TranslationCatalogEntry) => `${m.abbreviation} Strong’s index`;

/**
 * The manifest entry `id` needs installed, or null when the installed copy
 * already matches the deploy (or the deploy has no such dataset). Identity
 * is id + version + contentHash (issue #310): a stale copy is replaced, and
 * a legacy row from the v30 backfill is replaced exactly once.
 *
 * `deploy` is handed down from whoever started the work, so a run that a
 * newer manifest arrives beside never takes the plan from one and the files
 * or the catalog record from another.
 */
async function pendingDataset(deploy: DatasetManifest, id: string, plan?: Parameters<typeof getDatasetState>[1]): Promise<DatasetManifestEntry | null> {
    const entry = findDataset(deploy, id);
    if (!entry) {
        console.warn(`[seed] Dataset "${id}" is not in the deploy manifest - skipping`);
        return null;
    }
    const state = await getDatasetState(entry, plan);
    if (state === 'current') return null;
    if (state !== 'missing') console.log(`[seed] ${id}: installed copy is ${state}, replacing with ${entry.version}`);
    return entry;
}

/**
 * Stream a manifest entry's parts into the database, and with them what the
 * same manifest says of their resource, reporting progress to the status
 * store. Resolves to the number of records installed, or null when another
 * tab removed the dataset during its update: that is no failure and nothing
 * is still to come, so it leaves this boot's plan.
 */
async function streamInstall<T>(
    deploy: DatasetManifest,
    entry: DatasetManifestEntry,
    plan: StreamInstallPlan<T>,
    parts: AsyncIterable<{ records: T[]; index: number; count: number }>,
    onProgress?: (fraction: number) => void,
): Promise<number | null> {
    datasetStatus.progress(entry.id, 0);
    const row = await installDatasetStream(entry, plan, parts, (fraction) => {
        datasetStatus.progress(entry.id, fraction);
        onProgress?.(fraction);
    }, deploy.resources.find((r) => r.id === entry.resourceId));
    if (!row) datasetStatus.drop(entry.id);
    return row?.recordCount ?? null;
}

// ─── Translations ──────────────────────────────────────────

function toVerseRecord(translationId: string) {
    return (v: RawVerse): VerseRecord => ({
        id: `${translationId}.${v.osisId}`,
        translationId,
        book: v.book,
        chapter: v.chapter,
        verse: v.verse,
        ...(v.verseEnd ? { verseEnd: v.verseEnd } : {}),
        osisId: v.osisId,
        text: v.text,
        ...(v.lemmas ? { lemmas: v.lemmas } : {}),
        ...(v.align ? { align: v.align } : {}),
        ...(v.wj ? { wj: v.wj } : {}),
        ...(v.notes ? { notes: v.notes } : {}),
    });
}

function catalogRecord(m: TranslationCatalogEntry, verseCount: number): Translation {
    return {
        id: m.id,
        name: m.name,
        abbreviation: m.abbreviation,
        language: m.language,
        license: m.license,
        description: m.description,
        ...(m.coverage ? { coverage: m.coverage } : {}),
        ...(m.strongs ? { strongs: true } : {}),
        ...(m.aligned ? { aligned: true } : {}),
        ...(m.strongsTagging ? { strongsTagging: m.strongsTagging } : {}),
        ...(m.strongsWithdrawn ? { strongsWithdrawn: true } : {}),
        resourceId: m.resourceId,
        verseCount,
    };
}

// The reader is live while datasets still stream in the background, so a
// boot refresh, an on-demand install, a retry and a removal of the same
// one can overlap. They serialize per translation (or shared dataset):
// whichever arrives later waits for the running operation. A removal does
// not wait for a download, which may be slow or stalled: it cancels those of
// the operations before it, and then runs after them and wins. Other tabs
// have their turns too (`inOneTab`).
type Queue = { settled: Promise<void>; downloads: AbortController };
const queues = new Map<string, Queue>();

/** A download that was dropped because its translation is being removed. Not a failure. */
class RemovedError extends Error {
    constructor(id: string) {
        super(`${id} was removed`);
        this.name = 'RemovedError';
    }
}

/** How long an operation waits for another tab at the same dataset. That tab may be frozen, so it then goes ahead. */
const OTHER_TAB_LIMIT_MS = 60_000;

/**
 * Run an operation while no other tab is at the same dataset. The operation
 * looks at what is installed when its turn has come, so what the other tab
 * has just brought is not downloaded again.
 *
 * It is a courtesy, not a guard: without Web Locks (a page served without
 * https) or after the limit the operation runs all the same, and
 * `installDatasetStream` writes no receipt over rows another tab has cleared.
 * A removal does not come through here, because it must not wait for another
 * tab's download. Only one of these locks is held at a time by an operation,
 * so two tabs cannot wait for each other.
 */
async function inOneTab<T>(id: string, cancel: AbortSignal, op: () => Promise<T>): Promise<T> {
    // Cancelled while it was queued in this tab: a removal is waiting behind it
    cancel.throwIfAborted();
    const locks = globalThis.navigator?.locks;
    if (!locks) return op();
    const waiting = new AbortController();
    const stop = () => waiting.abort();
    const timer = setTimeout(stop, OTHER_TAB_LIMIT_MS);
    cancel.addEventListener('abort', stop);
    const settle = () => {
        clearTimeout(timer);
        cancel.removeEventListener('abort', stop);
    };
    let turn = false;
    try {
        return await locks.request(`codex-scriptura:${id}`, { signal: waiting.signal }, () => {
            turn = true;
            settle();
            return op();
        });
    } catch (err) {
        if (turn) throw err;
        settle();
        cancel.throwIfAborted();
        return op();
    }
}

function withLock<T>(id: string, op: (cancel: AbortSignal) => Promise<T>, removes = false): Promise<T> {
    const before = queues.get(id);
    if (removes) before?.downloads.abort(new RemovedError(id));
    const downloads = before && !removes ? before.downloads : new AbortController();
    const run = () => op(downloads.signal);
    const result = (before?.settled ?? Promise.resolve()).then(() => (removes ? run() : inOneTab(id, downloads.signal, run)));
    const settled: Promise<void> = result.then(() => undefined, () => undefined);
    const queue = { settled, downloads };
    queues.set(id, queue);
    void settled.then(() => { if (queues.get(id) === queue) queues.delete(id); });
    return result;
}

/**
 * Seed a translation from the deploy's data files, part by part. Runs
 * inside the translation's lock.
 *
 * Throws when the data is missing or invalid - scripture text is core
 * data, and a missing verses file is a broken deployment, not a degraded
 * feature. Boot decides whether that is fatal (seedCritical) or a banner
 * (seedEnhancements); the on-demand path lets the Library surface it.
 */
async function seedTranslationLocked(deploy: DatasetManifest, manifest: TranslationCatalogEntry, cancel: AbortSignal, onProgress?: (fraction: number) => void): Promise<void> {
    const entry = await pendingDataset(deploy, manifest.datasetId, translationInstallPlan(catalogRecord(manifest, 0)));
    if (!entry) return;

    console.log(`[seed] Loading ${manifest.id}...`);
    seedStatus.step(`Loading ${manifest.name}…`);
    const parts = mapParts(manifestSource<RawVerse>(entry, { shape: VERSE_SHAPE, cancel }), toVerseRecord(manifest.id));
    const count = await streamInstall(deploy, entry, translationInstallPlan(catalogRecord(manifest, 0)), parts, onProgress);
    if (count !== null) console.log(`[seed] ${manifest.id}: ${count} verses loaded.`);
}

const seedTranslation = (deploy: DatasetManifest, manifest: TranslationCatalogEntry) =>
    withLock(manifest.id, (cancel) => seedTranslationLocked(deploy, manifest, cancel));

/**
 * Background refresh of a translation the plan listed as wanted. The plan
 * is a snapshot taken when the manifest arrived, and the reader is live while
 * the loop works through it, so the user may have removed this translation
 * before the loop reaches it. The wanted set is re-read inside the lock:
 * if a removal got the lock first it has already cleared the flag and this
 * skips; if this got the lock first the removal waits and then wins.
 * Manual installs do not come through here, since they install first and
 * add to the wanted set after.
 */
function seedWantedTranslation(deploy: DatasetManifest, manifest: TranslationCatalogEntry): Promise<void> {
    return withLock(manifest.id, async (cancel) => {
        const wanted = await getKv<string[]>(WANTED_KV);
        if (Array.isArray(wanted) && !wanted.includes(manifest.id)) {
            console.log(`[seed] ${manifest.id} is no longer wanted - skipping its background refresh`);
            datasetStatus.drop(manifest.datasetId);
            return;
        }
        await seedTranslationLocked(deploy, manifest, cancel);
    });
}

/**
 * Install a tagged translation's Strong's postings (issue #166). Runs
 * inside the translation's lock, after its verses.
 *
 * The postings are derived from one exact copy of the verses, so they are
 * installed only beside that copy: the installed translation must be the
 * manifest's, and the one it says they were built from. Replacing
 * or removing the translation has already deleted the previous postings
 * with the old verses, so a failed install here leaves Strong's search
 * empty for this translation, never answering from another text. A
 * translation whose own update failed keeps its old postings beside its
 * old verses.
 * Catalog-only and removed translations have no receipt and get nothing.
 */
async function seedStrongsIndexLocked(deploy: DatasetManifest, manifest: TranslationCatalogEntry, cancel: AbortSignal): Promise<void> {
    if (!manifest.strongs) {
        // A translation the deploy no longer tags (#562) keeps no postings, even when its verses did not change
        if (await removeStrongsIndex(manifest.id)) console.log(`[seed] ${manifest.id} is no longer Strong's-tagged - its index was removed`);
        return;
    }
    const id = strongsIndexDatasetId(manifest.id);
    const parent = await getInstalledDataset(manifest.datasetId);
    const entry = parent ? await pendingDataset(deploy, id, strongsIndexPlan(manifest.id)) : null;
    const verses = findDataset(deploy, manifest.datasetId)!;
    if (!parent || (entry && (compareDataset(parent, verses) !== 'current' || verses.contentHash !== entry.derivedFrom?.contentHash))) {
        datasetStatus.drop(id);
        return;
    }
    if (!entry) return;
    console.log(`[seed] Loading ${strongsIndexLabel(manifest)}...`);
    datasetStatus.begin(id, strongsIndexLabel(manifest), entry.bytes);
    const count = await streamInstall(deploy, entry, strongsIndexPlan(manifest.id), manifestSource<StrongsPosting>(entry, { shape: POSTING_SHAPE, cancel }));
    console.log(`[seed] ${strongsIndexLabel(manifest)}: ${count} postings loaded.`);
}

const seedStrongsIndex = (deploy: DatasetManifest, manifest: TranslationCatalogEntry) =>
    withLock(manifest.id, (cancel) => seedStrongsIndexLocked(deploy, manifest, cancel));

// ─── Shared datasets ───────────────────────────────────────

async function seedWholeTable<T extends { id: string }>(deploy: DatasetManifest, id: string, table: DatasetTable<T>, plan = wholeTablePlan(table)): Promise<void> {
    const entry = await pendingDataset(deploy, id, plan);
    if (!entry) return;
    const meta = SHARED_DATASETS[id];
    console.log(`[seed] Loading ${meta.label}...`);
    seedStatus.step(`Loading ${meta.label.toLowerCase()}…`);
    const count = await streamInstall(deploy, entry, plan, manifestSource<T>(entry, { shape: meta.shape }));
    // An empty array is a valid pipeline result (a missing optional source); it still records identity, or every boot would fetch it again
    console.log(`[seed] ${meta.label}: ${count} records loaded.`);
}

/** Two datasets share the lexicon table, told apart by `language`, so a replacement clears only its own rows. */
async function seedLexiconLanguage(deploy: DatasetManifest, lang: 'hebrew' | 'greek'): Promise<void> {
    const id = `lexicon-${lang}`;
    const entry = await pendingDataset(deploy, id, lexiconPlan(lang));
    if (!entry) return;
    console.log(`[seed] Loading ${SHARED_DATASETS[id].label}...`);
    seedStatus.step('Loading Strong’s lexicon…');
    const count = await streamInstall(deploy, entry, lexiconPlan(lang), manifestSource<LexiconEntry>(entry, { shape: SHARED_DATASETS[id].shape }));
    console.log(`[seed] Lexicon (${id}): ${count} entries loaded.`);
}

/** A precomputed aggregate (issue #38): stored whole under its manifest id. */
async function seedAggregate<T>(deploy: DatasetManifest, id: AggregateId): Promise<void> {
    const entry = await pendingDataset(deploy, id, aggregatePlan<T>(id));
    if (!entry) return;
    const meta = SHARED_DATASETS[id];
    console.log(`[seed] Loading ${meta.label}...`);
    seedStatus.step(`Loading ${meta.label.toLowerCase()}…`);
    const count = await streamInstall(deploy, entry, aggregatePlan<T>(id), manifestSource<T>(entry, { shape: meta.shape }));
    console.log(`[seed] ${meta.label}: ${count} records loaded.`);
}

/** One seeder per shared dataset, so each is its own failure boundary. */
/**
 * Run a seeder with an in-process cache built from its dataset dropped
 * before and after. After, because the old copy answers until it is
 * replaced and may have filled the cache again: this runs as soon as the
 * new receipt is in, and a consumer that receipt wakes has to read the
 * database first, so it is never handed the previous version.
 */
async function withCacheCleared(clear: () => void, seed: () => Promise<void>): Promise<void> {
    clear();
    try {
        await seed();
    } finally {
        clear();
    }
}

const SHARED_SEEDERS: Record<string, (deploy: DatasetManifest) => Promise<void>> = {
    'cross-references': (deploy) => seedWholeTable<CrossReference>(deploy, 'cross-references', db.crossReferences, crossReferencePlan()),
    'book-matrix': (deploy) => withCacheCleared(clearBookMatrixCache, () => seedAggregate<BookMatrixEntry>(deploy, 'book-matrix')),
    'verse-degrees': (deploy) => seedAggregate<VerseDegree>(deploy, 'verse-degrees'),
    persons: (deploy) => seedWholeTable<Person>(deploy, 'persons', db.persons),
    places: (deploy) => seedWholeTable<Place>(deploy, 'places', db.places),
    events: (deploy) => seedWholeTable<BibleEvent>(deploy, 'events', db.events),
    dictionary: (deploy) => seedWholeTable<DictionaryEntry>(deploy, 'dictionary', db.dictionary),
    genealogy: (deploy) => seedWholeTable<Relationship>(deploy, 'genealogy', db.relationships),
    'lexicon-hebrew': (deploy) => seedLexiconLanguage(deploy, 'hebrew'),
    'lexicon-greek': (deploy) => seedLexiconLanguage(deploy, 'greek'),
    'naves-topics': (deploy) => withCacheCleared(clearTopicIndexCache, () => seedWholeTable<Topic>(deploy, 'naves-topics', db.topics)),
};

/** Under the dataset's lock, so a retry and a run that has come round to it do not both write its table. */
const seedShared = (deploy: DatasetManifest, id: string) => withLock(id, () => SHARED_SEEDERS[id](deploy));

// ─── Commentaries (issue #83) ──────────────────────────────
// Discovered from the manifest by resource type, one dataset per
// commentary resource; nothing in the client names a commentary.

const seedCommentary = (deploy: DatasetManifest, c: CommentaryCatalogEntry) => withLock(c.entry.id, () => seedCommentaryLocked(deploy, c));

/**
 * Install one commentary resource's entries. Every record is validated
 * and stamped with its resource on the way in (toCommentaryEntry), so a
 * malformed entry aborts the install and the dataset stays missing rather
 * than half-seeded. A payload format this app cannot parse is refused
 * before anything is fetched.
 */
async function seedCommentaryLocked(deploy: DatasetManifest, { entry: catalogEntry, resource }: CommentaryCatalogEntry): Promise<void> {
    if (catalogEntry.contentFormat !== COMMENTARY_CONTENT_FORMAT) {
        throw new Error(`${resource.title} uses content format "${catalogEntry.contentFormat ?? 'none'}"; this version reads ${COMMENTARY_CONTENT_FORMAT}`);
    }
    const entry = await pendingDataset(deploy, catalogEntry.id, commentaryPlan(catalogEntry.resourceId));
    if (!entry) return;
    console.log(`[seed] Loading ${resource.title}...`);
    seedStatus.step(`Loading ${resource.title}…`);
    const parts = mapParts(manifestSource<RawCommentaryEntry>(entry, { shape: COMMENTARY_SHAPE }), (r) => toCommentaryEntry(r, entry.resourceId));
    const count = await streamInstall(deploy, entry, commentaryPlan(entry.resourceId), parts);
    console.log(`[seed] ${resource.title}: ${count} entries loaded.`);
}

// ─── Translation catalog and wanted set (issues #238, #311) ─

/**
 * Upsert catalog metadata for EVERY translation, installed or not: pickers
 * and the Translation Manager list the full catalog, and not-yet-downloaded
 * entries need a record to list. Also refreshes fields added in later app
 * versions on already-seeded profiles. verseCount is preserved for
 * installed translations and 0 marks catalog-only entries.
 *
 * While the device holds another copy than the manifest's, the record goes
 * on describing that copy, its name, licence and coverage included; the
 * install writes the new record with the new verses (issue #634). Only what
 * may be done with it can be taken away here: `strongs` and `aligned` are
 * never added to it, and how it was tagged (issue #576) is its own word,
 * where one from before it was declared may be limited but not called 'word'.
 *
 * Resolves to whether any record changed: the reader is open by now, and
 * has nothing to read again when none did.
 */
async function upsertCatalog(manifest: DatasetManifest, catalog: TranslationCatalogEntry[]): Promise<boolean> {
    let changed = false;
    for (const m of catalog) {
        try {
            const entry = findDataset(manifest, m.datasetId)!;
            await db.transaction('rw', db.translations, db.datasets, async () => {
                const existing = await db.translations.get(m.id);
                const state = await getDatasetState(entry);
                const otherCopy = state === 'stale' || state === 'legacy';
                const next = catalogRecord({
                    ...(otherCopy && existing ? existing : m),
                    datasetId: m.datasetId,
                    resourceId: m.resourceId,
                    strongsWithdrawn: m.strongsWithdrawn,
                    strongs: m.strongs && (!otherCopy || existing?.strongs),
                    aligned: m.aligned && (!otherCopy || existing?.aligned),
                    strongsTagging: otherCopy ? existing?.strongsTagging ?? (m.strongsTagging === 'word' ? undefined : m.strongsTagging) : m.strongsTagging,
                }, existing?.verseCount ?? 0);
                if (JSON.stringify(next) === JSON.stringify(existing)) return;
                await db.translations.put(next);
                changed = true;
            });
        } catch (err) {
            // Best effort: the reader opens on the record it has
            console.warn(`[seed] The catalog record of ${m.id} could not be refreshed:`, err);
        }
    }
    return changed;
}

// Which translations this profile wants installed, persisted in the kv
// table. Fresh profiles start with just the default so first boot doesn't
// download ~95MB of translations the user may never read; every other id
// is added once its translation is installed. The list is read, changed and
// written in one transaction, so another tab cannot come in between (issue #597).
const WANTED_KV = 'wantedTranslations';
const DEFAULT_WANTED = ['KJV'];

async function storedWanted(): Promise<string[] | undefined> {
    const stored = await getKv<string[]>(WANTED_KV);
    return Array.isArray(stored) ? stored : undefined;
}

/**
 * The list this start works from, and what the device holds. An installed
 * translation the list does not name is put (back) on it: a finished
 * removal leaves none, so the list is damaged or from before this feature,
 * or an install or a removal was cut short.
 *
 * The default is the one id that gets on the list without having been
 * installed: a fresh profile starts with it, and removing a translation
 * offline used to replace the whole list with it. Beside an installed
 * translation nobody is waiting for it, so unless it is the one the reader
 * is set to, it goes, rather than being downloaded unasked.
 */
async function reconcileWanted(catalog: TranslationCatalogEntry[], active: string | undefined): Promise<{ wanted: string[]; installed: string[] }> {
    return db.transaction('rw', db.kv, db.datasets, db.translations, async () => {
        const installed = await getInstalledTranslationIds();
        const stored = await storedWanted();
        let wanted = [...new Set([...(stored ?? []), ...installed])];
        if (installed.length > 0) {
            wanted = wanted.filter((id) => installed.includes(id) || id === active || !DEFAULT_WANTED.includes(id));
        } else if (!catalog.some((m) => wanted.includes(m.id))) {
            wanted = [...DEFAULT_WANTED];
        }
        if (wanted.join() !== stored?.join()) await setKv(WANTED_KV, wanted);
        return { wanted, installed };
    });
}

/** Put a translation that was just installed on the list, unless another tab has removed it since. */
async function addWantedTranslation({ id, datasetId }: TranslationCatalogEntry): Promise<void> {
    await db.transaction('rw', db.kv, db.datasets, async () => {
        const wanted = await storedWanted() ?? [];
        if (!wanted.includes(id) && await getInstalledDataset(datasetId)) await setKv(WANTED_KV, [...wanted, id]);
    });
}

/**
 * Download and seed one translation on demand (Settings Translation
 * Manager). Adds it to the wanted set so future boots keep it.
 * Throws on missing data files - the caller surfaces the error.
 */
export async function installTranslation(id: string, onProgress?: (fraction: number) => void): Promise<void> {
    const deploy = await manifestAskedFor();
    if (!deploy) throw new Error('the library data could not be reached');
    const manifest = translationCatalog(deploy).find((m) => m.id === id);
    if (!manifest) throw new Error(`Unknown translation '${id}'`);
    await withLock(id, async (cancel) => {
        await seedTranslationLocked(deploy, manifest, cancel, onProgress);
        await addWantedTranslation(manifest);
        // The translation is usable without its postings; a failure is theirs alone and the next boot retries
        await run(strongsIndexLabel(manifest), strongsIndexDatasetId(manifest.id), () => seedStrongsIndexLocked(deploy, manifest, cancel));
    });
    await describe(deploy);
}

/** Take one translation off the list and leave the rest of it alone. */
async function dropWantedTranslation(id: string): Promise<void> {
    await db.transaction('rw', db.kv, async () => {
        const wanted = await storedWanted();
        if (wanted?.includes(id)) await setKv(WANTED_KV, wanted.filter((w) => w !== id));
    });
}

/**
 * Remove an installed translation's verses, cached search indexes,
 * Strong's postings and identity rows, and take it off the wanted set.
 * Needs no manifest. UX guards (last installed, in use by a pane) belong to
 * the caller.
 *
 * The list comes first: cut short after it, the translation is still there
 * and the next start lists it again, where the other order would have it
 * downloaded again. It is not one transaction, because deleting the verses
 * takes 5 to 15 seconds and `kv` also keeps the scratch pad.
 */
export async function removeTranslation(id: string): Promise<void> {
    await withLock(id, async () => {
        await dropWantedTranslation(id).catch((err) => console.warn(`[seed] ${id} is still on the list, trying again after its removal:`, err));
        await removeTranslationData(id);
        // Again, for a write that failed on a full disk, or a start in another tab that found it installed and unlisted
        await dropWantedTranslation(id);
    }, true);
}

// ─── Boot orchestration ────────────────────────────────────

/**
 * The translation the reader opens with: the active one, else the default,
 * else whatever comes first. Picked from the installed ones when there are
 * any, so a missing one is never waited for; from the wanted set otherwise.
 */
export function pickCriticalTranslation(candidates: string[], active: string | undefined): string {
    if (active && candidates.includes(active)) return active;
    const fallback = DEFAULT_WANTED.find((id) => candidates.includes(id));
    return fallback ?? candidates[0];
}

/** What there is to install, in order: the translation the reader opens on first. */
type InstallPlan = { translations: TranslationCatalogEntry[]; commentaries: CommentaryCatalogEntry[]; catalogChanged: boolean };

/** Report a failed install against its own dataset, and say whether the device still holds an earlier copy of it. */
async function reportFailure(label: string, id: string, err: unknown): Promise<void> {
    console.error(`[seed] ${label} failed:`, err);
    const kept = await getInstalledDataset(id).then((receipt) => receipt !== undefined, () => false);
    seedStatus.fail(label, err, kept);
    datasetStatus.fail(id, err instanceof Error ? err.message : String(err));
}

/** Run one enhancement step; a failure is reported against its own dataset and never stops the next step. */
async function run(label: string, id: string, task: () => Promise<void>): Promise<void> {
    try {
        await task();
    } catch (err) {
        if (err instanceof RemovedError) datasetStatus.drop(id);
        else await reportFailure(label, id, err);
    }
}

/**
 * What this manifest says of the copies it has, after something was
 * installed; that brought its own words. By hand, for a device that no run
 * has described yet. At the end of a run `anew`, for an unchanged dataset
 * that was computed from one that arrived.
 */
async function describe(manifest: DatasetManifest, anew = false): Promise<void> {
    try {
        await describeInstalled(manifest, anew);
    } catch (err) {
        console.error('[seed] What the manifest says of the installed data could not be stored:', err);
        datasetStatus.setResourceCatalogStale(true);
    }
}

/**
 * Bring what the device knows in line with the deploy (the list of wanted
 * translations, the catalog, the resource descriptors) and work out what is
 * to be installed.
 */
async function planInstalls(manifest: DatasetManifest): Promise<InstallPlan> {
    const catalog = translationCatalog(manifest);
    const commentaries = commentaryCatalog(manifest);
    const active = (await getSettings().catch(() => undefined))?.activeTranslation;
    const { wanted, installed } = await reconcileWanted(catalog, active);
    let catalogChanged = await upsertCatalog(manifest, catalog);
    // Metadata, so a failure here must not stop the content below. What is said of a resource that is not
    // installed may then lag the catalog records just written, so surfaces prefer the latter
    try {
        if (await syncResourceCatalog(manifest)) catalogChanged = true;
        datasetStatus.setResourceCatalogStale(false);
    } catch (err) {
        console.error('[seed] Resource catalog sync failed:', err);
        datasetStatus.setResourceCatalogStale(true);
    }

    const first = pickCriticalTranslation(installed.length > 0 ? installed : wanted.filter((id) => catalog.some((m) => m.id === id)), active);
    const translations = [...catalog.filter((m) => m.id === first), ...catalog.filter((m) => wanted.includes(m.id) && m.id !== first)];

    // Tell the boot screen and the progress strip everything this run will install, in order
    const size = (id: string) => findDataset(manifest, id)?.bytes;
    const indexRows = (m: TranslationCatalogEntry) => {
        const id = strongsIndexDatasetId(m.id);
        return m.strongs && findDataset(manifest, id) ? [{ id, label: strongsIndexLabel(m), bytes: size(id) }] : [];
    };
    datasetStatus.plan([
        ...translations.flatMap((m) => [{ id: m.datasetId, label: m.name, bytes: size(m.datasetId) }, ...indexRows(m)]),
        ...Object.keys(SHARED_SEEDERS).map((id) => ({ id, label: SHARED_DATASETS[id].label, bytes: size(id) })),
        ...commentaries.map((c) => ({ id: c.entry.id, label: c.resource.title, bytes: c.entry.bytes })),
    ]);
    return { translations, commentaries, catalogChanged };
}

/**
 * Before the manifest has answered: the shared datasets this device lacks
 * are on their way as far as anyone knows, so the features that need them
 * say so rather than that the library has none. What else it has, the
 * commentaries, only the manifest says.
 */
async function expectMissing(): Promise<void> {
    const held = new Set((await listInstalledDatasets()).map((d) => d.id));
    datasetStatus.plan(Object.keys(SHARED_SEEDERS).filter((id) => !held.has(id)).map((id) => ({ id, label: SHARED_DATASETS[id].label })), false);
}

/**
 * Phase one: what the reader needs to open. A device that holds a complete
 * translation, even an old copy, opens on it without asking the network for
 * anything; the rest is phase two's. Otherwise this waits for the manifest
 * and the first translation for as long as they keep arriving, and throws a
 * CriticalSeedError when they do not: the layout then offers a retry
 * instead of an empty reader.
 */
export async function seedCritical(): Promise<void> {
    datasetStatus.watch();
    datasetStatus.setPhase('critical');
    if ((await getInstalledTranslationIds()).length > 0) {
        await expectMissing();
        datasetStatus.setPhase('enhancing');
        return;
    }

    // An earlier attempt's failures are no longer true
    datasetStatus.plan([]);
    for (const { dataset } of seedStatus.failures) seedStatus.retract(dataset);
    const manifest = await refreshDataManifest();
    if (!manifest) throw new CriticalSeedError('The library data could not be downloaded. Check your connection and try again.');

    const { translations: [critical] } = await planInstalls(manifest);
    let failure: unknown;
    if (critical) {
        try {
            await seedTranslation(manifest, critical);
        } catch (err) {
            failure = err;
            await reportFailure(critical.name, critical.datasetId, err);
        }
    }

    // Scripture is not degradable: without one complete translation the reader must not open
    if ((await getInstalledTranslationIds()).length === 0) {
        const name = critical?.name ?? 'The default translation';
        throw new CriticalSeedError(`${name} could not be installed, so there is nothing to read yet.`, { cause: failure });
    }
    datasetStatus.setPhase('enhancing');
}

/**
 * Re-run one dataset's install after a failure (the InlineError's retry).
 * A shared dataset re-runs its own seeder; a translation refreshes through
 * the wanted path so a removal in the meantime still wins. `ask` is for a
 * caller that has just read the manifest anew and goes on from that one.
 */
export async function retryDataset(id: string, ask: () => Promise<DatasetManifest | null> = manifestAskedFor): Promise<void> {
    const manifest = await ask();
    const entry = findDataset(manifest, id);
    if (!manifest || !entry) return;
    const catalog = translationCatalog(manifest);
    const translation = catalog.find((m) => m.datasetId === id);
    const indexOf = catalog.find((m) => strongsIndexDatasetId(m.id) === id);
    const commentary = commentaryCatalog(manifest).find((c) => c.entry.id === id);
    const label = translation?.name ?? (indexOf ? strongsIndexLabel(indexOf) : commentary?.resource.title ?? SHARED_DATASETS[id]?.label) ?? id;
    seedStatus.retract(label);
    datasetStatus.begin(id, label, entry.bytes);
    const task = translation ? () => seedWantedTranslation(manifest, translation)
        : indexOf ? () => seedStrongsIndex(manifest, indexOf)
        : commentary ? () => seedCommentary(manifest, commentary)
        : id in SHARED_SEEDERS ? () => seedShared(manifest, id)
        : undefined;
    if (!task) return;
    await run(label, id, task);
    await describe(manifest);
}

let updating: Promise<void> | null = null;

/** The last run did not get everything in: there was no manifest, or a dataset failed. */
let unfinished = true;

/**
 * The manifest for what a person asks for by hand. A new one, because this
 * page may have been open for days and a deploy may have renamed the files
 * since. While a run is at work its own serves: with a newer one here, the
 * run would come by later, find a copy it does not know and put the older
 * one back.
 */
const manifestAskedFor = () => (updating ? getDataManifest() : refreshDataManifest());

/**
 * Phase two, after the reader is live: fetch the manifest, then the update of
 * the translation the reader opened on, the remaining wanted translations and
 * every shared dataset, sequentially so the browser is never asked to insert
 * two datasets at once. Each dataset is its own step: one failing (missing
 * file, a download that went silent, quota, DB error) is reported against
 * that dataset alone and the rest still run.
 *
 * One run at a time, however late the manifest answers, and a run works
 * from one manifest to its end. Without one the device keeps what it has.
 * `onCatalog` is called when the catalog changed under the open reader.
 */
export function seedEnhancements(onCatalog?: () => unknown, ask = getDataManifest): Promise<void> {
    updating ??= installAll(ask, onCatalog).finally(() => { updating = null; });
    return updating;
}

/** The connection is back: run phase two again, from a new manifest, if the last run left something out. */
export async function resumeEnhancements(onCatalog?: () => unknown): Promise<void> {
    await updating?.catch(() => {});
    if (unfinished) await seedEnhancements(onCatalog, refreshDataManifest);
}

async function installAll(ask: typeof getDataManifest, onCatalog?: () => unknown): Promise<void> {
    // The retry screen is up: there is no reader to work behind
    if ((await getInstalledTranslationIds()).length === 0) return;
    unfinished = true;
    datasetStatus.setPhase('enhancing');
    try {
        const manifest = await ask();
        if (manifest) return await installFrom(manifest, onCatalog);
        console.warn('[seed] /data/manifest.json unavailable - staying with what is installed');
        for (const { id } of datasetStatus.remaining) datasetStatus.fail(id, 'The library data could not be reached.');
    } finally {
        datasetStatus.setPhase('done');
        seedStatus.step(null);
    }
}

async function installFrom(manifest: DatasetManifest, onCatalog?: () => unknown): Promise<void> {
    for (const { dataset } of seedStatus.failures) seedStatus.retract(dataset);
    const { translations, commentaries, catalogChanged } = await planInstalls(manifest);
    try {
        if (catalogChanged) await onCatalog?.();
    } catch (err) {
        console.warn('[seed] What is on screen could not be brought in line with the new catalog:', err);
    }

    for (const m of translations) {
        await run(m.name, m.datasetId, () => seedWantedTranslation(manifest, m));
        await run(strongsIndexLabel(m), strongsIndexDatasetId(m.id), () => seedStrongsIndex(manifest, m));
    }
    for (const id of Object.keys(SHARED_SEEDERS)) {
        await run(SHARED_DATASETS[id].label, id, () => seedShared(manifest, id));
    }
    for (const c of commentaries) {
        await run(c.resource.title, c.entry.id, () => seedCommentary(manifest, c));
    }
    await describe(manifest, true);
    unfinished = Object.keys(datasetStatus.failed).length > 0;
}
