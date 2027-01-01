# Architecture

Codex Scriptura is an offline-first Bible study PWA. All reads and writes at runtime happen against a local IndexedDB database; the network is only needed once, to download the app shell and the seed data. Everything the app knows - translations, cross-references, people, places, genealogy, lexicons, topics - is produced ahead of time by a build-time data pipeline and shipped as static JSON.

This document describes the system as it exists in the code today. Deeper dives live in:

- [architecture-decisions.md](architecture-decisions.md) - where the architecture is going and why; dated decision records
- [data-architecture.md](data-architecture.md) - multi-source provenance, entity resolution, and merge model
- [core-vs-plugins.md](core-vs-plugins.md) - what belongs in core, what is a resource, what is a plugin
- [plugin-api.md](plugin-api.md) - draft plugin contract and the `.csdata` resource package
- [sync-and-accounts.md](sync-and-accounts.md) - future E2EE sync design

## System overview

```
BUILD TIME (Node, packages/data-pipeline)
  upstream sources          data/ (raw, gitignored)      data/processed/ (JSON)
  ─ eBible, CrossWire   →   fetch-*.ts               →   importers/*.ts        →   copy-to-static.ts
  ─ Theographic, OpenBible      (pinned + checksummed)       (parse, enrich,           (split files > 20 MB)
  ─ BibleData, morphhb...                                     validate)                      │
                                                                                             ▼
RUNTIME (browser)                                                                  static/data/*.json
  Dexie (IndexedDB)  ←  src/lib/seed.ts (first-boot seeding)  ←  fetch('/data/…')  ←  (gitignored, rebuilt in CI)
        │
        ▼
  SvelteKit 5 SPA - reader workspace, search, graph, settings
  (service worker precaches the app shell; seed JSON is fetched once, never cached)
```

## The stack

- **SvelteKit 2 + Svelte 5 runes** - `runes: true` is forced for all app code in `svelte.config.js`. The app is a pure SPA: `ssr = false`, `prerender = true` in `src/routes/+layout.ts`, built with `adapter-static` and an `index.html` fallback.
- **Dexie.js 4** (Apache-2.0, no usage limits - the "3 users" limit applies only to the separate Dexie Cloud service, which we do not use) wrapping IndexedDB.
- **MiniSearch** for client-side full-text indexing; **d3-force** and hand-rolled SVG for graph views; **Leaflet** for place maps; vanilla CSS driven by custom properties.
- **Node + tsx** for the data pipeline. No bundling step anywhere in the packages: the app consumes workspace packages as raw TypeScript source through Vite (`server.fs.allow: ['packages']`).
- **pnpm** workspaces, **Vitest** for unit tests, hand-rolled **playwright-core** scripts for e2e (`tests/e2e/`), Cloudflare Pages for hosting.

## Monorepo layout

The SvelteKit app lives at the repo root; `pnpm-workspace.yaml` adds `packages/*` and `plugins/*`.

| Package | Purpose |
|---|---|
| root (`codex-scriptura`) | The PWA itself: `src/routes`, `src/lib`, `src/service-worker.ts` |
| `@codex-scriptura/core` | Shared domain types, the canonical `BOOKS` table, reference parsing (`parseReference`, `toOsisId`), graph node/edge model. Zero runtime deps. |
| `@codex-scriptura/db` | The Dexie schema (`CodexDB`) plus every query/persistence helper. Depends only on `dexie` and `core`. |
| `@codex-scriptura/data-pipeline` | Build-time ETL (see below). Never shipped to the browser. |
| `@codex-scriptura/plugin-api` | Stub package - the contract is still a design doc (`docs/plugin-api.md`). |
| `plugins/example-votd` | Empty placeholder directory. |

Dependency edges: app → `core` + `db`; `db` → `core`; `data-pipeline` imports `core` (types, book table, versification helpers).

## The data pipeline

Everything under `packages/data-pipeline/`. Three layers:

- `src/*.ts` - thin CLI entrypoints, one per pnpm script.
- `src/importers/*.ts` - the actual parsing and transformation logic, unit-tested alongside (`*.test.ts`).
- `src/core/*.ts` - shared infrastructure: paths, CSV/XML helpers, the source registry, checksums, entity resolution, conflict tracking, import-run auditing, versification.

Data flows through three directories, all anchored via `src/core/paths.ts` (resolved from `import.meta.dirname`, so scripts work from any cwd):

```
data/texts, data/theographic, ...   raw downloads (gitignored)
data/processed/*.json               importer output + _metadata/ audit files
static/data/*.json                  what the app actually fetches (gitignored)
```

The full run is `pnpm --dir packages/data-pipeline run setup`, which chains: texts → theographic → enrichment → cross-references → genealogy → lexicon → naves → copy. **The ordering is load-bearing**: person enrichment writes `bibleDataId` onto `persons.json`, which the genealogy importer then reads for exact-ID resolution. From the repo root, `pnpm run data:all` (or the per-stage `data:*` scripts) delegate into the pipeline.

### Stage 1: fetch

One fetch script per upstream source. All support `--force`; without it they skip files that already exist, but still re-verify checksums on the skip path, so a stale or corrupt local file is caught either way. A download that fails, or that its source's check refuses, leaves the file on disk as it was (`src/core/download.ts`). The checksummed sources and the place coordinates have a check; the other files pinned to a commit have none, so a wrong or cut answer that looks complete still replaces one of those (issue #598).

| Source | What we take | License | Feeds |
|---|---|---|---|
| CrossWire KJV (GitLab) | `kjva.osis.xml` (Apocrypha edition, Strong's-tagged) | PD text, free tagging | KJV verses + lemmas/alignment |
| open-bibles (GitHub) | OEB OSIS | CC-BY-4.0 | OEB verses (NT + partial OT) |
| eBible.org | WEB, ASV, BSB, YLT, DBY USFX | Public domain | verses (+ lemmas/alignment where tagged) |
| morphhb / OSHB (GitHub) | WLC XML + `VerseMap.xml` | CC-BY-4.0 | WEB OT Strong's derivation; verse numbers of the UBS overlay and of the DBY's Strong's tagging |
| Byzantine Majority Text (GitHub) | Strong's-tagged `.BP5` files | Public domain | WEB NT Strong's derivation |
| Theographic Bible Metadata | People/Places/Events/Easton CSVs | CC-BY-SA-4.0 | persons, places, events, dictionary |
| BibleData | Person, PersonLabel, PersonRelationship, HebrewStrongs CSVs | Open | person enrichment, genealogy supplement, Hebrew lexicon |
| OpenBible.info | geocoding `ancient.jsonl`; cross-references zip (~341K input rows, TSK-derived) | CC-BY-4.0 | place coordinates; cross-references |
| OT-NT-Reference-Map, UBS Parallel Passages | typed reference overlays | BSD-2 / CC-BY-SA-4.0 | cross-reference type classification |
| OpenScriptures Strong's | Greek dictionary JS | CC-BY-SA-3.0 | Greek lexicon |
| CrossWire Nave's (SWORD module) | `Nave.zip` | Public domain | topics |

Note: WEB is currently fetched from a pinned copy hosted as a GitHub release asset rather than live eBible, because eBible replaced the WEB build in place with a reworded edition that fails our golden tests (issue #213 tracks adopting it).

**Reproducibility has three complementary mechanisms:**

1. **Commit pinning** - every GitHub/GitLab source is fetched via a commit-SHA raw URL. The SHA is a constant at the top of the fetch script (with a `Bump:` comment giving the `gh api` command to update it) and is mirrored into the source registry.
2. **SHA-256 acceptance for unpinnable hosts** (eBible.org, a.openbible.info, crosswire.org serve latest-build-only). `src/core/source-checksums.ts` is a generated lock file mapping each file to `{ sha256, accepted: date }`; `src/core/checksums.ts` verifies every unpinnable download against it and throws with remediation text on mismatch. When an upstream refresh is reviewed and approved, `pnpm run checksums:update` regenerates the lock (unchanged hashes keep their original `accepted` date). The ordinary CI job never downloads the sources and the deploy caches them, so the `Source fetch` workflow runs every fetch uncached (`pnpm run fetch:all`) on pull requests that touch the pipeline, on every pull request into `main`, and weekly: a host that has republished a file fails that job before it fails a release.
3. **Import-run audit trail** - `src/core/import-runs.ts` appends `{ id, sourceIds, timestamp, pipelineVersion (git HEAD), inputFiles, stats }` to `data/processed/_metadata/import-runs.json` on every importer run. Source IDs must exist in the registry or it throws, so license audits can always attribute output to registered sources. Build-time only, never shipped.

The **source registry** (`src/core/source-registry.ts`) is the canonical catalog: every dataset with its license, URL, domain coverage, precedence tier, and pinned version.

### Stage 2: import and transform

**Bible texts.** Two importers share one output shape, `RawVerse { translation, book, chapter, verse, verseEnd?, osisId, text, lemmas?, align?, wj?, notes? }`:

- `importers/import-osis.ts` handles KJV and OEB (verse text between `<verse sID>`/`<verse eID>` milestones, tolerant of both attribute orderings).
- `importers/import-usfx.ts` handles the eBible translations (`<c id>`/`<v id>`...`<ve/>`; USFM book codes mapped to OSIS; bridged verses like `<v id="15-16"/>` produce `verseEnd`). A source declared `strongsNumbering: 'bhs'` in `core/source-registry.ts` (the DBY) gave each verse the numbers of the Hebrew verse with the same number: `importers/strongs-numbering.ts` takes them off the 1,813 verses where that is another verse, or in five cases only partly the same, and off nine more where they are a Psalm title's, and leaves the text alone (issue #601). `golden-strongs.test.ts` fails when the source stops numbering that way. A device with an older copy keeps the wrong numbers until that translation's update is installed.

Both strip footnote/cross-reference note elements (`f`, `fe`, `x`) entirely and unwrap formatting tags (`add`, `wj`, `nd`, ...) with no replacement so punctuation stays attached to words. Strong's handling:

- `lemmas` - space-separated normalized Strong's tokens (`H7225 G2316`) extracted from `<w lemma>`/`<w s>` attributes. Powers Strong's search.
- `align` - character-offset spans `[start, end, "H7225"]` into the final verse text, produced by a mirror walk of the raw XML run in parallel with the plain-text extraction. If the walk's text ever drifts from the plain extraction, alignment is dropped for that verse (lemmas kept) and counted in a warning. The invariant: a walk bug can lose alignment, but can never corrupt verse text or attach a Strong's number to the wrong word. Powers word-level lemma grouping in Word Study.
- `wj` - words-of-Jesus offset ranges (WEB only).

Footnotes (issue #39) leave the verse text alone: the note elements are still removed before the text chain runs, exactly as before. `core/xml.ts` `markElements` makes a second copy of the slice in which each removed note leaves a private-use marker, the importer's mirror walk turns marker positions into offsets in the final text, and the offsets are kept only if that copy (markers deleted) is the slice the chain used and the walk rebuilds the chain's text; otherwise the verse's notes go at its end and the fallback is counted. `core/notes.ts` reads each note into runs (plain text, `catch` for the annotated words, `alt` for an alternative rendering, links to OSIS ids) and checks every link against the verses the translation actually has, so a link never leads nowhere; punctuation the source puts inside a link label ("14,") moves out after it. A note left at the very end of the verse that quotes its words in a `catch` run (CrossWire's KJV parks every study note there) is anchored to the end of those words where they can be found on word boundaries, searching in reading order from the previous note's anchor (`findCatchAnchor`), and a possessive counts as part of the word (the callout follows "Nachon’s", not "Nachon"). The importer never guesses between occurrences: the anchor is taken only when the words occur exactly as often as the verse still has notes quoting them (one note and one "take", or two notes and two "bank"s paired in order); otherwise the note stays at the verse end and is counted. A note the source placed inline keeps its offset. The result is `notes`, a JSON `VerseNote[]` (`packages/core/src/verse-notes.ts`), never HTML. A note in an otherwise empty verse (an omitted verse's "Many authorities insert...") attaches to the end of the previous verse in its chapter and records the omitted verse's number in `verse`; notes outside any verse (Psalm titles) are dropped and counted. Darby's `<f>` elements are divine-name signs, not notes, so DBY imports with notes switched off (`import-web-usfx.ts`).

**WEB Strong's derivation** (`derive-web-strongs.ts` + `importers/derive-strongs.ts`). WEB has no inline tagging upstream, so lemmas are derived from the original-language texts: OT from morphhb's WLC using both `VerseMap.xml` whole-verse remaps and morphhb's inline KJV boundary notes for sub-verse precision (Psalm superscriptions, straddling verses); NT from the Byzantine text, whose versification matches WEB directly. The derivation patches `web-verses.json` in place, never overwrites existing lemmas, and emits verse-level `lemmas` only - never alignment spans (so WEB is `strongs` but not `aligned`).

**Validation.** `validate:texts` runs corpus-wide invariants over every translation at the end of `import:all` and fails the pipeline on any hard error (issue #321). Structure: duplicates, book ids core `BOOKS` does not know (the canon table is derived from it, so an importer cannot strand a book the client cannot reach), every book a pinned source is known to contain (`EXPECTED_BOOKS`, so a whole book cannot vanish unseen), empty verses, verse gaps and trailing gaps not in the translation's source-verified omission list, bridge inversion, overlap and range, chapter counts against the KJV versification table. Text shape: markup or note residue, detached punctuation (#175 class), Psalm superscription text or lemmas in verse 1 (#176 class), lemma token format, word-alignment spans (in bounds, ordered, tokens in the lemma bag), and footnotes (offsets in range, in order and never inside a word, a possessive or a hyphenated name counting as one word, non-empty runs of a known shape, an omitted `verse` only after the record's own, links to canonical ids that are records of the same translation). Source-inherent exceptions live in named allowlists with the verification date (`KNOWN_VERSE_GAPS`, `KNOWN_DETACHED_PUNCTUATION`, `KNOWN_TITLE_LEMMA_LEAKS`), each naming the exact anomaly (the ref and the occurrence or token), so a new defect in an already-listed verse still fails. Alignment spans are sparse by design, so there is no full-reconstruction check; the importers' mirror walk guarantees offsets were derived against the final text. Missing chapters and chapters running past the reference count stay warnings because partial translations and versification variants are legitimate. The report in `_metadata/text-validation.json` lists each invariant that fired with a count, plus verse counts per book. The reference table (`src/core/kjv-versification.ts`) is generated by `generate:versification` from the raw KJV OSIS - deliberately not from importer output, so an importer bug cannot bake itself into the reference data. On top of that, `src/golden-texts.test.ts` asserts exact text, lemma, and alignment content for anchor verses per translation through `core/golden.ts` - this is what catches silent upstream rewording (#213), and the checker itself is unit tested against a reworded fixture. One regression fixture per historical importer failure lives beside the importer it guards (#175, #176, #177, #183 and the stranded-book guard in the importer tests).

**Entities.** `importers/import-theographic.ts` parses the Theographic CSVs into `persons/places/events/dictionary.json`, each record carrying `sources: SourceRef[]` provenance. Two enrichment passes then rewrite the JSON in place:

- `enrich-places.ts` matches OpenBible geocodes onto Theographic places with distance-drift guards (100 km drift threshold, 25 km corroboration radius, precision-based confidence scoring).
- `enrich-persons.ts` links BibleData person records via a staged resolver (`id-direct` → `name-unique` → `id-discriminant` → `label-fallback` → `base-name` → `genealogy-context`), writing `bibleDataId` onto matched persons.

Both use the shared `entity-resolver.ts` (`ResolutionMap` with confidence scores) and `conflict-store.ts` (competing claims preserved, never silently merged) and emit `_metadata/resolution-map.json` / `_metadata/conflicts.json` for audit.

**Genealogy** (`importers/import-genealogy.ts`), four stages:

1. Primary edges from Theographic People.csv family columns (father/mother/partners/children/siblings) - already in the app's ID space, so same-named people cannot be conflated.
2. Exact-ID map from the enriched `persons.json` (`bibleDataId`), dropping low-confidence uncorroborated links.
3. BibleData supplement, admitted only for relationship types Theographic doesn't model (`ancestor-of`, `half-sibling-same-father`) and only when both endpoints resolve exactly - no name-based fallback.
4. Divine-edge exclusion (`god_1324`), so God is not the apex of every ancestry walk via Luke 3:38.

**Cross-references** (`importers/import-cross-references.ts`). Parses the OpenBible `from\tto\tvotes` dump (ranges collapsed to start verse, non-positive votes dropped) and classifies each edge in three tiers: (1) typed overlay lookup - verse-pair key first, then chapter-pair - built from OT-NT-Reference-Map and UBS Parallel Passages, whose Hebrew-Bible verse numbers are turned into English ones first (`core/bhs-versification.ts`); (2) vote-based structural heuristics; (3) a relaxed fallback for low-vote edges instead of leaving them `unclassified`.

**Lexicon and topics.** Hebrew Strong's from BibleData CSV, Greek from the OpenScriptures dictionary → `lexicon-hebrew.json` / `lexicon-greek.json`. Nave's Topical Bible is read directly from the SWORD zLD binary format (`import-naves.ts`: `dict.zdx` offset index → zlib-inflated `dict.zdt` blocks → TEI entries) into `TopicRecord { id, name, sections, refCount, seeAlso }`.

**Aggregates** (`importers/aggregate-cross-references.ts`, issue #38). Rule: if a result depends solely on immutable seeded data and is stable across users, the pipeline computes it once and ships it as a small dataset; the browser never re-derives it. Runtime keeps the dynamic passage and entity traversal. Today that is the 66x66 book-to-book cross-reference matrix (`book-matrix.json`, the ring graph's link weights, previously a 341K-row scan on every session) and per-verse pair counts (`verse-degrees.json`). Both run as part of `import:crossrefs` and install at boot. The matrix has its consumer; `verse-degrees` has none yet: it was built for a neighborhood-weighting idea (#167) that was measured and closed without a code change, and it stays because it is small and the rule above is settled. In the manifest each is a derived dataset: its entry carries `derivedFrom: { id: 'cross-references', contentHash }` and its version hashes its own content together with the source's, so a cross-reference refresh reinstalls the aggregates even when their bytes did not change.

### Stage 3: copy to static, with splitting

`copy-to-static.ts` publishes every dataset in `core/dataset-registry.ts` from `data/processed/` to `static/data/` and writes `static/data/manifest.json` describing them (issue #311, decision D1). The registry is the single owner of what ships: translation entries also carry the catalog metadata (name, license, `strongs`/`aligned`/`coverage`) that the client reads at boot, so adding a translation touches the registry and its importer, nothing in `src/`.

Each manifest entry carries `id` (`translation:kjv`, `cross-references`, `lexicon-hebrew`, ...), `version`, `contentHash`, `recordCount`, `files[]` and, for translations, per-book verse counts. The hash is taken over the processed file before any split, so it is stable whatever the part layout, and the version is derived from the hash, so regenerating from identical inputs produces an identical manifest. Identity is `id + version + contentHash`; counts are a sanity check only. Cloudflare Pages rejects files over 25 MB, so any JSON over a 20 MB threshold is split into byte-budgeted parts (~15 MB each) listed in `files[]`; currently ASV and DBY verses (2 parts each) and cross-references (3 parts). After publishing, any JSON file the manifest does not vouch for is removed and the manifest is validated (every entry resolves to real files, no orphans, no duplicates). The published identities are appended to the import-run ledger.

`static/data/` is **gitignored**. Every deploy must run the pipeline: the `deploy.yml` workflow caches the raw `data/texts` + `data/theographic` downloads (keyed on the fetch scripts' hashes), runs the full `setup`, builds, and deploys to Cloudflare Pages.

## Runtime data layer (Dexie)

`packages/db` is split by domain (issue #320, decision D9). `database.ts` defines `CodexDB` (database name `codex-scriptura`) and the one instance; `schema.ts` holds every table definition and migration, currently at **schema version 34**; `index.ts` is a barrel and the app imports everything from `@codex-scriptura/db`. Query modules follow the tables: `verses.ts`, `translations.ts`, `preferences.ts` (settings and kv), `annotations.ts` (annotations, themes, tags), `saved-searches.ts`, `word-search.ts`, `entities.ts`, `search-indexes.ts`, `cross-references.ts`, `topics.ts`, `lexicon.ts`, `strongs.ts`, `relationships.ts`, `datasets.ts`, `aggregates.ts`, `resources.ts` and `commentary.ts`, each with its test beside it. There is deliberately no repository interface or injection layer: the package is already the data-access boundary. Tables:

| Table | Key indexes | Notes |
|---|---|---|
| `verses` | `id, translationId, [translationId+book+chapter], [translationId+osisId]` | id = `${translationId}.${osisId}`; carries `text`, optional `lemmas`, `align`, `wj`, `notes` (unindexed), `verseEnd` |
| `translations` | `id` | metadata incl. `strongs` / `aligned` / `coverage` flags and `strongsTagging`, how the copy on the device was tagged |
| `annotations` | `id, type, book, verseStart, verseEnd, *tags, created, modified` | highlight, note, bookmark, memorization, theme |
| `tags` | `id, name` | user taxonomy for annotations |
| `settings` | `id` | single `'default'` record: `UserPreferences` |
| `savedSearches` | `id, created` | persisted searches |
| `persons` / `places` / `events` | `id, name, *verseRefs` (+ `lat, lng` on places) | Theographic entities; multi-entry `*verseRefs` gives reverse lookup ("who appears in this chapter?") |
| `dictionary` | `id, term` | Easton's |
| `searchIndexes` | `id, translationId` | serialized MiniSearch indexes (ids only, no verse text), one per translation, keyed by dataset identity + index config |
| `crossReferences` | `id, sourceVerse, targetVerse` | ~299K rows, one per undirected pair since v29 |
| `relationships` | `id, personFrom, personTo, type, [personFrom+type], [personTo+type]` | genealogy edges |
| `lexicon` | `id, strongsNumber, language, lemma` | Strong's Hebrew + Greek |
| `topics` | `id, name` | Nave's |
| `kv` | `id` | generic singletons: `navHistory`, `splitPanes`, `scratchPad`, `whatsNewSeen` |
| `datasets` | `id` | one `InstalledDataset` row per installed dataset: manifest id, `version`, `contentHash`, `installedAt`, `recordCount` (v30, issue #310) |
| `aggregates` | `id` | one row per precomputed aggregate dataset, its records stored whole: `book-matrix`, `verse-degrees` (v31, issue #38) |
| `strongsPostings` | `[translationId+strongsId]`, `translationId` | per tagged translation, the verses (`osisIds`) whose lemmas carry each Strong's id, and `inOriginal`, the original texts' verse count, where the tagging falls far short of it (issue #599); installed from the `strongs-index:<id>` dataset and removed with its translation (v32, issue #166) |
| `resources` | `id, type` | one `ResourceDescriptor` per catalogued resource: title, license, provenance, version; synced from the manifest on boot, installed-ness read from the `datasets` receipts that name it (v33, issue #51) |
| `commentaryEntries` | `[resourceId+id], resourceId, *chapters` | one row per commentary entry, keyed by resource plus its resource-local id so two commentaries may share ids; `chapters` holds every chapter id the entry's range touches, so passage lookup is one multi-entry index read (v34, issue #83) |

**Two versioning mechanisms, kept apart** ([architecture-decisions.md](architecture-decisions.md) D1):

- **Schema version** (Dexie `version(n)`): moves only when the storage shape changes - a new table, an index, a settings-shape migration. All versions are declared inline in the constructor; additive `.stores()` calls introduce tables and indexes, `.upgrade()` transactions migrate shapes. Blocked upgrades (another tab holding the old version open) are surfaced on the boot screen via `db.on('blocked')`.
- **Dataset version** (`datasets` table + `/data/manifest.json`): decides when a dataset re-seeds. Identity is `id + version + contentHash`; on every boot each seeder compares its row with the manifest entry (`packages/db/src/datasets.ts`) and replaces only a `missing`, `stale` or `legacy` copy: the old rows and the identity row go in a first transaction, each part lands in its own, and the identity row is written last. The identity row is the receipt for a complete install; an interruption leaves none, so the dataset reads `missing` and is reinstalled next boot. The previous copy of a shared dataset does not survive a failed replacement (a deliberate trade for never holding a dataset twice in memory; #440). An installed translation does: its replacement is collected and checked first, and the two change places in one transaction (issue #562). Correcting a dataset therefore ships as a new manifest version with no schema bump, and one translation can be installed, removed or refreshed without touching the others.

Versions 1 to 29 predate the split: roughly two thirds of them exist only to clear a table so a count-based seed gate re-fired after a pipeline fix. v30 is the last of that kind: it adds `datasets` and backfills one row per dataset the profile already held with `version: "legacy"` and a null hash, so every legacy row mismatches the manifest once and is replaced; after the following boot no legacy row remains. User-writable tables (`annotations`, `tags`, `settings`, `kv`, `savedSearches`) are never read or cleared by reconciliation.

## Client seeding (first boot)

`src/lib/seed.ts`, driven from `onMount` in `src/routes/+layout.svelte`. Boot has two phases (issues #168, #244): the reader opens as soon as its own data is in, and everything else streams in behind the live app.

1. Best-effort `navigator.storage.persist()`, load preferences (the active translation decides what is boot-critical), then `seedCritical()`: fetch `/data/manifest.json`, upsert the translation catalog, and, only when the device holds no translation at all, install the active or default one. What the reader opens on is picked from the installed translations (the active one, else KJV, else the first), so a wanted translation that is missing is installed behind the reader and never waited for (issue #597). A copy the device holds, even an old one, is opened as it is, so a slow or stalled download of its update never keeps a reader from it (issue #562); only the manifest request itself is waited for. The What's New check runs, `ready` flips, and once the reader on the page has settled on its first chapter (`src/lib/reader/opening.ts`: a read waits for a write that got in first) `seedEnhancements()` continues without being awaited: the update of the translation the reader opened on, the other wanted translations, cross-references, the Theographic entities, genealogy, the lexicon, the topical index and then every commentary dataset the manifest lists (found by resource type, not by name; issue #83), sequentially. Any throw before `ready` renders a retry screen instead of an infinite spinner; a failure after it is a banner.
2. **Seeding is gated per dataset by manifest comparison** (`getDatasetState(entry)` against the `datasets` row), not a global flag or a row count. `current` skips; `missing`, `stale` and `legacy` install. The receipt is also what "installed" means elsewhere: `getInstalledTranslationIds()` reads receipts, never verse rows, so an interrupted replacement is not listed. `seedCritical` throws (the layout shows the retry screen) unless at least one translation holds a complete receipt; with the manifest unreachable it opens on whatever is already installed. Boot refresh, on-demand install and removal of one translation serialize through a per-translation lock, so a removal that arrives during a background install waits for it and wins. The boot plan is a snapshot, so the background refresh re-reads the wanted set inside that lock and skips a translation removed before the loop reached it; removal wins in both orderings.
3. **Every dataset streams part by part.** `manifestSource` (`src/lib/dataset-stream.ts`) yields one split file at a time, prefetching the next while the current one inserts, and spot-checks each part's first record against the keys the dataset must carry. `installDatasetStream` (`packages/db/src/datasets.ts`) clears the previous copy and its identity row in a first transaction, writes each part in its own transaction, and records the identity last, so a 37 MB dataset is never held twice and an interruption leaves it `missing` for the next boot rather than half-trusted. An install plan may set `keepUntilReplaced`, as `translationInstallPlan` does: when a receipt for the dataset exists, every part is collected first, the whole replacement is checked (the manifest's record count, a complete reference and text on every verse, no verse twice), and one transaction then clears the old rows, writes the new ones and the receipt. A download, a check or a write that fails, or a tab closed at any moment, leaves the installed text, its postings, its search index and its receipt as they were; the banner says the copy on the device is still in use, and the next start tries again. The transaction first checks that the receipt is still the one it started from; if another tab updated or removed the translation during the download, it writes nothing, and that is not a failure. The cost is all parts of one translation in memory at once, which is why the shared datasets do not do it. It also holds the `verses` table for the whole swap, so a chapter asked for meanwhile shows only when the swap ends (measured in desktop Chrome: about 4.5 s for the ASV and 5.5 s for the KJV; the total is what clearing and writing took before, in one piece instead of two). The page itself stays responsive. A first install streams as before. The part iterable is the transport seam: a `.csdata` reader (v0.6.0) yields the same shape.
4. The translation catalog (id, license, `strongs`/`aligned`/`coverage` flags) is read from the manifest's `translation:*` entries; the pipeline's dataset registry owns it. **Only the wanted set seeds** (kv key `wantedTranslations`; fresh profiles default to KJV); the rest download on demand via `installTranslation()` from the Settings Library, and `removeTranslation()` reclaims storage. The list is read, changed and written in one transaction, so two tabs cannot undo each other's change; an install adds its id only while the receipt is there. A removal takes its own id off, with or without a manifest, before it deletes the data: a finished removal leaves no receipt, so an installed translation that is not on the list was not removed, and the next online start puts it back (issue #597). The two are not one transaction because deleting a translation takes 5 to 15 seconds and `kv` also keeps the scratch pad. The same start drops a KJV that is on the list, not installed, not the translation the reader is set to, and beside an installed one: the default is the only id that gets on the list without having been installed, so nobody is known to have asked for it. A KJV that an earlier version lost to a failed update looks the same and is dropped too; it is one Download away in the Library. Catalog metadata for every entry, installed or not, is re-`put` on each boot; a write that fails is logged and the old record stays. `strongs` and `aligned` describe one copy's verses, so while the device holds another copy than the manifest's this write may take them away but never adds them: the install writes them with the verses that carry them. Because a record can therefore be older than the app, a capability that was withdrawn (`strongsWithdrawn`, issue #562) does not depend on it: `vite-plugins/capability-policy.ts` generates `virtual:capability-policy` from the dataset registry at build time, so the list is part of the precached shell, and `src/lib/translation-capabilities.ts`, the one place the app reads the catalog from, takes `strongs` and `aligned` off every translation it names. It works offline and without a database write, and it can only take capabilities away. The same module says how each tagged translation was tagged (`strongsTagging`, issue #576): `word` (the KJV: every span carries its own original's numbers, so occurrences can be counted), `word-type` (the DBY: each English word has one number per verse) or `verse` (the WEB). The install writes it into the record with the verses it is true of, a catalog refresh over another copy keeps it, and the app applies the more limited of record and policy; no client code names a translation. That protects a device that has run a version with the field while online: if a later deploy calls the DBY `word` because it was retagged, the old copy stays limited until the new one is installed, offline or not. It does not protect a device that skips every such version: a v0.4.3 record says nothing, so on the first start of an app whose policy says `word` the old copy counts as `word` until its update lands. The pull request that retags the DBY has to close that by copy (last comment on issue #562).
5. **Installed state is reactive.** `datasetStatus` (`src/lib/stores/datasetStatus.svelte.ts`) combines a Dexie live query on the `datasets` table with the boot plan and in-flight progress, so `state(id)` answers `installed`, `loading`, `failed` or `absent` for any dataset and flips the moment an identity row lands. The first-run screen lists every dataset this boot installs with its size and progress; after the reader is live a neutral strip above the content shows what is still coming. Features that need an enhancement dataset go through `DatasetGate` (Skeleton while loading, InlineError with `retryDataset(id)` when failed, EmptyState when absent) or re-run their query on `datasetStatus.isInstalled(id)`: cross-reference pills, entity marks, the Who's here panel, the topical search and the graph's link matrix all light up without a reload. A translation can also be replaced while it is on screen: a pane whose translation has a new receipt (`datasetStatus.copyOf`) reads its chapter again in place, holding the scroll on the verse at the top and keeping the selection, the library store re-reads the catalog flags, and an open search page exchanges its index once the new one is built. Failures surface through `seedStatus` as before, and a retry re-runs that one dataset rather than reloading the page.

## Application architecture

### Routes

`/` redirects to `/read`. The other routes: `/read` (reader workspace), `/search`, `/graph`, `/themes`, `/settings`. `+layout.svelte` is the app shell: boot/seed screen, sidebar nav, theme and CSS-custom-property projection, and globally mounted overlays (`CommandPalette`, `GenealogyTreeModal`, `WhatsNewModal`).

### Reader workspace and split view

- `ReaderWorkspace.svelte` owns pane orchestration: the split layout (1-3 panes, draggable dividers via flex weights, 280 px minimum pane width), sync scroll (proportional 0-1 fraction, never raw pixels - panes showing different books have different heights), the annotation sidebar, scratch pad, navigation history, URL sync (`?book=&chapter=`), the solo passage bar, and keyboard shortcuts (Alt+Left back, Cmd/Ctrl+\ split, Cmd/Ctrl+Shift+P scratch pad). Saving a note builds its records with `annotations/create.ts` (one note per contiguous run, or per anchor run for scratch-pad promotion); every delete goes through `deleteWithUndo` in `annotations/remove.svelte.ts`.
- `ReaderPane.svelte` is one reader instance: verse HTML rendering (entity marks, words of Jesus, divergence shading, highlights), verse selection, inline cross-reference and quotation badges, the Study Rail's tab content, and drag-verse-to-scratch-pad. It hands the rest to smaller pieces: `ReaderEmptyState.svelte` explains a chapter with no verses and offers translations that have the book; `SelectionToolbar.svelte` is the floating toolbar for a selection (highlight, erase, note, theme tag, copy, send to scratch pad, graph), building theme tags with `annotations/create.ts` and highlights with `planHighlight`; `reader/wordLookup.ts` resolves a double-clicked word (person, place, event in the chapter, then Easton's by the word and by its stem, then nothing) and the pane opens the matching rail tab. It exposes a small imperative API (`flashVerse`, scroll fraction/anchor accessors) to the workspace; the anchor maths is in `reader/scrollAnchor.ts`, over rectangles rather than the DOM.
- The solo passage bar and each split pane's `PaneHeader.svelte` are separate headers (different controls, ids and handlers) built from shared parts: `ChapterPills.svelte` (the pill strip, its wheel scrolling, and bringing the active pill into view when a chapter load finishes) and `TranslationSelect.svelte` (the picker with "(partial)" labels, or a badge when only one translation is installed). The prev/next buttons and the passage trigger stay written out in each header.
- `StudyRail.svelte` + `stores/studyRail.svelte.ts` (`StudyRailState`, one per `PaneState`) is the pane's single side column: every panel (Who's here, entity detail, word lookup, lineage, plugin) is a resident tab with its state in the tab payload; four tabs max, LRU eviction, tabs survive chapter loads. `ReaderPane` renders each kind's component inside the rail's content snippet.
- **`PaneState`** (`src/lib/stores/splitPanes.svelte.ts`) is the unit of reader state: one runes class per pane holding location, loaded verses, enrichment, annotations, selection and the Study Rail, plus all navigation actions. Every pane, including the primary, is a `PaneState`; workspace-specific concerns (nav history, URL sync, preference persistence for pane 0; split-layout persistence for extra panes) attach via `onBeforeNavigate`/`onAfterNavigate` hooks. The pane-relative moves (`navigateToBook`, `navigateToChapter`, `prevChapter`/`nextChapter`, `navigateTo`, `switchTranslation`) fire them only when the location will change; `goTo(target)` always reloads and fires them, and `goTo(target, { silent: true })` fires neither. Two parts live in their own small units because they depend on nothing else in the pane: the live annotation query (`BookAnnotations` in `stores/bookAnnotations.svelte.ts`, keyed on the book alone) and the guard that lets only the newest of overlapping loads commit (`LatestOnly` in `utils/latestOnly.ts`). Enrichment stays in the pane: its result is only valid for the chapter load that asked for it. Pane layout persists to the Dexie `kv` table under `splitPanes`.
- **Navigation** to a passage goes through one workspace function, `navigate(intent)`, typed in `src/lib/reader/navigation.ts`: a `PassageTarget` (book, chapter, optional verse to flash; which translation renders it is the pane's business), the pane (an index, or `'new'` to open a split pane) and a mode. `'open'` (the default) is a move the reader made, so the pane's hooks record and persist it; `'replace'` follows the URL and `'return'` steps back through history, and both record nothing. Cross-references, annotation and verse-preview links, "open in split", Alt+Left and URL changes all use it. Breadcrumb jumps (record both ends, persist nothing) and the boot-time restore (`PaneState.start`) are the two deliberate exceptions.
- Cross-translation **divergence** (`src/lib/engines/divergence.ts`) does token-level comparison chunked across animation frames, memoized by chapter + content signature.
- The **scratch pad** is workspace-level and deliberately not verse-anchored: one persistent `kv` record holding free text with dropped-verse blocks interleaved; a selection can be promoted non-destructively into a real `Annotation`.

### Search

Three modes on `/search`, plus the Cmd+K command palette. The route (`src/routes/search/+page.svelte`) is a shell: it owns the query, the mode, the translation and testament filters, saved searches and deep links, and composes one component per mode from `src/lib/components/search/` (`FullTextResults`, `WordStudyResults`, `TopicsResults`), each owning its own results and search call. A mode runs its search when the shell bumps a `seq` prop (typing settled, a filter changed, a saved search applied) or once when it mounts after a mode switch; Full Text also re-runs when an index becomes ready, Word Study and Topics when a dataset they answer from lands. The shell's view of which selected translations have an index ready, building or failed is `SearchIndexSet` (`src/lib/search/index-set.svelte.ts`), which asks the index manager and releases what the page stops selecting; no index or db code lives in the route.


- **Full text** - MiniSearch per translation (queries the `text` + `lemmas` fields, prefix and length-dependent fuzzy matching, stop words, exact-phrase re-ranking, testament filter, merged across selected translations). `src/lib/search/index-manager.ts` is the only code that builds, caches, loads and releases an index (`getOrBuildIndex`); the page and the command palette share it. An index stores ids only and hits are hydrated from `verses` with `bulkGet`. A cached copy is current while its key matches the translation's installed dataset version and hash plus the index configuration (`INDEX_CONFIG_KEY` in `src/lib/search/config.ts`), so a corpus refresh or a config change rebuilds it without a schema migration. Deselecting a translation or leaving the page frees its in-memory index.
- **Word Study** (concordance) - exhaustive, but it reads only candidate verses (issue #166); no search path loads a whole translation. The shared index carries a third field, `stems`: the verse text again, every term reduced by the Word Study stemmer, stop words kept (a concordance of "unto" is legitimate). Raw terms and stems never share a field, because the stemmer maps "made" to "mad". `src/lib/search/concordance.ts` enumerates the spellings the query allows (`wordForms` in `config.ts`, the same list the whole-word regex is built from), stems each, looks those stems up exactly (no prefix, no fuzzy), filters the ids by testament, and passes them to `wordSearch` / `lemmaGroupSearch` in `packages/db`, which `bulkGet` the candidates and let the regex decide what is an occurrence, its surface and its count. `lemmaGroupSearch` uses the `align` spans to group English surface forms by underlying Strong's lemma (gated on `Translation.aligned`). In a `word-type` tagging `renderingSpans` passes over function words, whose numbers mostly belong to a neighbour, except where the word renders the number ("will", G2307). Both are closed, measured lists in `packages/core/src/strongs-tagging.ts` (`FUNCTION_WORDS`, `FUNCTION_WORD_RENDERINGS`). In such a tagging no view credits a word to a number that is a function word itself (`UNMARKED_NUMBERS`); a tagging per word is shown as it is, and the data keeps every number. A query made of them alone gets the flat list, and the comparison view's original words go through the same filter. Lexicon entries (`searchLexicon`, diacritic-folded) render alongside.
- **Strong's** (`H7225`-style queries) - `strongsSearch` reads one `strongsPostings` row and `bulkGet`s the verses it lists, testament filter applied to the ids first. Its results carry a count of occurrences only for a `word` tagging; otherwise the count is `null` and the page counts verses. Where the posting carries `inOriginal` (`strongsReach`), the page counts verses for a `word` tagging too, says how many the original has, and links an installed translation that has more. An index installed before v0.5.0 has no such field: it is replaced on the first start online, and until then a device that is offline still shows the KJV's "26 occurrences" for H3605. `packages/db/src/strongs.golden.test.ts` holds what is shown for foundational numbers against the originals' own counts. Each tagged translation has its own postings dataset, `strongs-index:<id>`, derived from its verses file. It is acceleration data with no authority: `translationInstallPlan` and `removeTranslationData` delete a translation's postings and their receipt in the same transaction that clears its verses, so new verses are never searched through old postings, and an update that fails keeps the old postings beside the old verses; the matching postings install afterwards inside the translation's lock (`seedStrongsIndexLocked`), only when the installed translation's content hash is the one the manifest says they were built from, and never for catalog-only translations. `strongsSearch` answers only while the postings' receipt stands, so an interrupted install reads as "not installed yet", not as partial results.
- **Topics** - Nave's lookup over the `topics` table with a memoized index.
- The **command palette** queries the active translation's shared index with its own search options (verse text only) and resolves reference parses (`parseReference` from `core`) into direct jumps.

### Graph

The graph data model (namespaced node IDs like `verse:Gen.1.1`, `person:moses_1`; typed edges) lives in `packages/core/src/graph.ts` and is renderer-independent. Traversal engines live in `src/lib/engines/` and read Dexie directly; core never touches the DB.

- **Canon ring** (`/graph`, `engines/canonRing.ts`) - all 66 books on a circle in canonical sections, edge thickness from the shipped `book-matrix` aggregate (`getBookConnectionMatrix()` in `packages/db`, read once per session through `engines/graph.ts` and gated on the dataset being installed; the former 300K-row runtime scan moved to the pipeline in #38), capped at the 300 strongest edges.
- **Neighborhood graph** (`engines/graph.ts`) - bounded BFS from a seed node over stored cross-reference edges plus entity-mention edges **synthesized on demand** from `verseRefs` arrays (never materialized as rows - they are already implicit and indexed; storing them would mean ~2M redundant rows). Entity nodes are terminal leaves so a heavily-mentioned person doesn't explode the frontier. A hard node cap (default 120) is enforced in the engine, not the UI.
- **Genealogy** - `engines/familyTree.ts` builds the full family graph (~1,700 people) from the `relationships` table for the tree modal with a tidy generational layout; `LineageRail` in the reader uses a small static Genesis-10 Table of Nations dataset for the inline lineage peek.

### State management

Runes-based module singletons in `src/lib/stores/*.svelte.ts`, in two idioms: closure factories returning getter objects (`preferences`, `navHistory`, `scratchPad`, `seedStatus`) and classes with `$state` fields (`ui`, `PaneState`). Recurring patterns worth knowing before touching state code:

- **`$state.snapshot()` before every IndexedDB write** - deep-reactive proxies throw `DataCloneError` in structured clone.
- **Debounced persistence** (500 ms) for preferences and scratch pad; fire-and-forget `setKv` for layout.
- **One-shot request counters** (`ui.commandPaletteRequest`, `ui.notePrefill.request`) instead of booleans, to avoid `$effect` write-loops.
- **Generation counters** as async race guards on graph builds; reader panes use the same idea through `LatestOnly` for chapter and book-list loads.
- **Dexie `liveQuery` bridged into runes**: `observeAnnotationsForBook()` streams annotation changes into each pane's `BookAnnotations`, replacing manual reload logic.
- **Preferences project into CSS custom properties** (accent family, fonts, density) via a single `$effect` in the layout - components style off variables, never off preference state directly.
- **Persistence tiers**: typed `settings` table for `UserPreferences` only; `kv` table for every other singleton; `localStorage` for nothing new (the Study Rail width is `studyRailWidth` in preferences); session-only module state for the rest.

## Offline / PWA

`src/service-worker.ts` is SvelteKit-native (no Workbox), with the cache decision logic split into a pure, unit-tested module (`src/lib/sw/cache-strategy.ts`).

- **install**: precache all build assets, static files, and prerendered pages, plus a best-effort cache of the `/index.html` SPA fallback (it is in neither list, and offline deep links would 404 without it). `skipWaiting()`. The `/data/*.json` seeds are deliberately excluded (issue #163): they are consumed once by seeding into IndexedDB, precaching stored all scripture twice and re-downloaded ~148MB on every deploy, and a re-seed after a Dexie bump needs fresh data, not a cached copy. Data fetches route as passthrough.
- **activate**: delete non-current versioned caches, `clients.claim()`.
- **fetch** routing via `planRequest(pathname, mode, assetPaths)`:
  - precached asset → cache-first, network fallback, re-cached only if the response is genuinely cacheable (200 and not `text/html`);
  - navigation → network-first with offline fallback to the cached shell, never runtime-cached;
  - everything else → passthrough, cache untouched.

  The `text/html` guard and the passthrough branch encode a real production fix (issue #145): Cloudflare Pages answers missing asset paths with the SPA fallback at HTTP 200, and caching that HTML under a stale script URL wedged the app in a reload loop.

Dev caveat: the dev service worker serves stale modules - the verify skill (`.claude/skills/verify`) blocks it when testing in a browser.

## Plugin architecture

**Designed, not yet implemented.** There is no runtime plugin loader; `packages/plugin-api` is an empty stub and `plugins/example-votd` is a placeholder. Extensibility arrives in two steps ([architecture-decisions.md](architecture-decisions.md) D5 to D8, D12): v0.6.0 Resource Ecosystem ships `.csdata` resource packages, which carry content and no code, and v1.1.0 Executable Plugin Runtime ships executable plugins in two trust tiers, first-party in-process and third-party sandboxed, both against one serializable async API. The contract is drafted in [plugin-api.md](plugin-api.md) and the core / resource / plugin boundary in [core-vs-plugins.md](core-vs-plugins.md).

The seams that already exist and will become extension points: the `PaneState` navigation hooks, the engines-vs-components split (engines return typed data any renderer can consume - the genealogy and graph renderers are explicitly designed to be replaceable), and the planned `registerPreferenceSchema` for settings panels.

## CI / deployment

- `ci.yml` (push/PR to `main` and `develop`): svelte-check, Vitest, `docs:check` (schema version and release status against the docs), build. On a release PR (`develop` -> `main`) a second job runs the data pipeline and checks the documented dataset counts against the fresh manifest (`docs:check --require-manifest`, issue #361; the checklist is in [release-process.md](release-process.md)).
- `deploy.yml` (push to `main`): restores the raw-source cache, runs the full data pipeline `setup`, builds, and deploys `build/` to Cloudflare Pages via wrangler.
- `release.yml` (tag `v*.*.*`): check + build + GitHub release with generated notes.

Branching follows the two-branch flow in [branching-strategy.md](branching-strategy.md): feature PRs squash-merge to `develop`; releases are `develop` → `main` merge commits.
