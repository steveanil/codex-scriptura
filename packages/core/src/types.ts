import type { RESOURCE_TYPES } from './datasets.js';
import type { StrongsTagging } from './strongs-tagging.js';

// ─── Source & Provenance ──────────────────────────────────
//
// Multi-source provenance model for tracking which datasets contributed
// to each record and field. See docs/data-architecture.md for the full spec.

/**
 * Data domains recognized by the source registry.
 * Each domain has its own merge precedence chain.
 */
export type SourceDomain =
    | 'persons'
    | 'places'
    | 'events'
    | 'dictionary'
    | 'relationships'
    | 'cross-references'
    | 'lexicon'
    | 'morphology'
    | 'text'
    | 'topics'
    | 'commentary';

/**
 * A reference to a source dataset that contributed to a record.
 * Attached as `sources?: SourceRef[]` on entity types.
 *
 * Field-level provenance: `fields` lists which properties on the parent
 * record this source contributed. If a field exists on the record but no
 * SourceRef claims it, the field was derived (computed by pipeline logic).
 */
export type SourceRef = {
    /** Source dataset ID from the registry, e.g. 'theographic', 'bibledata' */
    sourceId: string;
    /** The record's identifier in the source dataset (for traceability) */
    externalId?: string;
    /** Which fields on the parent record this source contributed */
    fields: string[];
    /** Human-readable provenance detail, e.g. how a corroborated confidence was derived */
    note?: string;
};

// ─── Conflict Model ──────────────────────────────────────
//
// When two sources disagree on a field value, the winning value
// (per domain precedence) goes on the entity record. The competing
// claim is stored in a ConflictRecord sidecar.

/**
 * A single source's assertion about a field value.
 */
export type ConflictClaim = {
    /** Source dataset ID */
    sourceId: string;
    /** The value this source asserts */
    value: unknown;
    /** Optional contextual note (e.g. "Matthew 1 lineage" vs "Luke 3 lineage") */
    note?: string;
};

/**
 * A record of competing claims on a single field of a single entity.
 * Stored in a sidecar table/file, not inline on the entity.
 * Claims are ordered by precedence (winner first).
 */
export type ConflictRecord = {
    /** Deterministic ID: `${entityType}:${entityId}:${field}` */
    id: string;
    /** Entity type: 'person', 'place', 'event', 'relationship', 'lexicon' */
    entityType: string;
    /** Canonical entity ID */
    entityId: string;
    /** Field name where the conflict exists */
    field: string;
    /** Claims from each source, ordered by precedence (winner first) */
    claims: ConflictClaim[];
};

// ─── Verse & Translation ───────────────────────────────────

export type VerseRecord = {
    /** Composite key: `${translationId}.${osisId}` e.g. "KJV.Gen.1.1" */
    id: string;
    translationId: string;
    book: string;
    chapter: number;
    verse: number;
    /**
     * Present when the source bridges multiple verses into one entry
     * (e.g. USFX <v id="15-16"/>). `verse` is the first verse of the bridge,
     * `verseEnd` the last; the combined text is stored once, on this record.
     */
    verseEnd?: number;
    /** OSIS reference e.g. "Gen.1.1" */
    osisId: string;
    text: string;
    /**
     * Space-separated Strong's identifiers found in this verse, e.g. "H430 H1254 G2316".
     * Present only when the source translation was imported from a morphologically tagged
     * OSIS file containing <w lemma="strong:H430"> markup. Absent for plain-text sources
     * (KJV, OEB, WEB as currently ingested).
     */
    lemmas?: string;
    /**
     * Word-aligned Strong's spans. JSON-encoded array of [start, end, strongs]
     * triples: [start, end) is a character range of `text` covering the English
     * word(s) rendered from one tagged source word, and `strongs` is the
     * space-separated Strong's IDs carried by that word (usually one; particles
     * like H853 ride along on multi-token attributes).
     * e.g. '[[0,16,"H7225"],[17,20,"H430"]]' for "In the beginning God…".
     * Present only where the tagged source provided word-level markup AND the
     * importer's alignment walk reproduced the verse text exactly (it drops
     * alignment defensively on any drift, keeping verse-level `lemmas`).
     */
    align?: string;
    /**
     * Words of Jesus markup. JSON-encoded array of [start, end] character offset pairs
     * indicating which portions of `text` are words of Jesus.
     * e.g. "[[0,45]]" means characters 0–44 are Jesus's words.
     * Present only for translations with <wj> markup (currently WEB only).
     */
    wj?: string;
    /**
     * Translator footnotes and cross-reference notes, JSON-encoded VerseNote[]
     * (parse with parseVerseNotes). Not scripture: never indexed or searched.
     */
    notes?: string;
};

export type Translation = {
    id: string;
    name: string;
    abbreviation: string;
    language: string;
    license: string;
    description: string;
    verseCount: number;
    /**
     * Human-readable coverage note for partial translations, e.g.
     * "NT + partial OT" for the in-progress OEB. Absent for complete
     * translations. Shown in translation pickers so users understand
     * missing books are an upstream fact, not a bug (known-issues #30).
     */
    coverage?: string;
    /**
     * True when this translation's verses carry Strong's lemma tokens
     * (VerseRecord.lemmas). Lets the search UI route Strong's-number
     * queries to tagged translations instead of scanning for a flag.
     */
    strongs?: boolean;
    /**
     * True when this translation's verses also carry word-level alignment
     * spans (VerseRecord.align). Verse-level lemmas alone (e.g. the WEB's
     * derived tagging, issue #134) answer Strong's-number queries, but
     * lemma-GROUPED word study needs to know which English word renders
     * which lemma - only aligned translations can feed it.
     */
    aligned?: boolean;
    /**
     * How the numbers were assigned, which decides what may be counted and
     * marked (issue #576; see strongs-tagging.ts). Absent on records
     * written before it existed, and then supplied by the app's policy.
     */
    strongsTagging?: StrongsTagging;
    /**
     * True when this translation's source carries Strong's numbers that we
     * found unreliable and do not ship (issue #562), so `strongs` and
     * `aligned` are off for a reason the UI should state, not because the
     * text was never tagged. Removed once the tagging is rebuilt.
     */
    strongsWithdrawn?: boolean;
    /**
     * The resource this translation is the content of (issue #51). Its
     * descriptor in the `resources` table carries the license, provenance
     * and version; the fields above are the reader-facing catalog copy.
     * Absent only on records written before the descriptor existed.
     */
    resourceId?: string;
};

// ─── Resource descriptors (issue #51, decision D2) ─────────
// One descriptor answers what a resource is, where it came from, under
// which license and which version is installed. It never describes how
// the content is stored: each resource type keeps its own table.

export type ResourceType = (typeof RESOURCE_TYPES)[number];

// ─── Source acquisition and reuse basis (issue #85) ─────────
// Why a source may be redistributed, recorded on the source itself so
// the descriptor carries it into the distributable artifact.

/**
 * The basis on which the material was acquired and may be redistributed.
 *   scan                   a public-domain edition digitised by us from a named scan
 *   public-domain-digital  a digital text of a public-domain work, from a distributor that presents it as such
 *   licensed               reuse granted by the upstream's license
 *   permission             reuse granted explicitly for this project; needs a permission record
 *   other                  documented case by case in `source`
 */
export type ReuseBasis = 'scan' | 'public-domain-digital' | 'licensed' | 'permission' | 'other';

export type SourceAcquisition = {
    basis: ReuseBasis;
    /** What was obtained: the scan or edition identity, the download, or the transcription. */
    source: string;
    /** How the text was produced from it, e.g. 'download', 'ocr+manual-correction'. */
    method: string;
    /** Third-party transcriptions consulted only to find errors; corrections are entered from the scan, never copied. */
    verificationSources?: string[];
    /** True only when text from a third-party transcription is itself redistributed. */
    thirdPartyTranscriptionReused: boolean;
    /** Identifier of the written permission (ledger entry, message id); required when `basis` is 'permission'. */
    permissionRecord?: string;
};

export type LicenseInfo = {
    /** SPDX identifier, or 'public-domain'. */
    spdx: string;
    /** Display text, e.g. "CC BY-SA 4.0", "Public domain". */
    name: string;
    url?: string;
    /** Attribution wording the license requires, shown verbatim on the credits screen. */
    attribution?: string;
};

/** One upstream the resource was built from, as the pipeline's source registry records it. */
export type ProvenanceSource = {
    /** Source registry id, e.g. 'theographic', 'kjv-text'. */
    sourceId: string;
    name: string;
    url: string;
    /** SPDX identifier of this upstream's own license, or 'public-domain'. */
    license: string;
    /** Attribution wording this upstream asks for, verbatim, when its license requires credit. */
    attribution?: string;
    /**
     * The notice a permissive software license (BSD, MIT, Apache) requires
     * redistributions to reproduce: copyright line, conditions and
     * disclaimer, verbatim from the upstream LICENSE.
     */
    licenseNotice?: string;
    /** How the material was acquired and why it may be redistributed (issue #85). */
    acquisition: SourceAcquisition;
    /** Pinned commit or release of the upstream, when the host allows pinning. */
    version?: string;
    /** Date (YYYY-MM-DD) the checksum of an unpinnable download was accepted after review. */
    accepted?: string;
    /** SHA-256 of the accepted download, for unpinnable hosts. */
    checksum?: string;
};

export type ResourceDescriptor = {
    id: string;
    type: ResourceType;
    title: string;
    author?: string;
    publisher?: string;
    description?: string;
    /** BCP 47 tag of the content, e.g. 'en'. */
    language?: string;
    /**
     * The license the resource is distributed under as a whole, which is
     * the most demanding of its sources': a public-domain text shipped with
     * CC BY tagging is a CC BY resource. Each source keeps its own license
     * and attribution in `provenance`.
     */
    license: LicenseInfo;
    /** Every upstream that contributed, primary first. */
    provenance: ProvenanceSource[];
    /** Derived from the content hashes of the resource's datasets, so identical inputs give an identical version. */
    version: string;
};

// ─── Dataset manifest (issue #311) ─────────────────────────

/** Catalog metadata for a translation, carried by its manifest entry. */
export type TranslationMeta = Omit<Translation, 'verseCount'>;

/**
 * One logical dataset as shipped by the pipeline. Identity is
 * `id + version + contentHash`; `recordCount` and `books` are no part of it
 * (#310), but an install that does not hold `recordCount` records is refused,
 * and an installed copy whose receipt has another number is replaced.
 */
export type DatasetManifestEntry = {
    /** Stable dataset identifier, e.g. "translation:kjv", "cross-references". */
    id: string;
    /** Derived from the content hash, so identical inputs give an identical version. */
    version: string;
    /** SHA-256 of the logical dataset, hashed before any split into parts. */
    contentHash: string;
    recordCount: number;
    /** Total size of `files` in bytes, so a first-run screen can say how large a download is. */
    bytes?: number;
    /** Files under /data/ that make up the dataset, in concatenation order. */
    files: string[];
    /** SHA-256 of each of `files`, byte for byte and in the same order. Absent in a manifest published before the field existed. */
    fileHashes?: string[];
    /** Verse count per book, present for datasets with a book shape (translations). */
    books?: Record<string, number>;
    /** Present when the dataset is a translation: the catalog record minus verseCount. */
    translation?: TranslationMeta;
    /** The dataset this one was computed from; a change in its identity invalidates this entry. */
    derivedFrom?: { id: string; contentHash: string };
    /** The resource this dataset is part of; its descriptor is in the manifest's `resources`. */
    resourceId: string;
    /**
     * Payload-level format of the records, for datasets whose content is a
     * text format the client parses (commentary: COMMENTARY_CONTENT_FORMAT).
     * The client refuses a dataset whose format it does not support.
     */
    contentFormat?: string;
};

/**
 * A dataset this profile holds, one row per manifest id (Dexie `datasets`
 * table, issue #310). Identity is `id + version + contentHash`; the row is
 * compared with the deploy manifest on boot and replaced only on mismatch.
 * Rows backfilled by the v30 migration carry `version: "legacy"` and a null
 * hash, so they mismatch once and are then replaced.
 */
export type InstalledDataset = {
    id: string;
    version: string;
    contentHash: string | null;
    installedAt: number;
    /** Records written by the install. No part of the identity, but a copy with another number than the manifest's is replaced. */
    recordCount: number;
    /**
     * A look at this receipt after the install found that many rows on the
     * device, so they are not counted again (issue #445).
     */
    counted?: true;
    /**
     * The resource this dataset is part of (D2, issue #51). Written by every
     * install and backfilled from the manifest on boot; absent only on a
     * receipt written before descriptors existed and not yet reconciled.
     */
    resourceId?: string;
    /**
     * What the manifest said of that resource when this copy was installed
     * (issue #634), so that what is shown of a copy is true of it while a
     * newer one is on its way or failed to come. Kept in line for as long as
     * the manifest has this very copy. Absent on a receipt from before.
     */
    resource?: ResourceDescriptor;
};

// ─── Commentary (issue #83) ────────────────────────────────

/**
 * Where in a digitised edition an entry's text was read (issue #85):
 * enough to open the exact scanned page again. `item` names the scan
 * (an Internet Archive identifier), `leafStart`/`leafEnd` are 0-based
 * leaf indexes of the scan (the archive's `/page/nN` pages), and
 * `pageStart`/`pageEnd` the printed page numbers where legible.
 */
export type CommentarySourceLocator = {
    item: string;
    leafStart: number;
    leafEnd: number;
    pageStart?: string;
    pageEnd?: string;
};

/**
 * What is known about one excerpt of an entry (issue #85): where it was
 * read and whether its margin citation was checked against the page.
 * `key` binds the record to the excerpt by its text (commentaryBlockKeys),
 * not by its position, so a record never describes text it was not made
 * for. `citation` is present only when the excerpt carries a citation:
 * 'checked' when it was read against the page image, 'unresolved' when an
 * open question stands against it, 'unverified' when it is the OCR's
 * reading and nothing more. An open question always wins over a check.
 */
export type CommentaryExcerptMeta = {
    key: string;
    /** 0-based leaf of the scan the excerpt begins on. */
    leaf: number;
    citation?: 'checked' | 'unverified' | 'unresolved';
    /** ISO date of the reading that checked the citation. */
    reviewed?: string;
    /** Who read the page: an AI model, or a person. */
    reviewer?: 'ai' | 'human';
    /** The open question, in a sentence a reader can follow. */
    question?: string;
    /** The tracker issue the question is filed under. */
    issue?: number;
    /** Set when the question is whether words of the excerpt are missing; never set without the question. */
    text?: 'possibly-incomplete';
    /** The last leaf the excerpt runs on to, when the reader should be able to open every page of it. */
    leafEnd?: number;
};

/**
 * One commentary entry as the pipeline ships it. `resourceId` and
 * `chapters` are not on the wire: the dataset belongs to exactly one
 * resource, and the chapters an entry covers are derived at install.
 */
export type RawCommentaryEntry = {
    id: string;
    /** Strict OSIS verse id of the first verse covered. */
    startRef: string;
    /** Strict OSIS verse id of the last verse covered, inclusive. */
    endRef: string;
    /**
     * The verses the edition's own lemma prints, present only where they
     * differ from the range above: the range is what the passage answers for
     * in navigation, this is what the edition quotes.
     */
    lemmaRange?: { startRef: string; endRef: string };
    heading?: string;
    /** Codex Commentary Markdown v1 (packages/core/src/commentary.ts). Raw HTML is never markup. */
    content: string;
    /** The scanned page(s) the text was read from, for resources digitised from a scan. */
    source?: CommentarySourceLocator;
    /** Per-excerpt provenance, for resources that record it; an excerpt with no record is unverified. */
    excerpts?: CommentaryExcerptMeta[];
};

/** A stored commentary entry (Dexie `commentaryEntries`). */
export type CommentaryEntry = RawCommentaryEntry & {
    /** The commentary resource (ResourceDescriptor id) this entry belongs to. */
    resourceId: string;
    /** Every chapter id ("John.3") the range touches, so passage lookup is one multi-entry index read. */
    chapters: string[];
};

// ─── Precomputed aggregates (issue #38) ────────────────────
// Facts that depend only on immutable seeded data are computed by the
// pipeline and shipped as small datasets; the browser never re-derives them.

/** One cell of the book-to-book cross-reference matrix, in the stored orientation (later book -> earlier book). */
export type BookMatrixEntry = { from: string; to: string; count: number };

/** How many cross-reference pairs touch a verse, at either end. */
export type VerseDegree = { osisId: string; degree: number };

/** One aggregate dataset as stored: its manifest id and its records, whole. */
export type AggregateRecord = { id: string; records: unknown[] };

/** Every verse of one translation whose lemmas carry a Strong's id, as the pipeline ships it (issue #166). */
export type StrongsPosting = {
    strongsId: string;
    osisIds: string[];
    /** Verses the original texts have the number in, given only where the translation's tagging falls far short of it (issue #599). */
    inOriginal?: number;
};

/** A posting as stored, keyed by translation and Strong's id. */
export type StrongsPostingRecord = StrongsPosting & { translationId: string };

/** `static/data/manifest.json`: one entry per dataset the deploy carries. */
export type DatasetManifest = {
    /** Manifest shape version, bumped when the entry shape changes. Format 2 added resources (issue #51). */
    format: 2;
    /** One descriptor per resource that has at least one dataset below. */
    resources: ResourceDescriptor[];
    datasets: DatasetManifestEntry[];
};

// ─── Annotations ───────────────────────────────────────────

/**
 * - theme: user-defined topical tag on a verse range (issue #22).
 *   `data` holds the display label ("Covenant"); `tags[0]` holds the slug
 *   ("covenant") so the multi-entry tags index resolves a whole thread in
 *   one query. Threads render at /themes?t=<slug>.
 */
export type AnnotationType = 'highlight' | 'note' | 'bookmark' | 'memorization' | 'theme';

export type Annotation = {
    id: string;
    type: AnnotationType;
    book: string;
    verseStart: string;
    verseEnd: string;
    /** Color hex for highlights, rich text for notes, etc. */
    data: string;
    color?: string;
    /**
     * Highlights only: the translation the highlight was made in. A
     * highlight marks specific wording, so it renders only in panes
     * showing that translation. Absent on pre-existing highlights (and
     * on notes/themes, which are verse-scoped) - those show everywhere.
     */
    translation?: string;
    tags: string[];
    created: number;
    modified: number;
    synced: boolean;
};

export type Tag = {
    id: string;
    name: string;
    color: string;
    /** Last write, for last-write-wins in backup merge and sync. Absent on tags saved before it existed; read as 0. */
    modified?: number;
};

// ─── Bible Reference ───────────────────────────────────────

export type BibleReference = {
    book: string;
    chapter: number;
    verse?: number;
    verseEnd?: number;
};

// ─── Settings ──────────────────────────────────────────────

export type Theme = 'light' | 'dark' | 'system';
export type AccentColor = string; // hex, e.g. "#3b82f6"

export type FontOptions = {
    ui: string;
    reader: string;
    greek: string;
    hebrew: string;
    size: number; // base size in px
};

export type ReaderOptions = {
    lineHeight: number;
    columnWidth: 'narrow' | 'medium' | 'wide';
    density: 'compact' | 'normal' | 'relaxed';
    showVerseNumbers: boolean;
    showRedLetters: boolean;
    /** Footnote callouts in the reader (issue #39). Absent in profiles from before it; read as on. */
    showFootnotes?: boolean;
    /** When true, verses flow as inline prose paragraphs; when false, each verse is on its own line. */
    paragraphMode: boolean;
};

export type HighlightPreset = {
    id: string;
    name: string;
    color: string; // hex
};

/** What the reader opens to when launched without a location in the URL. */
export type StartupOptions = {
    mode: 'last' | 'fixed';
    /** Fixed passage - read only when mode is 'fixed'. */
    book: string;
    chapter: number;
};

// Every allowed value, keyed by its union so a new member fails to compile
// until it is listed here. Preference reads and backup import both check against these.
export const THEMES: Record<Theme, true> = { light: true, dark: true, system: true };
export const COLUMN_WIDTHS: Record<ReaderOptions['columnWidth'], true> = { narrow: true, medium: true, wide: true };
export const DENSITIES: Record<ReaderOptions['density'], true> = { compact: true, normal: true, relaxed: true };
export const STARTUP_MODES: Record<StartupOptions['mode'], true> = { last: true, fixed: true };

export type UserPreferences = {
    id: string;
    activeTranslation: string;
    theme: Theme;
    accentColor: AccentColor;
    /** Accent used while the light theme is resolved; absent means accentColor darkened just enough for AA text in the light theme (Settings > Appearance). */
    accentColorLight?: AccentColor;
    fonts: FontOptions;
    reader: ReaderOptions;
    highlightPresets: HighlightPreset[];
    /** Words per minute for the "~N min read" chapter estimate (default 200). */
    readingSpeed?: number;
    /** Absent in pre-existing records - readers fall back to 'last'. */
    startup?: StartupOptions;
    /** Study Rail width in px, 320 to 520 (issue #243); absent means the default. */
    studyRailWidth?: number;
    lastBook?: string;
    lastChapter?: number;
};

// ─── Scratch Pad ───────────────────────────────────────────

/** A verse quoted into the scratch pad ("Send to scratch pad" or drag). */
export type ScratchPadVerseBlock = {
    osisId: string;
    translationId: string;
    /** Verse text as it read when dropped. */
    text: string;
    /** Human-readable label, e.g. "Gen 1:1" - also how "Convert to note" finds the verse in the pad text. */
    reference: string;
};

/**
 * The workspace scratch pad: one persistent plain-text pad, intentionally
 * not verse-anchored (issue #23). Singleton record in the Dexie `kv`
 * table under key 'scratchPad'; cleared only by the user, never by
 * navigation.
 */
export type ScratchPadState = {
    content: string;
    droppedVerses: ScratchPadVerseBlock[];
    /** Last write; absent on pads saved before backup merge compared them (read as 0). */
    modified?: number;
};

// ─── Saved Searches ────────────────────────────────────────

export type SavedSearch = {
    id: string;
    query: string;
    translationIds: string[];
    testamentFilter: 'all' | 'OT' | 'NT' | 'AP';
    created: number;
    /** Last write; absent on searches saved before it existed, which fall back to `created`. */
    modified?: number;
    mode?: 'fulltext' | 'concordance' | 'lexicon' | 'topics' | 'annotations';
    includeVariants?: boolean;
};

// ─── Word Study / Concordance Search ──────────────────────────

/**
 * Search mode for the search page.
 * - fulltext:    MiniSearch fuzzy/ranked full-text (existing behaviour)
 * - concordance: exhaustive exact-word scan - returns ALL matches in canonical order,
 *                grouped by Strong's lemma for tagged translations
 * - lexicon:     RETIRED (issue #27) - folded into concordance. Kept in the union
 *                so SavedSearch records written before the merge still parse;
 *                the search page maps it to concordance.
 */
export type ConcordanceSearchMode = 'fulltext' | 'concordance' | 'lexicon';

/**
 * Structured query for a concordance search operation.
 * Carries all parameters needed to reproduce a search across sessions.
 */
export type ConcordanceSearchQuery = {
    mode: ConcordanceSearchMode;
    term: string;
    /** When true, match common English inflected forms (loved/loves/loving for "love"). */
    includeVariants: boolean;
    translationIds: string[];
    testamentFilter: 'all' | 'OT' | 'NT' | 'AP';
};

/**
 * A single lexical occurrence within a verse.
 * Records the exact surface form found and how many times it appears.
 */
export type LexicalMatch = {
    /** Actual word form found in the verse text (e.g. "loveth", "loved"). */
    surface: string;
    /** Number of times this surface form appears in this verse. */
    count: number;
};

/**
 * Result of a word study (concordance) search.
 * Pairs the verse record with per-verse lexical match metadata.
 */
export type ConcordanceSearchResult = {
    verse: VerseRecord;
    /** Distinct surface forms of the query term found in this verse. */
    matches: LexicalMatch[];
    /** Total occurrences of all matched forms combined, or null where the tagging cannot count them (issue #576). */
    hitCount: number | null;
};

/** A parsed word-alignment span: characters [start, end) of VerseRecord.text belong to `strongs`. */
export type AlignedSpan = {
    start: number;
    end: number;
    /** Strong's IDs of the source word, e.g. ["H3068"] or ["H853", "H3068"]. */
    strongs: string[];
};

/**
 * One lemma bucket of a word study search: every occurrence of the English
 * query word that the word-aligned tags attribute to this Strong's number.
 * The Strong's Exhaustive Concordance workflow (issue #27): "love" groups
 * into agapao / phileo / ahab…, each backed by its lexicon entry.
 */
export type LemmaGroup = {
    /** Strong's ID this group collects, or null for occurrences with no tag (e.g. translator-supplied words). */
    strongsId: string | null;
    /** Lexicon entry for strongsId - null for the untagged group or when the lexicon lacks the ID. */
    entry: LexiconEntry | null;
    /** Occurrences of the query word attributed to this lemma. */
    hitCount: number;
    /** Distinct surface forms with counts, most frequent first. */
    surfaces: LexicalMatch[];
    /** Verses where the query word renders this lemma, canonical order. */
    results: ConcordanceSearchResult[];
};

/** Result of a lemma-grouped word study search over one translation. */
export type LemmaSearchResult = {
    groups: LemmaGroup[];
    /** Exact total query-word occurrences (each match counted once, even when attributed to multiple IDs). */
    totalHits: number;
    /** Number of distinct verses containing the query word. */
    totalVerses: number;
    /** Occurrences attributed to more than one group (spans rendering several original words together). */
    sharedHits: number;
};

// ─── Theographic Entities ──────────────────────────────────

export type Person = {
    /** Theographic person ID (e.g. "Moses", "P001"). */
    id: string;
    name: string;
    /** Gender code from Theographic data: "M", "F", or "U" (unknown). */
    gender?: string;
    /** OSIS verse IDs where this person appears (e.g. ["Gen.1.1", "Matt.1.1"]). */
    verseRefs: string[];
    description?: string;
    /** Hebrew or Greek etymology/meaning of the name, e.g. "father of a multitude". */
    nameMeaning?: string;
    /** Which dataset supplied the name meaning. */
    nameMeaningSource?: 'bibledata';
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};

export type Place = {
    /** Theographic place ID. */
    id: string;
    name: string;
    lat?: number;
    lng?: number;
    /** Geocoding confidence 0–1, if provided by source data. */
    confidence?: number;
    /** Theographic geocoding precision category, e.g. "Rough", "Related-Within". */
    precision?: string;
    /** OSIS verse IDs where this place appears. */
    verseRefs: string[];
    description?: string;
    /** Which dataset supplied the coordinates: 'theographic', 'openbible', or 'merged'. */
    source?: 'theographic' | 'openbible' | 'merged';
    /** OpenBible lookup ID, preserved for provenance when coordinates were sourced from OpenBible. */
    openBibleId?: string;
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};

export type BibleEvent = {
    /** Theographic event ID. */
    id: string;
    name: string;
    /** Approximate date string, if available (e.g. "~1000 BC"). */
    date?: string;
    /** OSIS verse IDs where this event occurs. */
    verseRefs: string[];
    description?: string;
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};

export type DictionaryEntry = {
    /** Lowercased, trimmed term - used as primary key. */
    id: string;
    /** Original display term. */
    term: string;
    definition: string;
};

// ─── Cross-References ─────────────────────────────────────

/**
 * Type of relationship between two cross-referenced passages.
 * - quotation:    Direct quotation (NT quoting OT)
 * - allusion:     Indirect reference or echo
 * - theme:        Shared thematic content
 * - keyword:      Shared significant keyword(s)
 * - parallel:     Synoptic or parallel account (e.g. Gospel parallels)
 * - unclassified: Relationship exists but type is not yet determined
 */
export type CrossReferenceType =
    | 'quotation'
    | 'allusion'
    | 'theme'
    | 'keyword'
    | 'parallel'
    | 'unclassified';

export type CrossReference = {
    /** Deterministic ID: `${sourceVerse}→${targetVerse}` */
    id: string;
    /** OSIS ID of the referring verse, e.g. "Matt.4.4" */
    sourceVerse: string;
    /** OSIS ID of the referred-to verse, e.g. "Deut.8.3" */
    targetVerse: string;
    /** Classification of the cross-reference relationship. */
    type: CrossReferenceType;
    /** Number of community votes (from OpenBible dataset). Higher = stronger signal. */
    votes: number;
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};

// ─── Graph Primitives ─────────────────────────────────────

/**
 * The semantic class of a node in the scripture graph.
 * - verse:   A single OSIS verse (Gen.1.1)
 * - person:  A Theographic person entity
 * - place:   A Theographic place entity
 * - event:   A Theographic event entity
 * - book:    A canonical Bible book (Gen, Matt, …)
 * - chapter: A chapter within a book (Gen.1, Matt.5, …)
 */
export type GraphNodeType = 'verse' | 'person' | 'place' | 'event' | 'book' | 'chapter';

export type GraphNode = {
    /** Namespaced ID, e.g. "verse:Gen.1.1", "book:Gen", "person:moses_1". */
    id: string;
    type: GraphNodeType;
    /** Human-readable label for display (e.g. "Gen 1:1", "Moses"). */
    label: string;
    /** Original record from the source table, carried opaquely for renderer use. */
    data?: unknown;
};

/**
 * The broad category of a graph edge - determines which underlying dataset
 * the edge was derived from and whether it is stored or synthesized.
 *
 * - cross-reference: Stored in the Dexie `crossReferences` table (~340K rows).
 * - entity-mention:  Synthesized on demand from `person.verseRefs` / `place.verseRefs` /
 *                    `event.verseRefs` - never materialised as Dexie rows.
 * - genealogy:       Reserved for the future `relationships` table (v0.4.0+).
 */
export type GraphEdgeCategory = 'cross-reference' | 'entity-mention' | 'genealogy';

export type GraphEdge = {
    /** Deterministic edge ID, e.g. the CrossReference id "Gen.1.1→Jer.10.12". */
    id: string;
    /** Namespaced source node ID, e.g. "verse:Gen.1.1". */
    source: string;
    /** Namespaced target node ID, e.g. "verse:Jer.10.12". */
    target: string;
    category: GraphEdgeCategory;
    /**
     * Subtype within the category.
     * For cross-reference edges this is a CrossReferenceType string.
     * For entity-mention edges it will be the entity type ('person', 'place', 'event').
     */
    type: string;
    /** Relative strength signal - votes for cross-references, 1 for synthesized edges. */
    weight?: number;
};

// ─── Lexicon / Strong's ───────────────────────────────────

/**
 * A single entry in the Strong's Exhaustive Concordance lexicon.
 * Hebrew entries are sourced from BibleData/HebrewStrongs.csv.
 * Greek entries require a separate tagged source (not yet integrated).
 */
export type LexiconEntry = {
    /** Primary key: Strong's identifier, e.g. "H430" or "G2316" */
    id: string;
    /** Same as id - kept for explicit querying/display. */
    strongsNumber: string;
    language: 'hebrew' | 'greek';
    /** Original language word in Hebrew/Greek script. */
    lemma: string;
    /** Latin transliteration, e.g. "elohim" */
    transliteration: string;
    /** Strong's classic respelling showing how to say the word, e.g. "el-o-heem'" */
    pronunciation?: string;
    /** Short English gloss (first definition line). */
    gloss: string;
    /** Full entry text (transliteration header + all definitions). */
    description?: string;
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};

// ─── Topical Index (Nave's, issue #28) ─────────────────────

/** One scripture reference inside a topic section. `osis` may be a range ("Matt.5.43-Matt.5.48"). */
export type TopicRef = {
    osis: string;
    /** Human label as printed in Nave's, e.g. "Mt 5:43-48" or a bare "5". */
    label: string;
};

/**
 * One labeled row inside a topic section. Bare sections ("Of enemies" and
 * its verse pile) hold a single entry with an empty label; "Instances of"
 * sections hold one entry per instance ("Esau forgives Jacob", ...).
 */
export type TopicEntry = {
    label: string;
    refs: TopicRef[];
};

/** One outline line of a topic: a heading, its labeled entries, and any "See X" pointers printed inside it. */
export type TopicSection = {
    heading: string;
    entries: TopicEntry[];
    /** Slugs of cross-referenced topics pointed to from within this section. */
    seeAlso: string[];
};

/** A Nave's Topical Bible entry, seeded from naves-topics.json. */
export type Topic = {
    /** Primary key: slug of the topic name, e.g. "forgiveness". */
    id: string;
    /** Display name, e.g. "Forgiveness". */
    name: string;
    sections: TopicSection[];
    /** Total scripture references across all sections. */
    refCount: number;
    /** Slugs of cross-referenced topics ("See ..." pointers). */
    seeAlso: string[];
};

// ─── Graph Engine Types ────────────────────────────────────

/**
 * Filters that constrain what the neighborhood engine returns.
 * All fields are optional - omitting a filter means "include everything."
 */
export type GraphFilters = {
    /** Limit to specific edge categories. Default: all categories. */
    edgeCategories?: GraphEdgeCategory[];
    /** Limit to specific edge subtypes (e.g. 'quotation', 'allusion'). Default: all. */
    edgeTypes?: string[];
    /** Hard cap on number of nodes in the result. Default: 120. */
    maxNodes?: number;
    /** Limit to specific node types in the result. Default: all. */
    nodeTypes?: GraphNodeType[];
};

/**
 * Result of a bounded neighborhood traversal.
 * Always includes the seed node even when the cap is exceeded on the first hop.
 */
export type NeighborhoodResult = {
    nodes: GraphNode[];
    edges: GraphEdge[];
    /** True when the hard node cap was hit and results were truncated. */
    truncated: boolean;
    /**
     * Approximate total available nodes (only set when truncated is true).
     * Not computed in Phase 3 - reserved for a future pass.
     */
    totalAvailable?: number;
};

/**
 * Book-to-book cross-reference density matrix.
 * Outer key: source book OSIS ID (e.g. "Gen").
 * Inner key: target book OSIS ID (e.g. "John").
 * Value: count of verse-level cross-references between those two books.
 */
export type BookConnectionMatrix = Map<string, Map<string, number>>;

// ─── Search Index Cache ───────────────────────────────────

export type SearchIndexCache = {
    /** e.g. "minisearch:KJV" */
    id: string;
    translationId: string;
    /** JSON.stringify'd MiniSearch index */
    serializedIndex: string;
    /**
     * What the index was built from: the translation's installed dataset
     * version and hash plus the index configuration. A record whose key
     * differs from the current one is stale (issue #164).
     */
    key: string;
    createdAt: number;
};

// ─── Book Metadata ─────────────────────────────────────────

export type Testament = 'OT' | 'NT' | 'AP';

export type BookMeta = {
    osisId: string;
    name: string;
    abbrev: string;
    testament: Testament;
    chapters: number;
};

// ─── Genealogy relationships ───────────────────────────────

export type RelationshipType =
    | 'father-of'
    | 'mother-of'
    | 'spouse-of'
    | 'sibling-of'
    | 'half-sibling-same-father'
    | 'ancestor-of';

export type Relationship = {
    /** Deterministic ID derived from members + relationship type */
    id: string;
    /** Theographic ID of the source person */
    personFrom: string;
    /** Theographic ID of the target person */
    personTo: string;
    /** Mapping union of edge-types */
    type: RelationshipType;
    /** Field-level provenance. See docs/data-architecture.md §4.2. */
    sources?: SourceRef[];
};
