// @codex-scriptura/core - public API
export type {
    SourceDomain,
    SourceRef,
    ConflictClaim,
    ConflictRecord,
    VerseRecord,
    Translation,
    Annotation,
    AnnotationType,
    Tag,
    BibleReference,
    Theme,
    AccentColor,
    FontOptions,
    ReaderOptions,
    HighlightPreset,
    StartupOptions,
    UserPreferences,
    ScratchPadVerseBlock,
    ScratchPadState,
    Testament,
    BookMeta,
    SavedSearch,
    ConcordanceSearchMode,
    ConcordanceSearchQuery,
    LexicalMatch,
    ConcordanceSearchResult,
    AlignedSpan,
    LemmaGroup,
    LemmaSearchResult,
    Person,
    Place,
    BibleEvent,
    DictionaryEntry,
    CrossReference,
    CrossReferenceType,
    LexiconEntry,
    Topic,
    TopicSection,
    TopicEntry,
    TopicRef,
    SearchIndexCache,
    GraphNodeType,
    GraphNode,
    GraphEdgeCategory,
    GraphEdge,
    GraphFilters,
    NeighborhoodResult,
    BookConnectionMatrix,
    Relationship,
    RelationshipType,
    TranslationMeta,
    ResourceType,
    LicenseInfo,
    ProvenanceSource,
    ReuseBasis,
    SourceAcquisition,
    ResourceDescriptor,
    DatasetManifestEntry,
    DatasetManifest,
    InstalledDataset,
    BookMatrixEntry,
    VerseDegree,
    AggregateRecord,
    RawCommentaryEntry,
    CommentaryEntry,
    CommentarySourceLocator,
    CommentaryExcerptMeta,
    StrongsPosting,
    StrongsPostingRecord,
} from './types.js';

export { THEMES, COLUMN_WIDTHS, DENSITIES, STARTUP_MODES } from './types.js';
export { BOOKS, OT_BOOKS, NT_BOOKS, AP_BOOKS, findBook, bookDisplayName, bookShortName } from './books.js';
export type { RawVerse } from './verse-wire.js';
export { LEGACY_DATASET_VERSION, DATASET_MANIFEST_FORMAT, RESOURCE_TYPES, REUSE_BASES, translationDatasetId, strongsIndexDatasetId } from './datasets.js';
export type { DatasetPart } from './datasets.js';
export { extractLemmas, normalizeStrongsToken } from './verse-wire.js';
export { FUNCTION_WORDS, FUNCTION_WORD_RENDERINGS, UNMARKED_NUMBERS, WORD_PATTERN, countsOccurrences, onlyFunctionWords, rendersNumber } from './strongs-tagging.js';
export type { StrongsTagging } from './strongs-tagging.js';
export { parseVerseNotes } from './verse-notes.js';
export type { NoteRun, VerseNote } from './verse-notes.js';
export { resolveBook, parseReference, formatReference, toOsisId, parseOsisId, parseOsisPassage, compareCanonical } from './refs.js';
export type { ParsedOsisId } from './refs.js';
export { escapeHtml, escapeAttr, escapeRegex } from './escape.js';
export { COMMENTARY_CONTENT_FORMAT, parseCommentaryMarkdown, commentaryBlockKeys, commentaryLemma, commentaryEntryProblem, chaptersCovered, toCommentaryEntry, sourceLocatorUrl } from './commentary.js';
export type { CommentaryBlock, CommentaryInline } from './commentary.js';
export {
    verseNodeId,
    bookNodeId,
    chapterNodeId,
    personNodeId,
    placeNodeId,
    eventNodeId,
    crossReferenceToGraphEdge,
    makeVerseNode,
} from './graph.js';
