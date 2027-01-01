# Data Platform Architecture

> **Status:** Pipeline phases adopted (July 2026); client-side conflict surfacing pending (Phase C below). This
> document defines the architecture for Codex Scriptura's multi-source biblical data
> platform. It is the authoritative reference for provenance tracking, entity resolution,
> conflict handling, and merge rules.
>
> **What is implemented vs pending:**
> - Source Registry: **implemented** (`core/source-registry.ts` + `getSource()`); every dataset the pipeline consumes is registered (16 sources as of v0.4.3), and `recordImportRun` rejects an unregistered id
> - Provenance on entity records: **implemented** - `enrich:persons` / `enrich:places` write `sources: SourceRef[]` into the processed JSON
> - Conflict / competing claims model: **implemented in pipeline** - `ConflictStore` writes `data/processed/_metadata/conflicts.json`; the client-side Dexie `conflicts` table and UI surfacing remain pending (Phase C)
> - Entity resolution map: **implemented** - the five-stage resolver in `importers/enrich-persons.ts` populates `_metadata/resolution-map.json`
> - Import-run ledger: **implemented** - importers record runs to `_metadata/import-runs.json` via `core/import-runs.ts`
> - Domain-specific merge rules: enforced directly in the enrichment importers (the standalone `MergeEngine` class exists but is currently unused - `enrich-places.ts` implements the coordinate merge policy inline)

---

## 1. Design Principles

1. **Source isolation.** Every fact in the system traces back to a specific dataset, import run, and external identifier. No record should exist without knowing where it came from.

2. **Domain-specific precedence.** There is no single global "this dataset wins" rule. Each domain (persons, places, cross-references, lexicon, text) has its own precedence chain because different datasets are authoritative for different things.

3. **Field-level provenance.** A Person record might have its `name` from Theographic and its `nameMeaning` from BibleData. Provenance must track which source contributed each field, not just which source "owns" the record.

4. **Competing claims over silent merges.** When two sources disagree on a factual claim (e.g., conflicting genealogies), both claims are stored with their sources. The UI picks a display default based on precedence, but the alternative is preserved and surfaceable. Never silently flatten contradictions.

5. **Asserted vs. derived facts.** An asserted fact comes directly from a source dataset ("David is the father of Solomon" - BibleData). A derived fact is computed by our pipeline ("David appears in 1 Sam 16" - synthesized from verse-text entity matching). The system must distinguish these because derived facts can be recomputed; asserted facts cannot.

6. **Incremental adoption.** Existing importers and the Dexie client schema work today. The provenance model is additive - new fields on existing types, new tables alongside existing ones. No big-bang migration.

7. **Client-side budget.** Dexie/IndexedDB runs in the browser. The provenance metadata stored client-side must be the minimum needed for display ("sourced from Theographic") and conflict surfacing ("2 sources disagree on this field"). Full import-run audit logs and raw source records live in the build-time pipeline only, never shipped to the client.

---

## 2. Source Registry

Every dataset integrated into Codex Scriptura is registered with metadata that enables license compliance, reproducibility, and provenance tracking.

### 2.1 Registry Schema

```typescript
type SourceDataset = {
    /** Machine identifier, e.g. 'theographic', 'openbible-geo', 'bibledata' */
    id: string;
    /** Human-readable name */
    name: string;
    /** SPDX license identifier or 'public-domain' */
    license: string;
    /** Whether derived data may be redistributed in app bundles */
    redistributable: boolean;
    /** Canonical URL (repo or download) */
    url: string;
    /** Domains this source is authoritative for */
    domains: SourceDomain[];
    /** Precedence tier within each domain (lower = higher priority) */
    precedence: Partial<Record<SourceDomain, number>>;
    /** Version or commit hash of the dataset as imported */
    version?: string;
    /** For unpinnable hosts: the key in source-checksums.ts under which the reviewed download was accepted */
    checksum?: string;
};
```

Every source is either pinned (`version`) or checksum-accepted (`checksum`); a test in `core/resource-registry.test.ts` refuses one that is neither, and refuses a license the display table does not know.

### 2.2 Registered Sources (current)

The ids below are the keys of `SOURCES` in `core/source-registry.ts`; "pinned" means the fetch script reads a commit SHA that the registry mirrors, "checksum-accepted" means the host serves only its latest build and the download is verified against `core/source-checksums.ts` (see architecture.md, Stage 1).

| ID | Name | License | Domains | Notes |
|---|---|---|---|---|
| `theographic` | Theographic Bible Metadata | CC BY-SA 4.0 | persons, places, events, dictionary | Backbone for entity data; pinned |
| `openbible-geo` | OpenBible Geocoding | CC BY 4.0 | places | GPS coordinates with confidence; pinned |
| `openbible-xref` | OpenBible Cross-References (TSK-derived) | CC BY 4.0 | cross-references | ~340K input rows; checksum-accepted |
| `otnt-reference-map` | OT-NT Reference Map (balinjdl) | BSD-2-Clause | cross-references | Typed OT-NT overlay (quotation, allusion); pinned |
| `ubs-parallel-passages` | UBS Parallel Passages | CC BY-SA 4.0 | cross-references | Parallel-passage typing overlay; pinned |
| `openscriptures-greek` | OpenScriptures Greek Strong's Dictionary | CC BY-SA 3.0 | lexicon | Greek Strong's entries; pinned |
| `bibledata` | BibleData (Kaggle) | CC BY 4.0 | persons, relationships, lexicon | Name meanings, genealogy supplement, Hebrew Strong's; pinned |
| `kjv-text` | King James Version | Public domain | text | CrossWire OSIS with Apocrypha, Strong's-tagged and word-aligned; pinned |
| `web-text` | World English Bible | Public domain | text | USFX with `<wj>` markup; Strong's derived from the two morphology sources below; checksum-accepted (currently a pinned release asset, see architecture.md) |
| `oeb-text` | Open English Bible (US Edition) | CC0 | text | OSIS, NT and partial OT; pinned |
| `asv-text` | American Standard Version (1901) | Public domain | text | eBible USFX; its Strong's tagging is not shipped (issue #562); checksum-accepted |
| `bsb-text` | Berean Standard Bible | Public domain | text | eBible USFX; its Strong's tagging is not shipped (issue #562); checksum-accepted |
| `ylt-text` | Young's Literal Translation (1898) | Public domain | text | eBible USFX, untagged; checksum-accepted |
| `dby-text` | Darby Translation (1890) | Public domain | text | eBible USFX, Strong's-tagged with one number per English word per verse (issue #576), by the Hebrew verse numbering (issue #601); checksum-accepted |
| `oshb-morphhb` | OpenScriptures Hebrew Bible (morphhb / WLC) | CC BY 4.0 | morphology | Feeds the WEB OT Strong's derivation (issue #134) and places UBS's Hebrew verse numbers in the cross-references (issue #283); tells which verses of the DBY carry their own numbers (issue #601); not shipped as a reading text; pinned |
| `byzantine-majority-text` | Robinson-Pierpont Byzantine Majority Text | Public domain | morphology | Feeds the WEB NT Strong's derivation (issue #134); not shipped as a reading text; pinned |
| `naves` | Nave's Topical Bible (CrossWire SWORD module) | Public domain | topics | Topical index; checksum-accepted |

### 2.4 Resource Registry

A resource is what the user installs, credits and licenses; a dataset is how its content is stored (decision D2, issue #51). `core/resource-registry.ts` lists one `ResourceDefinition` per resource with its source registry ids, primary first, and `core/dataset-registry.ts` assigns every dataset to one resource: a translation and its Strong's postings are one resource, cross-references and the two aggregates derived from them are one, the Theographic persons, places and events are one, and Easton's, genealogy, each Strong's lexicon and Nave's are their own.

The descriptor the manifest ships is built, not written: `describeResource` takes the title, author, publisher and description from the definition and everything about license and provenance from the source registry and the accepted checksums, so the credits screen cannot say something the pipeline did not fetch. The resource's license is its primary source's unless the definition names the one that governs a mixed derivative, which is always the most demanding source's: cross-references are CC BY-SA 4.0 because the UBS overlay is, and the WEB is CC BY 4.0 because its Strong's tagging is derived from OSHB lemma data even though the text itself is public domain. `describeResource` refuses a resource that claims the public domain over a source that asks for credit. Every source keeps its own license and, where the upstream asks for it, its attribution wording in `provenance`; a source under a permissive software license (BSD, MIT, Apache) carries instead the notice redistributions must reproduce, verbatim from its LICENSE at the pinned commit (`licenseNotice`). Both live on the `SourceDataset` in the source registry, never in a resource definition, and tests refuse a CC BY source without attribution or a BSD/MIT/Apache source without a notice.

Every source also carries a machine-readable **acquisition record** (`SourceAcquisition`, issue #85) that the descriptor copies into `provenance`, so a distributed artifact says why it may be distributed: `basis` is one of `scan` (a public-domain edition digitised by us from a named scan), `public-domain-digital` (a digital text of a public-domain work from a distributor presenting it as such), `licensed`, `permission` or `other`; `source` names the scan, download or transcription; `method` how the text was produced (`download`, `ocr+manual-correction`); `verificationSources` lists third-party transcriptions consulted only to find errors, with corrections entered from the scan image, while `thirdPartyTranscriptionReused` stays false; `permissionRecord` identifies the written permission. `acquisitionProblem` enforces the invariants at build time (a scan never reuses a transcription, permission needs its record, a reused transcription needs rights) and the client guard refuses a descriptor whose sources lack the record. A translation's catalog record (`TranslationMeta`) is derived from its resource the same way, so the picker and the credits screen cannot disagree. Adding a license means adding a row to `LICENSES` there, and the tests fail until it exists.

### 2.3 Planned Sources (not yet integrated)

| ID | Name | License | Domains | Blocked on |
|---|---|---|---|---|
| `morphgnt` | MorphGNT | CC BY-SA 3.0 | morphology, text | Importer not built |
| `sblgnt` | SBL Greek NT | SBLGNT license | text | License review needed |
| `stepbible-lexicon` | STEPBible Lexicon | CC BY 4.0 | lexicon | Importer not built |

---

### 2.5 Commentary Content Format

Commentary content (issue #83) is **Codex Commentary Markdown v1**, a deliberately tiny, portable rich-text subset parsed by `packages/core/src/commentary.ts` with no Markdown package behind it: blocks separated by blank lines, a `## ` heading, `>` quotes, paragraphs where a single newline is a line break, `**strong**`, `*emphasis*`, `[text](https://...)` links on http(s) only, and backslash escapes. Anything outside the grammar is literal text, never markup and never an error, so raw HTML, images, tables, code and unsafe link schemes cannot become DOM; `CommentaryContent.svelte` renders the parser's tokens and never uses `{@html}`. Importers (#85) make an HTML source safe by converting it into the subset (`<i>` to `*x*`, `<p>` to paragraph boundaries, unsupported markup dropped with its text kept), not by preserving sanitized HTML, which keeps `.csdata` payloads presentation-neutral and indexable.

The format is versioned at the payload level: a commentary dataset's manifest entry carries `contentFormat: "codex-commentary-markdown/1"` (`COMMENTARY_CONTENT_FORMAT`), and the client refuses a dataset with any other value before fetching it. On the wire an entry is `{ id, startRef, endRef, lemmaRange?, heading?, content }` with strict OSIS verse ids. The range (`startRef` to `endRef`) is what the passage answers for in navigation; `lemmaRange` (`{ startRef, endRef }`) is what the edition's own lemma prints, and is present only where the two differ, as when a chain comments on verses its lemma does not quote (issue #546). It is not indexed and nothing in the app reads it yet: the panel shows the heading from the range and the lemma as printed; the stored `CommentaryEntry` adds `resourceId`, stamped from the manifest entry so two commentaries on one passage are told apart, and `chapters`, every chapter id the range touches (across books via the canon's chapter counts), which is a multi-entry index so "entries overlapping this chapter" is one index read with no interval arithmetic. `commentaryEntryProblem` rejects a ref that is not a strict OSIS verse id, that does not name a book by its exact OSIS id (the permissive name lookup is for user typing), or that names a chapter the book does not have, as well as reversed ranges, empty content and empty headings; verse maxima vary by text and are checked against the source at import. A bad entry aborts its dataset's install so the receipt is never written. Entry ids are local to their commentary: the table key is `[resourceId+id]`, so two resources may both use `john-3-16`.

### 2.6 Catena Aurea: importing from scans

The Catena Aurea (issue #85) is the first resource acquired from a scan rather than a digital text. The Internet Archive holds the Oxford edition of 1841 to 1845 as eight scan items (University of Toronto), one per part, each a source with `basis: scan`; the scan map in `import-catena-aurea.ts` (`CATENA_SCANS`) lists them with the chapters each owns. Every part is read the same way: `fetch-catena.ts` downloads its JP2 page-image bundle, the checksum-accepted acquisition artifact, and `pnpm run ocr:catena` runs `ocr/rapidocr_pages.py` in a pinned uv environment (`ocr/pyproject.toml`, `uv.lock`, `.python-version`; RapidOCR on ONNX Runtime, models shipped inside the locked package) to write `data/texts/catena/ocr/<item>.rapidocr.json`: per leaf the lines and words with boxes, rendered at a fixed width from the JP2, with the recogniser's character boxes grouped into words. The document records the bundle checksum, package versions, model checksums and configuration; `readScanPages` refuses one not generated from the accepted bundle, and `ocr:catena` regenerates only when one of those changed. RapidOCR's detector drops a line on about one page in three (mostly one a margin note sits beside) and sometimes the left part of a line, so after the page pass the script crops every gap of about two line pitches between column lines, and the blank left of a line starting well inside the column, and reads the crop again at the page's scale, first with the page pass's thresholds and then with lower ones; a recovered line carries the pass that found it (`rapidocr-pages/2`). `importers/rapidocr-json.ts` scales it to the scan's own pixels, restores the spaces the recogniser drops inside a line from the edition's own vocabulary (every part read once without it, then settled: a glued form rare beside its parts is cut where the characters show the gap, a compound the edition prints as one word stays), and yields the `OcrPage` shape the parser reads.

The Archive's own OCR was the first reading of four parts (`catenaaureacomme0*`) and stayed while it matched RapidOCR on the running text; it went when its margin citations proved unreadable (2026-09-29, on #85: on the Mark part alone RapidOCR cut citation disagreements with the transcription from 162 to 23 and lexical ones from 936 to 794, while losing fewer lines than the second-batch parts already accepted), so that one engine, one page format and one parser cover the whole edition and the provenance of every entry reads the same.

The chain is then: checksum-accepted bundle -> pinned OCR -> leaf-keyed line corrections (`corrections/catena-aurea.ocr.json`, applied before parsing; the only way to repair a garbled author token) -> parser -> excerpt-keyed corrections -> corpus. `import-catena-aurea.ts` reads the pages through two stages:

- `importers/djvu-xml.ts` holds the page model: lines of words with coordinates and leaf index, the printed margin told from the running text by column (the text is justified, so a word starting beyond the right edge or ending before the left one is margin), the running head, the signature mark and small-type footnotes stripped, the printed page number kept. The footnote detector misses some lines, so fragments of footnotes stand inside excerpts (#429). Its reader of the Archive's page XML remains for comparing readings, not as an input.
- `importers/catena-aurea.ts` parses the edition's layout: "CHAP. N." on its own line; the Gospel lemma as indented, numbered lines in larger type; the chain flush left, each excerpt opening with the Father's name in small capitals (the OCR's upper case, with glyph noise repaired only when the result names a known author); "Ver. N" margin markers and margin citations attached to the excerpt on their line. One `CommentaryEntry` per lemma block, ids `catena-<gospel>-<chapter>-<verses>`, every entry carrying a `source` locator (item, leaves, printed pages). A chapter head always closes a block, so a lemma the edition runs over a chapter end comes out as two blocks, the first with no chain; a join read from the page (`corrections/catena-aurea.joins.json`, applied after the excerpt-keyed corrections) makes them one passage again, with both lemmas and the one chain, its range and heading over both chapters ("Matthew 15:39-16:4", id `catena-matt-15-39-16-4`, issue #541). A join is refused unless the first block has a lemma and no chain and ends its chapter, the second is the next block and begins the next chapter, and both begin on the leaf the record names. A chain that comments on verses its lemma does not print (Matthew 5:14, whose chain goes on to 5:15 and 5:16) is widened for navigation by a record in `corrections/catena-aurea.navigation.json`: the range becomes 5:14-16, the lemma and the chain stay exactly as printed, and the entry keeps the printed verses as its `lemmaRange`. It is refused unless it finds exactly the block it names with the lemma it quotes, and every verse it adds is one no other block covers. The comparison with the transcription and the citation corrections name such a block by its printed verses. The importer refuses an entry whose lemma cannot be read on the leaf its locator names.

The Dominican House of Studies transcription is an **error-detection oracle only**: `verify-catena-oracle.ts` aligns our excerpts with it and reports block, count and text disagreements with the scanned page each comes from. Nothing is copied from it; the scanned page image is read and the reading recorded as the fix in `packages/data-pipeline/corrections/catena-aurea.json`, one exact replacement per excerpt, addressed by scan item, verse range, the occurrence of that range within the scan (the edition prints some verses as several lemma blocks) and excerpt number, with the leaf it was read from. A correction that no longer matches fails the import. The oracle checks attribution and citation independently of the text, so a perfect excerpt under the wrong Father is still a finding. Every chapter is owned by exactly one scan part and ids are unique across the assembled corpus (the only allowed repeat is consecutive blocks of one scan on one verse range, suffixed `_2`, `_3` in reading order); a scan the run needs but cannot find is an error, never a shorter corpus. Every reading so far, for corrections, page reviews and reviewed discrepancies alike, was made by an AI model (Claude) reading the page image, with no second reader; a page review names its reviewer, and a record that names none is an AI model's reading too. The app says which citations were checked and by an AI reading (`src/catena-provenance.ts`). The build reproduces the dataset from the pinned OCR archive (`catena-ocr.manifest.json`), the files under `packages/data-pipeline/corrections/` (corrections, line corrections, page reviews, questions, reader forms and verified transforms), the pipeline's English Bible texts in `data/texts/` and the processed KJV verses (`data/processed/kjv-verses.json`). The scans themselves are needed only to regenerate the OCR.

Sample-first: `pnpm run import:catena -- --chapters Matt.3,Matt.5,John.1` writes to `data/processed/_samples/`, which never ships. Before the corpus is registered, `pnpm run accept:catena` runs the whole chain as a sequential gate. Completeness is proven from the scans first, not from the transcription (which has errors of its own): entries for all 89 Gospel chapters (a passage over a chapter end covers the rest of its first chapter and the start of its last), and every canonical verse no entry covers explained by a versification note in `corrections/catena-aurea.versification.json`, read from the page (none is needed today), and a note whose verses an entry does cover fails the gate, so the two cannot disagree. A lemma with no excerpt under it is refused, and so is a chapter head the parser met inside a lemma that no join record answers. Then the comparison with the transcription, in three parts. Blocking, each to zero unresolved before the next counts: structure, identity, and suspected omissions (a run of four or more words the transcription has inside an excerpt and ours does not, which is usually a printed line the OCR lost beside a margin note). An omission is cleared only by a correction read from the page or by a review of that very finding naming the runs. One whose excerpt runs over a held-out benchmark page cannot be read; it may stay open only under an approved exception in `corrections/catena-aurea.gate-exceptions.json`, which names that finding by its fingerprint, the reason and who approved it, and which fails the gate once the finding changes. The reader marks such an excerpt as possibly incomplete, shows the open question and links every scanned page it runs over. Audited: the other differences in words, of which a seeded sample of 100 was read on the page and about half proved to be the transcription's own (`benchmark/catena/README.md`). Reported: every such difference, counted by shape in `data/processed/commentary-catena-aurea.gate-report.json`; none is waived or taken for an error. A finding whose page image was read and judged not to show an OCR error (the transcription's own boundary or editorial errors) is recorded in `corrections/catena-aurea.discrepancies.json` bound to the finding it reviewed: kind, id, a fingerprint of the disagreement and the leaf whose image decided it. A review whose finding changed or vanished fails the gate rather than hiding a regression. Every record under `corrections/` is checked as it is loaded, before any page is read (`importers/catena-records.ts`): one that has a field its type does not know, does not name the scan and leaf it was read from, or holds a word outside the known ones for a status, scope, verdict or kind of reviewer stops the import or the gate, which names the file and the record. Nothing is ever resolved by bending the scan text towards the oracle.

On acceptance the gate writes `packages/data-pipeline/catena-aurea.acceptance.json`: the corpus by SHA-256, the OCR archive it was built from and the gate's counts. The dataset is registered on that record: `pnpm run setup:catena` builds the corpus and refuses to publish one whose checksum is not the accepted one, so a change to a correction file means running the gate again and committing its record.

The OCR documents are the one input that cannot be fetched from its origin: regenerating them takes the 2.9 GB of scans and hours of OCR. They are kept as a versioned archive (`pnpm run pack:catena-ocr -- --version catena-ocr-vN` writes `data/archives/catena-ocr-vN.tar.xz` and `packages/data-pipeline/catena-ocr.manifest.json`, with the archive's checksum and each document's). `pnpm run fetch:catena-ocr` retrieves the archive from the release the manifest pins, verifies it and every document in it, and never replaces a differing local document unless forced. The gate refuses a corpus built from documents that are not the pinned archive's. The transcription the gate compares with is fetched by `pnpm run fetch:catena-oracle`, pinned by checksum, so the gate can be run from a clean checkout; the import never reads it. The app is served the processed corpus only, never the OCR documents.

## 3. Domain-Specific Merge Precedence

Each data domain has its own precedence rules. "Precedence" means: when displaying a single value for a field, use the highest-precedence source. Lower-precedence values are preserved as competing claims, not discarded.

### 3.1 Persons / Places / Events (Entity backbone)

| Priority | Source | Role |
|---|---|---|
| 1 | Theographic | Primary - provides IDs, names, verse references, GPS coords for places |
| 2 | BibleData | Enrichment - name meanings (`PersonLabel`), additional verse links |
| 3 | OpenBible Geocoding | Enrichment - higher-confidence GPS coordinates for places |

**Field-level rules:**
- `id`: Always Theographic ID (canonical anchor)
- `name`: Theographic (display name)
- `verseRefs`: Union of all sources (additive, no conflict possible)
- `lat`/`lng` (places): Prefer OpenBible when confidence > Theographic; store both with source tags
- `nameMeaning` (persons): BibleData is the only source; no conflict
- `description`: Theographic primary; BibleData enrichment stored separately if different

### 3.2 Relationships / Genealogy

| Priority | Source | Role |
|---|---|---|
| 1 | Theographic `People.csv` family columns (`father`, `mother`, `partners`, `children`, `siblings`) | Primary - every value is a personLookup ID in the app's own ID space, so no cross-dataset name matching is needed |
| 2 | BibleData `PersonRelationship` | Supplement - only relationship types Theographic does not model (`ancestor-of`, `half-sibling-same-father`), admitted only when both endpoints resolve exactly via the `bibleDataId` mapping |

> **History:** BibleData was originally the primary genealogy source, matched by name.
> Name matching collapsed unresolved names onto the most prominent same-named person
> (215 children with multiple fathers), so the importer was rewritten (2026-07) around
> Theographic's ID-native family columns with BibleData demoted to a strictly-resolved
> supplement. See the header comment in `importers/import-genealogy.ts`.

**Conflict policy:** Genealogical relationships are the most contradiction-prone domain in biblical data. When two sources assert conflicting parentage (e.g., differing ancestries in Matthew 1 vs. Luke 3), **both claims are stored** with their source attribution. The UI displays the higher-precedence source's claim by default but surfaces a "competing claims" indicator.

### 3.3 Cross-References

| Priority | Source | Role |
|---|---|---|
| 1 | OpenBible/TSK | Primary - verse-to-verse links with community vote weights |
| 2 | OT-NT-Reference-Map / UBS Parallel Passages | Type classification overlay - the only source of `quotation`. UBS verse pairs are typed from their per-word match data (quotation when at least half the NT verse fully matches, or a five-word run does); OT-NT chapter pairs carry curated q/a/p codes, and a chapter-level quotation needs the verse pair attested at 3 votes. The higher-priority label wins when both match; see `parse-typed-overlays.ts`. UBS numbers the Hebrew Bible as the BHS does (Ps 22:2 for Ps 22:1), so each reference is turned into its canonical verse first; one with no single English verse makes no pair and is named in the import output |
| 3 | (future) STEPBible | Enrichment - additional typed cross-references |

**One record per pair:** OpenBible lists ~42K pairs in both directions with independent votes. The importer collapses every row onto one undirected pair, oriented canonically (`sourceVerse` is the later verse in canon order, `targetVerse` the earlier - so quotations and allusions are always stored NT -> OT), with `votes` = the max either listing received and the type classified once from that. Readers query both indexes and show a pair at both ends; the graph never double-counts it.

**Edge type isolation:** Cross-reference edges are stored with their `CrossReferenceType`. Topical/thematic links (`theme`, `keyword`) must remain distinct from textual links (`quotation`, `allusion`, `parallel`) in both storage and query. The current schema already enforces this via the `type` field.

### 3.4 Lexicon / Strong's

| Priority | Source | Role |
|---|---|---|
| 1 | Strong's numbers | Primary key - the universal identifier for original-language words |
| 2 | BibleData `HebrewStrongs` | Primary Hebrew data - definitions, transliterations |
| 3 | OpenScriptures Strong's dictionary | Primary Greek data - lemmas, transliterations, definitions |
| 4 | (future) STEPBible / OSHB enrichment | Extended glosses, morphological data |

**Merge rule:** Lexicon entries are keyed by Strong's number. Hebrew and Greek come from different sources and never overlap. If two sources ever provide the same field (e.g., `gloss`), prefer the language's primary source, store the alternative.

### 3.5 Translation Texts

**Texts are never merged across datasets.** Each translation is a self-contained, immutable dataset identified by its `translationId`. There is no precedence - they coexist. A verse in KJV and a verse in WEB are separate records, never blended.

The only cross-text operation is Strong's number assignment (`VerseRecord.lemmas`), which maps original-language tags from a morphologically tagged source onto a translation's verses. This is a join, not a merge.

---

## 4. Provenance Model

### 4.1 Build-Time Provenance (Pipeline)

Every import run is logged with metadata sufficient to reproduce the import:

```typescript
type ImportRun = {
    /** UUID for this import execution */
    id: string;
    /** Registered source dataset IDs - every upstream this run consumed */
    sourceIds: string[];
    /** ISO 8601 timestamp */
    timestamp: string;
    /** Git commit hash of the data-pipeline code */
    pipelineVersion: string;
    /** Source file paths or URLs consumed */
    inputFiles: string[];
    /** Record counts: created, updated, skipped, conflicted */
    stats: {
        created: number;
        updated: number;
        skipped: number;
        conflicts: number;
    };
};
```

Import runs are written to `data/processed/_metadata/import-runs.json` during pipeline execution. They are **not** shipped to the client - they exist for auditability and reproducibility only.

### 4.2 Client-Side Provenance (Dexie)

Client-side provenance must be lightweight. Every entity record carries a `SourceRef[]` array indicating which sources contributed to it:

```typescript
type SourceRef = {
    /** Source dataset ID from the registry */
    sourceId: string;
    /** The record's identifier in the source dataset (for traceability) */
    externalId?: string;
    /** Which fields this source contributed */
    fields: string[];
};
```

This is attached to entity types as an optional field during the migration period:

```typescript
type Person = {
    // ... existing fields ...
    /** Provenance: which sources contributed to this record's fields */
    sources?: SourceRef[];
};
```

**Why `SourceRef[]` and not a single `source` string:**
The current `Place.source` field (`'theographic' | 'openbible' | 'merged'`) conflates "who contributed" with "was there a merge." A record enriched by two sources needs both attributed - the `'merged'` value loses information about which source provided which field.

### 4.3 Dataset Identity (Client)

Schema versioning and dataset versioning are separate mechanisms (decision D1, issues #310/#311):

- The pipeline hashes every logical dataset before splitting it and writes `static/data/manifest.json` with `id`, `version` (derived from the hash), `contentHash`, `recordCount`, `files[]` and `fileHashes[]` (the SHA-256 of each published file, in the order of `files`) per dataset. The import-run ledger records the same identities per publish.
- The client stores one `InstalledDataset` row per dataset in the Dexie `datasets` table (`id`, `version`, `contentHash`, `installedAt`, `recordCount`). On boot each dataset's row is compared with the manifest entry; only a missing, stale or legacy copy is replaced. A row with the manifest's identity and another record count is stale: v0.4.3 only warned when a file held another number of records than the manifest said, and wrote the manifest's identity over them. An install streams part by part: clear plus identity removal once the first part has been checked, one transaction per part, identity last, so the row is a receipt for a complete install and an interruption reads as missing. A receipt with another count than the manifest is stale, and at the first start after an install the rows are counted once against it (`counted` marks that it was done). An installed translation, and an installed shared dataset that comes in one file, is replaced whole instead: its parts are collected and checked, then clear, insert and identity happen in one transaction, so a failed or interrupted update leaves the installed copy untouched. That holds every part of one dataset in memory at once (the largest, DBY, is 21.2 MB of JSON); the cross-references come in three, and are missing until the next good start when the second or third file fails, when the disk is full, or when the tab is closed before the last one is written. Keeping them through that is #440. The browser checks each file against its hash in the manifest and trusts the manifest itself (D6); it never computes the content hash.
- What an install checks before it writes (issue #441), and what that proves:

  | Check | Applies to | Finds | Does not find |
  |---|---|---|---|
  | The bytes of each file have the SHA-256 the manifest gives for it | every file, before it is parsed | a changed byte, a file cut short, the file of another deploy or another dataset, whatever its count and shape | anything the deploy itself got wrong: file and hash come from the same pipeline run and the same server, so this says the file is the published one, not that its content is right, and it is no protection against somebody who can change the server. A manifest without `fileHashes` (an older deploy) and a page without `crypto.subtle` (served without https) skip it |
  | The manifest entry is complete, and a translation has at least one record | the manifest | a manifest that would replace a text with nothing. The whole manifest is then ignored and the app goes on with what the device holds | |
  | Every record has something under each key the dataset needs, and a verse names the translation it is installed for | every part, as it arrives | a file that is no dataset, a broken record, the file of another translation | wrong values under the right keys |
  | The number of records is the manifest's | every dataset, before its last part is written | a part cut short, missing, doubled or of another length | wrong content of the right length |
  | Each cross-reference leads from a verse to a verse: two verse ids of known books | the cross-references | a link nothing could open | a verse that text does not have, or a link to the wrong verse |
  | No record comes twice (each kind of dataset says what sets its records apart) | every dataset, before the part that repeats it is written | a record that would be stored over another, so that the device holds fewer than the receipt says | two records that say the same under different keys |
  | Each verse has a text and whole numbers from 1 up, is in a known book, carries the id its fields spell, and does not end before it begins | translations, first install and update | a verse that could not be opened or would stand in the place of another | a chapter or verse a text does not have. The numberings differ, so the pipeline checks that against each text's own reference |

  Only the first check sees the words; the others stay for the cases that skip it, and because they also catch what the pipeline itself could have got wrong. A file that differs is refused like any other fault: the installed copy stays and the run ends unfinished. It may be the manifest that is out of date, when a deploy lands between it and the file. A run keeps the manifest it began with; the next start, a retry, and the run after the connection came back each read a new one, and install from that. `contentHash` is identity and is not computed in the browser: it is taken over the dataset before it is split, and a split dataset never exists in one piece there. For a dataset in one file the two are the same. A dataset other than a translation may be empty when the manifest says so; of those registered only the genealogy can come out that way, when its source is missing.
- The Dexie schema version moves only when the storage shape changes. v30 added the table and backfilled `version: "legacy"` rows for everything a profile already held, so each legacy copy reconciles exactly once.
- Manifest format 2 (issue #51) adds `resources[]`, one `ResourceDescriptor` per resource with published content, and a `resourceId` on every dataset entry. The client rejects a manifest whose descriptors are incomplete or whose datasets name a resource it does not describe. Every install writes the descriptor on the receipt (`InstalledDataset.resource`, with its `resourceId`), in the transaction that writes the receipt, so a copy and what is said of it come and go as one: an update that fails leaves the old text with its own title, licence and sources (issue #634), and with no network a commentary is found and credited from its receipt alone. On boot `syncResourceCatalog` writes all descriptors to the Dexie `resources` table (v33), which is the catalogue: what the last manifest said, installed or not. It drops any the deploy no longer ships unless a receipt still names it. In the same step `describeInstalled` writes the manifest's words on the receipt of each copy the manifest still has, so a corrected licence arrives without a download. It does so again at the end of a run, unless the catalogue says something else by then: a run from a newer manifest has been there, in another tab. A copy the manifest has another version of keeps its own, and so does an index or an aggregate beside an old copy of what it was computed from. After a retry or a download from the Library it only fills in receipts that say nothing yet, because the manifest at hand may be older than the last run's. Both are read together, by `getResources` for Credits, the Library and the source names, and by `getInstalledCommentaries` for the commentary panel and the palette: a receipt's description for what is installed, the catalogue's for the rest. Where the datasets of a resource are of two versions, both descriptions are credited, each as installed in part. A receipt from v0.4.3 has no description; Credits then shows the catalogue's and says that it is not this copy's, without a version or a date. Until a manifest has arrived, or on a disk too full to store one, those words come from `virtual:resource-catalog`, which `vite-plugins/resource-catalog.ts` builds into the app from the same registries. A resource's `version` folds in the identity of each dataset under it, so a translation's version moves when its verses or its postings do.

### 4.4 Fact Classification

Every provenance-tracked datum is implicitly one of:

| Class | Definition | Example | Recomputable? |
|---|---|---|---|
| **Asserted** | Directly stated in a source dataset | "Moses is male" (Theographic) | No - delete source, lose fact |
| **Derived** | Computed by pipeline logic from source data | "Moses appears in Exod.2.1" (from verse-text matching) | Yes - re-run pipeline |
| **Competing** | Two+ sources assert conflicting values for the same field | Theographic says X coords, OpenBible says Y coords | No - both preserved |

The `SourceRef.fields` array distinguishes asserted from derived: if a field is listed in a `SourceRef`, the source asserted it. If a field exists on the record but no `SourceRef` claims it, it was derived.

---

## 5. Conflict and Competing Claims

### 5.1 When Conflicts Arise

A conflict exists when two sources provide different values for the same field on the same resolved entity. Examples:
- Theographic and OpenBible provide different GPS coordinates for the same place
- Two genealogy sources disagree on parentage
- Two lexicon sources provide different glosses for the same Strong's number

### 5.2 Conflict Storage

Conflicts are stored in a sidecar structure, not inline on the entity record. The entity record carries the **winning** value (determined by domain-specific precedence). The competing value is stored in a `ConflictRecord`:

```typescript
type ConflictRecord = {
    /** Deterministic ID: `${entityType}:${entityId}:${field}` */
    id: string;
    /** Entity type: 'person', 'place', 'event', 'relationship', 'lexicon' */
    entityType: string;
    /** Entity ID (canonical internal ID) */
    entityId: string;
    /** Field name where the conflict exists */
    field: string;
    /** The claims from each source, ordered by precedence (winner first) */
    claims: ConflictClaim[];
};

type ConflictClaim = {
    sourceId: string;
    value: unknown;
    /** Optional note explaining the claim (e.g., "Matthew 1 lineage" vs "Luke 3 lineage") */
    note?: string;
};
```

**Client-side storage:** Conflicts that matter for UI display (e.g., competing genealogies) are shipped as a `conflicts.json` static asset alongside entity data. The Dexie schema gains a `conflicts` table in a future version. Conflicts that are purely pipeline-internal (e.g., coordinate precision differences below display threshold) are logged but not shipped.

### 5.3 UI Surfacing

When an entity has conflicts:
- The `EntityDetailPanel` shows a small indicator (e.g., a footnote icon) next to conflicted fields
- Clicking the indicator expands to show the competing claims with their sources
- The user sees: "According to Theographic: X. According to OpenBible: Y."
- No opinion is expressed about which is "correct" - precedence determines the default display, but both are visible

---

## 6. Entity Resolution

### 6.1 The Problem

The same real-world entity (e.g., "Jerusalem") appears in multiple datasets under different identifiers:
- Theographic: `jerusalem_1`
- OpenBible: `Jerusalem`
- BibleData: `Jerusalem_1`

Entity resolution is the process of establishing that these refer to the same entity and mapping them to a single canonical ID.

### 6.2 Resolution Map

The resolution map is a static lookup table maintained in the pipeline:

```typescript
type ResolutionEntry = {
    /** Canonical internal ID (always the Theographic ID when available) */
    canonicalId: string;
    /** Entity type */
    entityType: 'person' | 'place' | 'event' | 'lexicon';
    /** Map of source dataset ID → external ID in that dataset */
    externalIds: Record<string, string>;
    /** How this mapping was established */
    method: 'exact-name' | 'normalized-name' | 'manual' | 'id-pattern';
    /** Confidence: 1.0 = certain, 0.8 = high, 0.5 = probable, <0.5 = uncertain */
    confidence: number;
};
```

**Resolution methods (in order of preference):**

1. **ID pattern match** (`confidence: 1.0`): BibleData uses `Moses_1` which directly maps to Theographic `Moses_1`. Deterministic, zero ambiguity.
2. **Exact name match** (`confidence: 0.95`): Normalized names match exactly and there is only one candidate in each dataset.
3. **Normalized name match** (`confidence: 0.8`): Names match after stripping punctuation, case-folding, and suffix removal. Single candidate required.
4. **Manual mapping** (`confidence: 1.0`): Human-curated for known edge cases (e.g., "Abram" ↔ "Abraham" when ID patterns don't align).

**Ambiguity handling:** When multiple candidates match (e.g., multiple people named "Judas"), the resolver skips the match entirely rather than guessing. Unresolved entities are logged and flagged for manual review.

### 6.3 Confidence Model

The `confidence` field on `ResolutionEntry` expresses how certain we are that two external records refer to the same real-world entity. It is **not** a data quality score - a low-confidence resolution means "we're not sure these are the same entity," not "this entity's data is bad."

Confidence thresholds:
- `>= 0.8`: Auto-merge. The winning source's fields are written to the canonical record; the losing source's fields are stored as enrichment or competing claims.
- `0.5 – 0.79`: Tentative merge. Fields are merged but a `ConflictRecord` is generated for review.
- `< 0.5`: No merge. The entity from the secondary source is stored as a separate record with a `tentativeMatch` pointer to the candidate canonical ID.

---

## 7. Pipeline Architecture

### 7.1 Current State

The pipeline logic lives in `packages/data-pipeline/src/importers/`, with thin top-level entry scripts (the `pnpm run` targets) delegating into it:
- `importers/import-theographic.ts` - reads Theographic CSVs, writes `persons.json`, `places.json`, `events.json`, `dictionary.json`
- `importers/enrich-places.ts` (entry: `enrich-places-openbible.ts`) - merges OpenBible GPS data into `places.json` under the confidence/drift policy documented in its header; records conflicts and provenance
- `importers/enrich-persons.ts` (entry: `enrich-persons-bibledata.ts`) - five-stage entity resolution joining BibleData name meanings into `persons.json`; populates `resolution-map.json` and `conflicts.json`
- `importers/import-cross-references.ts` - reads OpenBible TSV, writes `cross-references.json`
- `importers/aggregate-cross-references.ts` (entry: `aggregate-cross-references.ts`) - build-time aggregates over the cross-references (issue #38): `book-matrix.json` and `verse-degrees.json`, shipped as derived datasets whose manifest version folds in the source's content hash
- `importers/build-strongs-index.ts` (entry: `build-strongs-indexes.ts`, runs in `import:all` after the WEB derivation) - Strong's postings per tagged translation (issue #166): `strongs-index-<id>.json`, one `{ strongsId, osisIds }` record per id, built from the `lemmas` of the processed verses file. `importers/strongs-coverage.ts` holds the KJV and the DBY against the WEB, whose lemmas are derived from the original texts, and adds `inOriginal` where a number has fewer than two thirds of its verses, three or more are missing and no other number the translation uses for the word brings it up to two thirds (issue #599; 70 numbers in the KJV, 2,270 in the DBY, 781 of them with no verse at all, 2026-12-31). The index is shipped as a dataset derived from that translation
- `importers/import-genealogy.ts` - Theographic family columns (primary) + BibleData supplement → `genealogy.json`
- `importers/import-hebrew-strongs.ts` / `import-greek-strongs.ts` (entry: `import-lexicon.ts`) - BibleData Strong's CSV and OpenScriptures Strong's dictionary → `lexicon-hebrew.json`, `lexicon-greek.json`
- `importers/parse-typed-overlays.ts` - OT-NT-Reference-Map + UBS overlays → typed edge lookup for the cross-reference importer
- `core/bhs-versification.ts` - Hebrew-Bible verse numbers in the canonical numbering (D18), read from morphhb's `VerseMap.xml`; used by the WEB's Strong's derivation, the UBS overlay and `importers/strongs-numbering.ts`, and the `bhs` scheme #435 builds on
- `importers/strongs-numbering.ts` - takes the Strong's numbers off the verses a source tagged by another verse numbering (`strongsNumbering` in the source registry; the DBY, issue #601)
- `importers/import-osis.ts` / `import-usfx.ts` (entries: `import-kjv-osis.ts`, `import-web-usfx.ts`) - Bible text importers
- `core/validate-texts.ts` (entry: `validate-texts.ts`) - corpus invariant stage (issue #321), runs at the end of `import:all` and fails the pipeline on a hard error; structural checks against `core/kjv-versification.ts` (a generated per-chapter verse-count table, regenerate with `pnpm run generate:versification`) plus text-shape and alignment invariants; `core/golden.ts` is the anchor checker `golden-texts.test.ts` uses

### 7.2 Package Layout (current)

```
packages/data-pipeline/src/
  core/                          ← shared pipeline infrastructure
    source-registry.ts           - dataset definitions and license metadata
    entity-resolver.ts           - ResolutionMap + name normalization
    merge-engine.ts              - domain-aware merge class (currently unused; see 7.3)
    conflict-store.ts            - conflict record accumulation → conflicts.json
    import-runs.ts               - import-run ledger → _metadata/import-runs.json
    validate-texts.ts            - versification validation stage
    bhs-versification.ts         - Hebrew verse numbers → canonical verses
    csv.ts / xml.ts / paths.ts   - RFC 4180 CSV parser, note-safe XML helpers, path constants
    types.ts                     - pipeline-specific types (ImportRun, SourceRef, etc.)
  importers/                     ← individual dataset importers (see 7.1)
  *.ts                           ← thin entry scripts wired to pnpm run targets
```

### 7.3 Migration Path

**Phase A - Scaffolding. Done.**
Types, source registry, `ResolutionMap`, `MergeEngine`, and `ConflictStore` all exist in `core/`.

**Phase B - Adoption. Done (July 2026), with one deviation.**
- `importers/enrich-persons.ts` uses the `ResolutionMap` with a five-stage resolution strategy (ID match → name match → ID discriminant → label fallback → genealogy-context disambiguation), replacing ad-hoc `normalizeName` matching
- `importers/enrich-places.ts` implements the GPS coordinate merge policy (confidence thresholds, drift guard) **inline** rather than via the `MergeEngine` class - the class remains unused; either adopt it when a second merge domain appears or delete it
- `SourceRef[]` provenance is written to the pipeline JSON output
- `conflicts.json` is generated during enrichment passes
- Import runs are recorded to `_metadata/import-runs.json`; each run lists every registered source it consumed (`sourceIds`), and `recordImportRun` rejects IDs missing from the registry

**Phase C - Client integration. Pending.**
- Add `conflicts` Dexie table
- Surface competing claims in `EntityDetailPanel`
- Migrate `Place.source` field to `Place.sources: SourceRef[]`

---

## 8. Schema Summary

### 8.1 New Types (packages/core/src/types.ts)

```typescript
// ─── Source & Provenance ─────────────────────────────────

type SourceDomain =
    | 'persons' | 'places' | 'events' | 'dictionary'
    | 'relationships' | 'cross-references'
    | 'lexicon' | 'morphology' | 'text';

type SourceRef = {
    sourceId: string;
    externalId?: string;
    fields: string[];
};

// ─── Conflict Model ──────────────────────────────────────

type ConflictClaim = {
    sourceId: string;
    value: unknown;
    note?: string;
};

type ConflictRecord = {
    id: string;
    entityType: string;
    entityId: string;
    field: string;
    claims: ConflictClaim[];
};
```

### 8.2 New Types (packages/data-pipeline/src/core/types.ts)

```typescript
// ─── Source Registry ─────────────────────────────────────

type SourceDataset = {
    id: string;
    name: string;
    license: string;
    redistributable: boolean;
    url: string;
    domains: SourceDomain[];
    precedence: Partial<Record<SourceDomain, number>>;
    version?: string;
};

// ─── Import Tracking ─────────────────────────────────────

type ImportRun = {
    id: string;
    sourceIds: string[];
    timestamp: string;
    pipelineVersion: string;
    inputFiles: string[];
    stats: { created: number; updated: number; skipped: number; conflicts: number };
};

// ─── Entity Resolution ──────────────────────────────────

type ResolutionMethod = 'exact-name' | 'normalized-name' | 'manual' | 'id-pattern';

type ResolutionEntry = {
    canonicalId: string;
    entityType: 'person' | 'place' | 'event' | 'lexicon';
    externalIds: Record<string, string>;
    method: ResolutionMethod;
    confidence: number;
};
```

### 8.3 Existing Type Migrations (additive, non-breaking)

| Type | New field | Purpose |
|---|---|---|
| `Person` | `sources?: SourceRef[]` | Field-level provenance |
| `Place` | `sources?: SourceRef[]` | Replaces ad-hoc `source` field (backward-compatible) |
| `BibleEvent` | `sources?: SourceRef[]` | Field-level provenance |
| `CrossReference` | `sources?: SourceRef[]` | Track which xref dataset provided this edge |
| `LexiconEntry` | `sources?: SourceRef[]` | Track BibleData vs future STEPBible |
| `Relationship` | `sources?: SourceRef[]` | Track which genealogy source asserted this edge |

The existing `Place.source` and `Person.nameMeaningSource` fields remain for backward compatibility during migration. New code should read from `sources[]`; old code continues to work.

---

## 9. Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Provenance metadata bloats client-side JSON | Slower seed, more IndexedDB storage | Ship only `SourceRef[]` (minimal); keep `ImportRun` build-side only |
| Resolution map grows unmanageable | Manual review backlog | Auto-resolve at confidence >= 0.8; only flag ambiguous cases |
| Conflict UI adds complexity before it adds value | Users confused by "competing claims" on every entity | Only surface conflicts in domains where they matter (genealogy, coordinates); hide trivial conflicts |
| Existing importers break during migration | Data pipeline regression | Phase B adoption is opt-in per importer; existing scripts unchanged until explicitly migrated |
| Overengineering before real multi-source needs arise | Wasted effort on unused abstractions | Phase A is types + empty scaffolding only; no runtime logic until Phase B importers need it |

---

## 10. Relationship to Other Documents

- **[architecture.md](architecture.md):** Application architecture (stack, UI, Dexie schema, search). This document extends it with data platform concerns. `architecture.md` will reference this document for provenance and merge details.
- **[open-data-sources.md](open-data-sources.md):** Dataset catalog and import priority. This document formalizes the merge rules that `open-data-sources.md` describes informally.
- **[roadmap.md](roadmap.md):** Feature milestones. The data platform work targets v0.5.0 adoption, with scaffolding landing earlier.
- **[archive/architecture_reconnaissance.md](archive/architecture_reconnaissance.md):** The initial audit that motivated this document (now archived - superseded by this file). Some recommendations from the reconnaissance were refined here, notably: domain-specific precedence replaces global precedence, and field-level provenance replaces record-level.
