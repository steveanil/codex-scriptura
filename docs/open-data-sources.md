# Open Data Sources - Assessment & Integration Plan

This document details the assessment of publicly available biblical datasets and maps how each dataset integrates into the Codex Scriptura roadmap, outlining the new features they unlock. 

> **Data platform reference:** All datasets listed here are formally registered in the
> [Source Registry](../packages/data-pipeline/src/core/source-registry.ts). For merge
> precedence rules, provenance tracking, and conflict resolution policies, see
> [Data Platform Architecture](data-architecture.md).

---

## Targeted Interconnectivity Strategy

We arrange Biblical resources by domain integration, mapping their role inside the native application architecture.

### 1. Texts
- **KJV, WEB, OEB, ASV, BSB, YLT, DBY:** shipped. KJV and DBY ship with Strong's tagging and word alignment from upstream, the DBY's with one number per English word per verse, so only main words are aligned, about four in five of them (issue #576), and none in the 1,972 Old Testament verses for which the source, following the Hebrew verse numbering, had no numbers or another verse's (issue #601); ASV and BSB carry tagging upstream too, but it uses no number below 1000 and is not shipped (issue #562); WEB is tagged by derivation from OSHB/morphhb and the Byzantine Majority Text (issue #134); YLT and OEB are untagged.
- **ULT/UST, SBLGNT, UHB:** candidates, no milestone.
- **SWORD Modules:** Later iteration support for standard text distribution.

#### Translation Library Expansion (ASV, BSB, YLT and Darby shipped in v0.4.0; the rest are candidates)

[eBible.org](https://ebible.org) distributes hundreds of translations in USFX/USFM - the same
format our existing WEB importer already parses, so each addition is a manifest entry plus a
pipeline run, not a new importer. Priority candidates, all free to redistribute:

| Translation | License | Why |
|---|---|---|
| **ASV** (American Standard Version, 1901) | Public domain | The scholar's classic literal translation |
| **BSB** (Berean Standard Bible) | Public domain (2023 dedication) | Modern, readable, fully public domain - rare combination |
| **YLT** (Young's Literal Translation) | Public domain | Hyper-literal; valued for word studies |
| **Darby** (1890) | Public domain | Literal alternative |
| **DRA** (Douay-Rheims, American 1899) | Public domain | Catholic canon incl. deuterocanon - pairs with the planned canon-comparison features |
| **Geneva Bible** (1599) | Public domain | Historical interest; Reformation-era study notes tradition |
| **WEBBE / WMB** (WEB British / Messianic eds.) | Public domain | Low-cost variants of an existing import |
| **unfoldingWord ULT/UST** | CC BY-SA 4.0 | Already scheduled; translation-pair for meaning vs. form |
| Non-English starters: **RVA 1909** (Spanish), **Luther 1912** (German), **Louis Segond 1910** (French) | Public domain | Internationalization beachhead |

*Licenses to review before use:* LSV (Literal Standard Version - verify current CC terms),
NET Bible (free-of-charge but **not** open license - likely excluded).

**On-demand seeding shipped** (issue #239): a fresh profile installs the KJV only, and Settings >
Library downloads or removes the others with a per-translation storage size, so adding a
translation is a registry entry plus a pipeline run (see [architecture.md](architecture.md),
Client seeding). A catalog beyond the seven above is a v0.6.0 Resource Ecosystem concern.

#### Strong's-Tagged Sources (shipped in v0.4.0)

The CrossWire KJV OSIS module and the eBible ASV, BSB and DBY editions carry `<w lemma>`
markup (the ASV and BSB markup is not shipped, issue #562); WEB is derived from OSHB/morphhb and the Byzantine Majority Text (issue #134).
STEPBible TAHOT/TAGNT and MorphGNT remain the candidates for morphology search (v0.7.0):

| Source | License | What it gives |
|---|---|---|
| **STEPBible-Data TAHOT + TAGNT** (`STEPBible/STEPBible-Data`) | CC BY 4.0 | Word-level Hebrew (OT) and Greek (NT) with Strong's numbers, aligned to KJV versification - the cleanest path to `VerseRecord.lemmas` |
| **CrossWire KJV OSIS module** | Text public domain; tagging freely redistributed | Full KJV with `<w lemma="strong:H…">` markup - flows through the existing `extractLemmas()` pipeline unchanged |
| **OSHB/morphhb** (OpenScriptures Hebrew Bible) | CC BY 4.0 | Morphologically tagged Hebrew (also feeds v0.5.0 morphology search) |
| **MorphGNT / SBLGNT** | CC BY-SA 3.0 / SBLGNT license | Tagged Greek NT (v0.5.0 morphology) |

### 2. Morphology
- **Current state:** Untagged.
- **Future sources:** `OSHB` / `UHB`, `MorphGNT` -> `Macula` -> `ETCBC/BHSA`.
- **Purpose:** Will map original-language tags onto translation verses via `VerseRecord.lemmas`.

### 3. Lexicons
- **Strong's:** Primary key for the lexicon structure. Hebrew imported from BibleData (`HebrewStrongs.csv`); Greek imported from the OpenScriptures Strong's dictionary (`openscriptures/strongs`, CC BY-SA 3.0).
- **Easton's Bible Dictionary:** Used as the reader-level dictionary lookup. Sourced via Theographic.
- **STEPBible / OSHB:** OSHB already feeds the WEB Strong's derivation; extended glosses and morphology search are v0.7.0.

### 4. Entities & Graph

#### Theographic Bible Metadata (Backbone)
- **Repo:** `robertrouse/theographic-bible-metadata` (CC BY-SA 4.0)
- **Role:** Primary foundation for person explorer, maps, and events.
- **Provides:**
  - **people:** `slug`, `alphaGroup`, `halfSiblingsSameFather`, and the family columns (`father`, `mother`, `partners`, `children`, `siblings`) - since 2026-07 the **primary genealogy source**, because every value is a personLookup ID in the app's own ID space (no name matching).
  - **places:** `slug`, `alphaGroup`.
  - **events:** `slug`, `verseCount`.
  - **periods:** Timeline mapping data.
  - **verses:** Used via `mdText`, `maxYearLookup`, `minYearLookup`.
- **Roadmap Impact:** Seed data for "Who's Here?", entity timelines, map integrations, and the genealogy viewer's core edge set.

#### BradyStephenson/bible-data (Relational Enrichment)
- **Repo:** `BradyStephenson/bible-data` (Open/community)
- **Role:** Deeply structured relational augmentation over the backbone. 
- **Provides:** 
  - `PersonRelationship`, `PersonLabel`, `PersonVerse`, `Thing`, `HebrewStrongs`, `GreekStrongs`.
- **Roadmap Impact:** Name meanings (`PersonLabel`), Hebrew Strong's lexicon, the future object explorer, and a genealogy *supplement* (`ancestor-of`, `half-sibling-same-father` edges - Theographic family columns are the primary genealogy source since the 2026-07 importer rewrite; see [data-architecture.md](data-architecture.md#32-relationships--genealogy)).

#### OpenBible (Primary Cross-References)
- **Repo:** `github.com/openbibleinfo/Bible-Geocoding-Data` / `Cross-References` (CC BY 4.0)
- **Role:** Secondary enrichment and primary cross-referencing.
- **Provides:** GPS lat/lng mappings, confidence levels for location coordinates, and ~340K verse-to-verse linkages.
- **Roadmap Impact:** Feeds Scripture Graph and provides geographic confidence tiers for map view.

#### Nave's Topical Bible (Topical Search)
- **Source:** CrossWire SWORD module `Nave` (`crosswire.org/ftpmirror/pub/sword/packages/rawzip/Nave.zip`, DistributionLicense: Public Domain; content stable since 2008)
- **Role:** Editorial topic → verse index behind topical search (issue #28).
- **Provides:** ~5,300 topics with ~78K scripture references plus cross-topic pointers, parsed from the module's zLD-compressed TEI by `import-naves.ts`.
- **Pinning:** CrossWire publishes in place, so the zip is checksum-verified (issue #30 mechanism).
- **Roadmap Impact:** Powers "verses about forgiveness"-style search and future graph topic overlays.

#### Typed Cross-Reference Overlays (Edge Classification)
- **Repos:** `balinjdl/OT-NT-Reference-Map` and `ubsicap/ubs-open-license` (UBS Parallel Passages)
- **Role:** Classify the OpenBible/TSK cross-reference edges into typed relationships.
- **Provides:**
  - **OT-NT-Reference-Map:** Chapter-level OT↔NT links typed as quotation (`q`), allusion (`a`), or possible allusion (`p`).
  - **UBS Parallel Passages:** Verse-level passage groups; cross-testament groups are typed as `allusion`, same-testament as `parallel`.
- **Roadmap Impact:** Powers the "Why is this quoted?" badges and typed edge filtering in the Scripture Graph. See `packages/data-pipeline/src/importers/parse-typed-overlays.ts`.

### 5. Scholar Sources - Manuscripts, Church Fathers, Commentaries (v0.5.0–v0.7.0)

These power the scholar-facing milestones (Manuscript Explorer, Church Fathers Library and
commentary resources in v0.6.0, Apostolic Succession Tracker in v0.7.0 - see roadmap).

#### Manuscripts & Critical Texts
| Source | License | Role |
|---|---|---|
| **CNTR** - Center for New Testament Restoration (`greekcntr.org`) | CC BY 4.0 | Transcriptions of the earliest NT manuscripts **with dates and metadata** - the backbone dataset for the Manuscript Explorer (witnesses per book, dating, provenance) |
| **Westminster Leningrad Codex** (via OSHB) | Public domain / CC BY 4.0 | The MT witness for the OT |
| **Swete's LXX** (1930) | Public domain | Septuagint text for MT-vs-LXX comparison (Rahlfs is copyrighted - avoid) |
| **Nestle 1904 GNT** | Public domain | Public-domain critical Greek NT for TR-vs-critical-text comparison |
| **Codex Sinaiticus Project** | Transcription terms vary - review | Reference/linkout target rather than bundled data |
| **INTF/NTVMR** (Münster) | Mixed - review per dataset | Manuscript catalog metadata (GA numbers, dates, locations) for linkouts |

#### Church Fathers
| Source | License | Role |
|---|---|---|
| **CCEL - ANF & NPNF series** (Ante-Nicene Fathers, 10 vols; Nicene & Post-Nicene, 28 vols) | Public domain (Schaff translations); available as ThML/XML | The Church Fathers Library corpus. Each work carries **author, date range, and region** metadata. The printed volumes include *scripture indexes* - parseable into `father-quote → verse` edges that plug straight into the existing typed cross-reference graph |
| **Eusebius, *Ecclesiastical History*** (NPNF II.1) | Public domain | Primary source for the Apostolic Succession Tracker seed data (bishop lists of Rome, Antioch, Alexandria, Jerusalem) |

#### Commentaries (public domain)
Matthew Henry (v0.6.0, the first commentary resource pack), then: Jamieson-Fausset-Brown, Barnes'
Notes, Adam Clarke, John Gill, Calvin's Commentaries, Keil & Delitzsch. All public domain; all
verse-keyed, which maps directly onto the planned commentary plugin schema (verse-keyed content).

### 6. Directories, Academic & Future Plugin Inspiration

#### Freely-Given-org/OpenBibleData
- **Repo:** `Freely-Given-org/OpenBibleData`
- **What it is:** Curated collection of English Bible translations with datasets to make Bible data machine-processable. Useful when expanding the translation library.

#### mattrob33/christian-projects
- **Repo:** `mattrob33/christian-projects`
- **What it is:** A curated directory of open-source Christian developer projects. Strategic resource for plugin inspiration, feature gap analysis, and collaboration targets.

#### UCalgary Religious Studies Web Guide
- **URL:** `libguides.ucalgary.ca` Religious Studies guide
- **What it is:** Academic librarian curation of open-access resources for Christian/biblical studies. Sourcing for Church Fathers and dictionaries.

#### Leads reviewed 2026-11-26

From an outside survey of Bible-study repositories. Licence and activity are as GitHub reported them on that date; "not read" means the licence file itself was not opened. A lead is not a source until its edition, its terms and a checksum are in the source registry.

| Repository | Licence | Maturity | What it could feed | Verdict |
|---|---|---|---|---|
| `STEPBible/STEPBible-Data` | CC BY 4.0 by its own description; labelled per file, and older copies of some files are BY-NC | 223 stars, active | TVTMS versification tables; TBESG, TBESH, TFLSJ and TFBDB lexicons; TAHOT and TAGNT tagged texts; TIPNR proper names | The most valuable single source. Already the planned input of #435, and a candidate for #154, #32 and #35. Confirm the licence on each pinned file |
| `openbibleinfo/Bible-Passage-Reference-Parser` | MIT | 268 stars, active | Recognising references in running text; about 30 KB gzipped per language, with an Apocrypha switch | Parked as #465. Its book ids differ from ours in places and need a mapping |
| `Clear-Bible/macula-greek`, `Clear-Bible/macula-hebrew` | Per source, in `LICENSE.md`; not read | 73 stars each | Syntax trees and morphology | Already listed above as a future morphology source; #32, #35, #204 |
| `Clear-Bible/speaker-quotations` | Not read | 10 stars, last pushed 2024-03 | Quotation spans with speakers | Lead for #195. Its maintainers call it preliminary |
| `janvier-s/catholic-bible-cross-references` | None, and its four source editions are not named | 1 star, created 2026-09 | Cross-references for the 73-book canon | Not usable. It does show the gap is real: #464 |
| `neuu-org/bible-crossrefs-dataset` | Unclear | 2 stars | OpenBible merged with the Treasury of Scripture Knowledge | No. The OpenBible set we ship is already derived from the Treasury |
| `CatholicCorpus/catholiccorpus` | Scripts MIT; each work has its own terms | 8 stars | An index of where Catholic texts can be obtained, with a licence note per file | A catalogue, not a source: #207 |
| `OpenScriptorium/OpenScriptorium` | ISC | No stars, one contributor, created 2026-08 | A textual-criticism reader on Rails and PostgreSQL; its table of works with licences is the useful part | Read once for its list of freely licensed works. Its server architecture does not transfer to an offline-first app |
| `ETCBC/parallels` | MIT | 7 stars, last pushed 2023 | Parallel passages inside the Hebrew Bible | A possible overlay for typing cross-references as `parallel`. Not evaluated |
| `trekhleb/bible-cross-references` | MIT | 203 stars, active | An arc view of every cross-reference | Reference for a future graph view. Nothing filed while #453, #454 and #424 are open |
| `bibleontology/bibleontology` | Apache-2.0 | 1 star | A model where each claim is credited to the voice that makes it | An idea, not data. The need it addresses is #463 and #37 |
| `jcuenod/awesome-bible-data`, `nida-institute/awesome-biblical-data` | Lists | 83 and 10 stars | Finding datasets | Check these first next time a source is needed |
| `AndBible/and-bible`, `ezra-bible-app/ezra-bible-app`, `spearssoftware/BibleMarker` | GPL-3.0, GPL-2.0, AGPL-3.0 | 841, 240 and 1 stars | Interaction patterns: workspaces, tag statistics, study markings | Patterns only. Different stacks, so there is no code to reuse. Workspaces are parked as #466 |

#### religionhistory/SCCSR
- **What it is:** Cross-Cultural Sample of Religion (academic dataset documenting religious practices across 186 world cultures). Interesting for future "World Religions Context" plugins but too niche for early features.

---

## Import Priority Pipeline

**Phase 1 (v0.3.0) - Core Enrichment (complete):**
```
import-theographic.ts        (reads data/texts/theographic/*.csv)      → persons.json, places.json, events.json, dictionary.json
enrich-places-openbible.ts   (reads data/texts/openbible/places TSV)   → merges GPS data into places.json
enrich-persons-bibledata.ts  (reads data/texts/bibledata/PersonLabel)  → merges name meanings into persons.json
```

**Phase 2 (v0.4.0) - Deep Study Support (complete):**
```
import-cross-references.ts   (reads openbible/cross_references.txt + typed overlays) → cross-references.json
import-genealogy.ts          (reads theographic/People.csv family cols + bibledata/PersonRelationship.csv supplement) → genealogy.json
import-lexicon.ts            (reads bibledata/HebrewStrongs.csv + openscriptures/strongs-greek-dictionary.js)
                                                                       → lexicon-hebrew.json, lexicon-greek.json
```

All of the above run via `pnpm setup:data` from the repo root - see [Local Development](local-development.md).

### Accuracy & Reproducibility Hardening (shipped)

Because the app merges many open datasets, textual accuracy depends on pipeline discipline, not
just source quality:

1. **Pin source versions** *(shipped: commit pins 2026-07-18, checksums 2026-07-22, issue #30)*:
   every pinnable source is locked to a commit SHA in its fetch script and the registry `version`
   field. Files from unpinnable hosts (eBible.org, a.openbible.info serve only the latest build)
   are verified against accepted SHA-256 checksums in `core/source-checksums.ts` - the fetch
   fails loudly on any change, leaves the accepted file where it is and keeps the new build beside
   it, under the name its message gives (it ends in `.refused`; the next forced fetch of the same file replaces it). A changed checksum is a report, never a silent update: save a copy of the
   accepted file (the host no longer serves it), put the new build in its place, review it, re-run
   imports + validation + golden tests, then accept it with `pnpm run checksums:update`.
2. **Validation stage** *(shipped 2026-07-15; hardened 2026-07-18 and 2026-09-17, issue #321)*: `validate-texts.ts` runs at
   the end of `import:all` - canonical chapter counts, bridge-aware verse-gap analysis against
   per-translation source-verified omission lists (unexpected gaps are hard errors), Apocrypha numbering variants, a
   trailing-verse check against `kjv-versification.ts` (a checked-in per-chapter verse-count
   table generated from the raw KJV source by `pnpm run generate:versification`), and text-shape
   invariants: markup residue, detached punctuation, Psalm superscription leaks, lemma format and
   word-alignment spans, each with a source-verified allowlist where upstream data carries the
   shape legitimately; report written to `data/processed/_metadata/text-validation.json` with a
   count per invariant, hard errors fail the pipeline.
3. **Golden-sample tests** *(shipped 2026-07-15)*: exact-text vitest assertions for anchor
   verses per translation + a leaked-footnote-phrase sweep (`golden-texts.test.ts`); they run
   wherever pipeline data exists and skip cleanly in ordinary CI. Two jobs build the data and
   require them: the release PR's, and `golden.yml` on data changes into `develop` and weekly.
4. **Import-run ledger** *(shipped)*: `import-runs.json` gives every processed file a traceable
   origin: registered sources, inputs, counts, timestamp, pipeline commit; an unregistered
   source id is rejected.

**Phase 3 (v0.5.0+) - Advanced Enrichment:**
```
BibleData Thing.csv              → Biblical objects dataset
BibleData Commandment.csv        → Commandments index
Theographic Books.csv            → BookMeta enrichment
```

---

## Data Model Additions (shipped)

These datasets extended the central Dexie schema as follows. The `verseRefs` arrays (multi-entry indexed with `*`) allow efficient querying ("which persons appear in Genesis 12?").

```typescript
// v0.3.0 Enrichment (Dexie v5)
persons:    'id, name, *verseRefs'
places:     'id, name, lat, lng, *verseRefs'
events:     'id, name, *verseRefs'
dictionary: 'id, term'

// v0.4.0 Genealogy, Cross-References & Lexicon (Dexie v9–v11)
crossReferences: 'id, sourceVerse, targetVerse, type, [sourceVerse+type], [targetVerse+type]'
relationships:   'id, personFrom, personTo, type, [personFrom+type], [personTo+type]'
lexicon:         'id, strongsNumber, language, lemma'
```

See [architecture.md](architecture.md#database-schema-dexie) for the authoritative, versioned schema.
