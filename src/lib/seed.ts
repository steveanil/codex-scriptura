import { clearBookMatrixCache } from './engines/graph';
import { db, clearTopicIndexCache, aggregatePlan, getInstalledTranslationIds, removeTranslationData, getKv, setKv, getSettings, getDatasetState, compareDataset, getInstalledDataset, installDatasetStream, wholeTablePlan, translationInstallPlan, strongsIndexPlan, removeStrongsIndex, syncResourceCatalog, commentaryPlan, type StreamInstallPlan, type DatasetTable, type AggregateId } from '@codex-scriptura/db';
import type { VerseRecord, Translation, Person, Place, BibleEvent, DictionaryEntry, CrossReference, Relationship, LexiconEntry, Topic, RawVerse, RawCommentaryEntry, DatasetManifest, DatasetManifestEntry, BookMatrixEntry, VerseDegree, StrongsPosting } from '@codex-scriptura/core';
import { strongsIndexDatasetId, COMMENTARY_CONTENT_FORMAT, toCommentaryEntry } from '@codex-scriptura/core';
import { seedStatus } from './stores/seedStatus.svelte';
import { datasetStatus } from './stores/datasetStatus.svelte';
import { getDataManifest, findDataset, translationCatalog, commentaryCatalog, type TranslationCatalogEntry, type CommentaryCatalogEntry } from './data-manifest';
import { manifestSource, mapParts } from './dataset-stream';

/**
 * Boot seeding (issues #168, #244, #310).
 *
 * Two phases. `seedCritical` installs what the reader needs to open: the
 * translation catalog and the active (or default) translation. The layout
 * awaits only that. A translation the device already holds is enough to
 * open on, so its update is not waited for. `seedEnhancements` then
 * continues in the background with that update, the other wanted
 * translations, cross-references, genealogy, the lexicon, the topical index
 * and the Theographic entities; features that need one of those watch
 * `datasetStatus` and light up when it lands.
 *
 * Every dataset streams part by part through `installDatasetStream`, so
 * the whole of a 37 MB file is never in memory twice, and a failure leaves
 * the dataset `missing` for the next boot rather than half-trusted. An
 * installed translation is the exception: it is replaced whole or not at
 * all, so a failed update leaves the copy the reader already has. The
 * dataset receipt is the only thing that means "installed"; verse rows
 * without one are an interrupted install.
 */

/** Boot cannot continue: no complete translation to open the reader on. The layout shows the retry screen. */
export class CriticalSeedError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'CriticalSeedError';
    }
}

// ─── Dataset catalogue ─────────────────────────────────────
// Human labels for the boot screen and the record keys a part's first
// record must carry (a malformed deploy must not seed durable garbage).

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
 */
async function pendingDataset(id: string): Promise<DatasetManifestEntry | null> {
    const entry = findDataset(await getDataManifest(), id);
    if (!entry) {
        console.warn(`[seed] Dataset "${id}" is not in the deploy manifest - skipping`);
        return null;
    }
    const state = await getDatasetState(entry);
    if (state === 'current') return null;
    if (state !== 'missing') console.log(`[seed] ${id}: installed copy is ${state}, replacing with ${entry.version}`);
    return entry;
}

/**
 * Stream a manifest entry's parts into the database, reporting progress to
 * the status store. Resolves to the number of records installed, or null
 * when another tab removed the dataset during its update: that is no failure
 * and nothing is still to come, so it leaves this boot's plan.
 */
async function streamInstall<T>(
    entry: DatasetManifestEntry,
    plan: StreamInstallPlan<T>,
    parts: AsyncIterable<{ records: T[]; index: number; count: number }>,
    onProgress?: (fraction: number) => void,
): Promise<number | null> {
    datasetStatus.progress(entry.id, 0);
    const row = await installDatasetStream(entry, plan, parts, (fraction) => {
        datasetStatus.progress(entry.id, fraction);
        onProgress?.(fraction);
    }, entry.resourceId);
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

// The reader is live while translations still stream in the background,
// so a boot refresh, an on-demand install and a removal of the same
// translation can overlap. They serialize per translation: whichever
// arrives later waits for the running operation, so a removal that lands
// mid-install runs after the install and wins.
const translationOps = new Map<string, Promise<void>>();

function withTranslationLock<T>(id: string, op: () => Promise<T>): Promise<T> {
    const prev = translationOps.get(id) ?? Promise.resolve();
    const result = prev.then(op);
    const settled: Promise<void> = result.then(() => undefined, () => undefined);
    translationOps.set(id, settled);
    void settled.then(() => { if (translationOps.get(id) === settled) translationOps.delete(id); });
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
async function seedTranslationLocked(manifest: TranslationCatalogEntry, onProgress?: (fraction: number) => void): Promise<void> {
    const entry = await pendingDataset(manifest.datasetId);
    if (!entry) return;

    console.log(`[seed] Loading ${manifest.id}...`);
    seedStatus.step(`Loading ${manifest.name}…`);
    const parts = mapParts(manifestSource<RawVerse>(entry, { shape: VERSE_SHAPE }), toVerseRecord(manifest.id));
    const count = await streamInstall(entry, translationInstallPlan(catalogRecord(manifest, 0)), parts, onProgress);
    if (count !== null) console.log(`[seed] ${manifest.id}: ${count} verses loaded.`);
}

const seedTranslation = (manifest: TranslationCatalogEntry, onProgress?: (fraction: number) => void) =>
    withTranslationLock(manifest.id, () => seedTranslationLocked(manifest, onProgress));

/**
 * Background refresh of a translation the boot plan listed as wanted. The
 * plan is a snapshot taken in seedCritical, and the reader is live while
 * the loop works through it, so the user may have removed this translation
 * before the loop reaches it. The wanted set is re-read inside the lock:
 * if a removal got the lock first it has already cleared the flag and this
 * skips; if this got the lock first the removal waits and then wins.
 * Manual installs do not come through here, since they install first and
 * add to the wanted set after.
 */
function seedWantedTranslation(manifest: TranslationCatalogEntry): Promise<void> {
    return withTranslationLock(manifest.id, async () => {
        const wanted = await getKv<string[]>(WANTED_KV);
        if (Array.isArray(wanted) && !wanted.includes(manifest.id)) {
            console.log(`[seed] ${manifest.id} is no longer wanted - skipping its background refresh`);
            datasetStatus.drop(manifest.datasetId);
            return;
        }
        await seedTranslationLocked(manifest);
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
async function seedStrongsIndexLocked(manifest: TranslationCatalogEntry): Promise<void> {
    if (!manifest.strongs) {
        // A translation the deploy no longer tags (#562) keeps no postings, even when its verses did not change
        if (await removeStrongsIndex(manifest.id)) console.log(`[seed] ${manifest.id} is no longer Strong's-tagged - its index was removed`);
        return;
    }
    const id = strongsIndexDatasetId(manifest.id);
    const parent = await getInstalledDataset(manifest.datasetId);
    const entry = parent ? await pendingDataset(id) : null;
    const verses = findDataset(await getDataManifest(), manifest.datasetId)!;
    if (!parent || (entry && (compareDataset(parent, verses) !== 'current' || verses.contentHash !== entry.derivedFrom?.contentHash))) {
        datasetStatus.drop(id);
        return;
    }
    if (!entry) return;
    console.log(`[seed] Loading ${strongsIndexLabel(manifest)}...`);
    datasetStatus.begin(id, strongsIndexLabel(manifest), entry.bytes);
    const count = await streamInstall(entry, strongsIndexPlan(manifest.id), manifestSource<StrongsPosting>(entry, { shape: POSTING_SHAPE }));
    console.log(`[seed] ${strongsIndexLabel(manifest)}: ${count} postings loaded.`);
}

const seedStrongsIndex = (manifest: TranslationCatalogEntry) =>
    withTranslationLock(manifest.id, () => seedStrongsIndexLocked(manifest));

// ─── Shared datasets ───────────────────────────────────────

async function seedWholeTable<T extends { id: string }>(id: string, table: DatasetTable<T>): Promise<void> {
    const entry = await pendingDataset(id);
    if (!entry) return;
    const meta = SHARED_DATASETS[id];
    console.log(`[seed] Loading ${meta.label}...`);
    seedStatus.step(`Loading ${meta.label.toLowerCase()}…`);
    const count = await streamInstall(entry, wholeTablePlan(table), manifestSource<T>(entry, { shape: meta.shape }));
    // An empty array is a valid pipeline result (a missing optional source); it still records identity, or every boot would fetch it again
    console.log(`[seed] ${meta.label}: ${count} records loaded.`);
}

/** Two datasets share the lexicon table, told apart by `language`, so a replacement clears only its own rows. */
async function seedLexiconLanguage(lang: 'hebrew' | 'greek'): Promise<void> {
    const id = `lexicon-${lang}`;
    const entry = await pendingDataset(id);
    if (!entry) return;
    console.log(`[seed] Loading ${SHARED_DATASETS[id].label}...`);
    seedStatus.step('Loading Strong’s lexicon…');
    const plan: StreamInstallPlan<LexiconEntry> = {
        tables: [db.lexicon],
        clear: () => db.lexicon.where('language').equals(lang).delete(),
        insertPart: async (records) => { await db.lexicon.bulkPut(records); return records.length; },
        keyOf: (r) => r.id,
    };
    const count = await streamInstall(entry, plan, manifestSource<LexiconEntry>(entry, { shape: SHARED_DATASETS[id].shape }));
    console.log(`[seed] Lexicon (${id}): ${count} entries loaded.`);
}

/** A precomputed aggregate (issue #38): stored whole under its manifest id. */
async function seedAggregate<T>(id: AggregateId): Promise<void> {
    const entry = await pendingDataset(id);
    if (!entry) return;
    const meta = SHARED_DATASETS[id];
    console.log(`[seed] Loading ${meta.label}...`);
    seedStatus.step(`Loading ${meta.label.toLowerCase()}…`);
    const count = await streamInstall(entry, aggregatePlan<T>(id), manifestSource<T>(entry, { shape: meta.shape }));
    console.log(`[seed] ${meta.label}: ${count} records loaded.`);
}

/** One seeder per shared dataset, so each is its own failure boundary. */
/**
 * Run a seeder with an in-process cache built from its dataset dropped
 * before and after. Before, because the live query can wake a consumer the
 * moment the new receipt lands, ahead of any `.then`, and it must not be
 * handed the previous version from the cache; after, in case anything
 * repopulated the cache from a half-replaced table during the stream.
 */
async function withCacheCleared(clear: () => void, seed: () => Promise<void>): Promise<void> {
    clear();
    try {
        await seed();
    } finally {
        clear();
    }
}

const SHARED_SEEDERS: Record<string, () => Promise<void>> = {
    'cross-references': () => seedWholeTable<CrossReference>('cross-references', db.crossReferences),
    'book-matrix': () => withCacheCleared(clearBookMatrixCache, () => seedAggregate<BookMatrixEntry>('book-matrix')),
    'verse-degrees': () => seedAggregate<VerseDegree>('verse-degrees'),
    persons: () => seedWholeTable<Person>('persons', db.persons),
    places: () => seedWholeTable<Place>('places', db.places),
    events: () => seedWholeTable<BibleEvent>('events', db.events),
    dictionary: () => seedWholeTable<DictionaryEntry>('dictionary', db.dictionary),
    genealogy: () => seedWholeTable<Relationship>('genealogy', db.relationships),
    'lexicon-hebrew': () => seedLexiconLanguage('hebrew'),
    'lexicon-greek': () => seedLexiconLanguage('greek'),
    'naves-topics': () => withCacheCleared(clearTopicIndexCache, () => seedWholeTable<Topic>('naves-topics', db.topics)),
};

// ─── Commentaries (issue #83) ──────────────────────────────
// Discovered from the manifest by resource type, one dataset per
// commentary resource; nothing in the client names a commentary.

/**
 * Install one commentary resource's entries. Every record is validated
 * and stamped with its resource on the way in (toCommentaryEntry), so a
 * malformed entry aborts the install and the dataset stays missing rather
 * than half-seeded. A payload format this app cannot parse is refused
 * before anything is fetched.
 */
async function seedCommentary({ entry: catalogEntry, resource }: CommentaryCatalogEntry): Promise<void> {
    if (catalogEntry.contentFormat !== COMMENTARY_CONTENT_FORMAT) {
        throw new Error(`${resource.title} uses content format "${catalogEntry.contentFormat ?? 'none'}"; this version reads ${COMMENTARY_CONTENT_FORMAT}`);
    }
    const entry = await pendingDataset(catalogEntry.id);
    if (!entry) return;
    console.log(`[seed] Loading ${resource.title}...`);
    seedStatus.step(`Loading ${resource.title}…`);
    const parts = mapParts(manifestSource<RawCommentaryEntry>(entry, { shape: COMMENTARY_SHAPE }), (r) => toCommentaryEntry(r, entry.resourceId));
    const count = await streamInstall(entry, commentaryPlan(entry.resourceId), parts);
    console.log(`[seed] ${resource.title}: ${count} entries loaded.`);
}

// ─── Translation catalog and wanted set (issues #238, #311) ─

async function loadTranslationCatalog(): Promise<TranslationCatalogEntry[]> {
    return translationCatalog(await getDataManifest());
}

/**
 * Upsert catalog metadata for EVERY translation, installed or not: pickers
 * and the Translation Manager list the full catalog, and not-yet-downloaded
 * entries need a record to list. Also refreshes fields added in later app
 * versions on already-seeded profiles. verseCount is preserved for
 * installed translations and 0 marks catalog-only entries.
 *
 * `strongs` and `aligned` describe the verses of one copy. While the device
 * holds another copy than the manifest's they may be taken away here but
 * not added: the install writes them with the verses that carry them. So
 * is how that copy was tagged (issue #576): its own word stands, and one
 * from before it was declared may be limited here but not called 'word'.
 */
async function upsertCatalog(manifest: DatasetManifest, catalog: TranslationCatalogEntry[]): Promise<void> {
    for (const m of catalog) {
        try {
            const entry = findDataset(manifest, m.datasetId)!;
            await db.transaction('rw', db.translations, db.datasets, async () => {
                const existing = await db.translations.get(m.id);
                const state = await getDatasetState(entry);
                const otherCopy = state === 'stale' || state === 'legacy';
                await db.translations.put(catalogRecord({
                    ...m,
                    strongs: m.strongs && (!otherCopy || existing?.strongs),
                    aligned: m.aligned && (!otherCopy || existing?.aligned),
                    strongsTagging: otherCopy ? existing?.strongsTagging ?? (m.strongsTagging === 'word' ? undefined : m.strongsTagging) : m.strongsTagging,
                }, existing?.verseCount ?? 0));
            });
        } catch (err) {
            // Best effort: the reader opens on the record it has
            console.warn(`[seed] The catalog record of ${m.id} could not be refreshed:`, err);
        }
    }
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
    const catalog = await loadTranslationCatalog();
    const manifest = catalog.find((m) => m.id === id);
    if (!manifest) throw new Error(`Unknown translation '${id}'`);
    await withTranslationLock(id, async () => {
        await seedTranslationLocked(manifest, onProgress);
        await addWantedTranslation(manifest);
        // The translation is usable without its postings; a failure is theirs alone and the next boot retries
        await run(strongsIndexLabel(manifest), strongsIndexDatasetId(manifest.id), () => seedStrongsIndexLocked(manifest));
    });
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
    await withTranslationLock(id, async () => {
        await dropWantedTranslation(id).catch((err) => console.warn(`[seed] ${id} is still on the list, trying again after its removal:`, err));
        await removeTranslationData(id);
        // Again, for a write that failed on a full disk, or a start in another tab that found it installed and unlisted
        await dropWantedTranslation(id);
    });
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

type BootPlan = {
    critical: TranslationCatalogEntry | undefined;
    /** Phase one installed the critical translation, or tried to: phase two must not download it again. */
    criticalDone: boolean;
    otherTranslations: TranslationCatalogEntry[];
    commentaries: CommentaryCatalogEntry[];
};

/** Null until seedCritical has run, and null again when the deploy's manifest was unreachable (nothing to enhance from). */
let bootPlan: BootPlan | null = null;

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
        await reportFailure(label, id, err);
    }
}

/**
 * Phase one: what the reader needs to open. Resolves only when at least
 * one wanted translation holds a complete receipt; otherwise it throws a
 * CriticalSeedError and the layout shows the retry screen instead of an
 * empty reader. A critical translation the device already holds, even an
 * old copy, is opened as it is: its update waits for phase two, so a slow or
 * stalled download of it never stands between a reader and their text. A
 * deploy whose manifest cannot be fetched (offline) still opens on a
 * translation this profile already holds.
 */
export async function seedCritical(): Promise<void> {
    datasetStatus.watch();
    datasetStatus.setPhase('critical');
    bootPlan = null;

    const manifest = await getDataManifest();
    if (!manifest) {
        const complete = await getInstalledTranslationIds();
        if (complete.length === 0) {
            throw new CriticalSeedError('The library data could not be downloaded. Check your connection and try again.');
        }
        console.warn(`[seed] /data/manifest.json unavailable - opening on the installed translations (${complete.join(', ')})`);
        datasetStatus.setPhase('done');
        return;
    }

    const catalog = translationCatalog(manifest);
    const commentaries = commentaryCatalog(manifest);
    const active = (await getSettings().catch(() => undefined))?.activeTranslation;
    const { wanted, installed } = await reconcileWanted(catalog, active);
    await upsertCatalog(manifest, catalog);
    // Descriptors are metadata about content that installs below; a failure here must not stop the reader from
    // opening, but the descriptors on disk may now lag the catalog records just written, so surfaces prefer the latter
    try {
        await syncResourceCatalog(manifest);
        datasetStatus.setResourceCatalogStale(false);
    } catch (err) {
        console.error('[seed] Resource catalog sync failed:', err);
        datasetStatus.setResourceCatalogStale(true);
    }

    const criticalId = pickCriticalTranslation(installed.length > 0 ? installed : wanted.filter((id) => catalog.some((m) => m.id === id)), active);
    const critical = catalog.find((m) => m.id === criticalId);
    const otherTranslations = catalog.filter((m) => wanted.includes(m.id) && m.id !== criticalId);

    // Tell the boot screen everything this boot will install, in order
    const size = (id: string) => findDataset(manifest, id)?.bytes;
    const indexRows = (m: TranslationCatalogEntry) => {
        const id = strongsIndexDatasetId(m.id);
        return m.strongs && findDataset(manifest, id) ? [{ id, label: strongsIndexLabel(m), bytes: size(id) }] : [];
    };
    datasetStatus.plan([
        ...(critical ? [{ id: critical.datasetId, label: critical.name, bytes: size(critical.datasetId) }] : []),
        ...(critical ? indexRows(critical) : []),
        ...otherTranslations.flatMap((m) => [{ id: m.datasetId, label: m.name, bytes: size(m.datasetId) }, ...indexRows(m)]),
        ...Object.keys(SHARED_SEEDERS).map((id) => ({ id, label: SHARED_DATASETS[id].label, bytes: size(id) })),
        ...commentaries.map((c) => ({ id: c.entry.id, label: c.resource.title, bytes: c.entry.bytes })),
    ]);

    let failure: unknown;
    const criticalDone = critical !== undefined && !(await getInstalledDataset(critical.datasetId));
    if (critical && criticalDone) {
        try {
            await seedTranslation(critical);
        } catch (err) {
            failure = err;
            await reportFailure(critical.name, critical.datasetId, err);
        }
    }

    // Scripture is not degradable: without one complete translation the
    // reader must not open. Another wanted translation is enough to open on
    // (the failure stays as a banner).
    const complete = await getInstalledTranslationIds();
    if (complete.length === 0) {
        const name = critical?.name ?? 'The default translation';
        throw new CriticalSeedError(`${name} could not be installed, so there is nothing to read yet.`, { cause: failure });
    }
    if (critical && !(await getInstalledDataset(critical.datasetId))) {
        console.warn(`[seed] ${critical.id} is not installed; opening on ${complete.join(', ')}`);
    }
    // Only a boot that passed the guard hands work to seedEnhancements
    bootPlan = { critical, criticalDone, otherTranslations, commentaries };
    datasetStatus.setPhase('enhancing');
}

/**
 * Re-run one dataset's install after a failure (the InlineError's retry).
 * A shared dataset re-runs its own seeder; a translation refreshes through
 * the wanted path so a removal in the meantime still wins.
 */
export async function retryDataset(id: string): Promise<void> {
    const manifest = await getDataManifest();
    const entry = findDataset(manifest, id);
    if (!entry) return;
    const catalog = translationCatalog(manifest);
    const translation = catalog.find((m) => m.datasetId === id);
    const indexOf = catalog.find((m) => strongsIndexDatasetId(m.id) === id);
    const commentary = commentaryCatalog(manifest).find((c) => c.entry.id === id);
    const label = translation?.name ?? (indexOf ? strongsIndexLabel(indexOf) : commentary?.resource.title ?? SHARED_DATASETS[id]?.label) ?? id;
    seedStatus.retract(label);
    datasetStatus.begin(id, label, entry.bytes);
    const task = translation ? () => seedWantedTranslation(translation)
        : indexOf ? () => seedStrongsIndex(indexOf)
        : commentary ? () => seedCommentary(commentary)
        : SHARED_SEEDERS[id];
    if (!task) return;
    await run(label, id, task);
}

/**
 * Phase two, after the reader is live: the update of the translation it
 * opened on, the remaining wanted translations and every shared dataset,
 * sequentially so the browser is never asked to
 * insert two datasets at once. Each dataset is its own step: one failing
 * (missing file, quota, DB error) is reported against that dataset alone
 * and the rest still run.
 */
export async function seedEnhancements(): Promise<void> {
    if (!bootPlan) return;
    // A critical translation's postings always wait until the reader is open; its verses do when the device already held a copy
    const translations = [...(bootPlan.critical ? [bootPlan.critical] : []), ...bootPlan.otherTranslations];
    for (const m of translations) {
        if (m !== bootPlan.critical || !bootPlan.criticalDone) await run(m.name, m.datasetId, () => seedWantedTranslation(m));
        await run(strongsIndexLabel(m), strongsIndexDatasetId(m.id), () => seedStrongsIndex(m));
    }
    for (const [id, seeder] of Object.entries(SHARED_SEEDERS)) {
        await run(SHARED_DATASETS[id].label, id, seeder);
    }
    for (const c of bootPlan.commentaries) {
        await run(c.resource.title, c.entry.id, () => seedCommentary(c));
    }
    datasetStatus.setPhase('done');
    seedStatus.step(null);
}
