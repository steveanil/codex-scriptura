# Local Development & Data Seeding

Codex Scriptura is offline-first. To develop locally, you need to seed your browser's IndexedDB with Bible data. The data pipeline downloads public-domain source files, parses them into optimized JSON, and copies them to `static/data/` where the SvelteKit app can serve them.

## Quick Start (one command)

After cloning and running `pnpm install`, run:

```bash
pnpm setup:data
```

This single command will:
1. **Download** the seven translations (KJV, WEB, OEB, ASV, BSB, YLT, DBY), the original-language texts the WEB Strong's tagging is derived from, and the Theographic metadata CSVs, verifying pins and checksums.
2. **Parse** OSIS and USFX XML into verse JSON files, derive the WEB Strong's numbers, build the per-translation Strong's postings, and validate the corpus (hard errors stop the run).
3. **Import** Theographic CSVs (people, places, events, dictionary).
4. **Enrich** places with OpenBible geocoding and persons with BibleData name meanings.
5. **Import** cross-references (OpenBible/TSK + typed overlays) and their build-time aggregates, genealogy relationships, the Strong's lexicon (Hebrew + Greek) and Nave's topics.
6. **Copy** every dataset into `static/data/`, splitting large files, and write `static/data/manifest.json` with each dataset's version and content hash.

> **No manual file downloads needed.** All source data is fetched automatically from public repositories.

## Running Individual Steps

If you only need to re-run part of the pipeline:

```bash
cd packages/data-pipeline

# Bible texts only
pnpm run setup:texts       # fetch XMLs + parse into JSON

# Theographic metadata only
pnpm run setup:theographic # fetch CSVs + import

# Enrichment only (requires theographic data)
pnpm run setup:enrichment  # fetch external data + merge

# Cross-references (OpenBible + typed overlays)
pnpm run setup:crossrefs

# Genealogy relationships
pnpm run import:genealogy

# Strong's lexicon (Hebrew + Greek)
pnpm run setup:lexicon

# Nave's topical index
pnpm run setup:naves

# Catena Aurea commentary (the accepted build, from the pinned OCR archive)
pnpm run setup:catena

# Copy processed JSON to static/ and write the manifest
pnpm run copy
```

`copy` publishes only when every registered dataset has its processed file. If one is missing (for example a `data/` built before a new dataset was added), it stops without writing anything and names each missing dataset with the command that builds it, such as `setup:catena` for the Catena Aurea.

## What the Pipeline Does

The `Node.js` scripts in `packages/data-pipeline` parse OSIS and USFX XML structures:
1. Parse the milestones or container elements from the XML.
2. Strip out nested XML and unnecessary tags; translator footnotes are taken out of the verse text and kept beside it as `notes`.
3. Map USFM book codes (e.g., `GEN`) or OSIS IDs (e.g., `Gen`) to our canonical 81-book mapping.
4. Output JSON files into `data/processed/`, then copy to `static/data/`.

## Client-Side Seeding
When you start the dev server (`pnpm dev`) and load `http://localhost:5173`, `src/lib/seed.ts` runs:
1. It fetches `/data/manifest.json`, which lists every dataset with a version and a content hash.
2. It installs the active translation (KJV on a fresh profile) and opens the reader, then streams the shared datasets in behind it. Each dataset is compared with its receipt row in the `datasets` table and installed only when missing or stale, one split file per transaction; the receipt is written last, so an interrupted install simply restarts next boot.
3. The other translations download on demand from Settings > Library.

A dataset you regenerate with the pipeline reinstalls on its own at the next load, because its manifest version changes.

*Tip: to test a first boot from scratch, open Chrome DevTools → Application → Storage → Clear site data. The dev service worker serves stale modules; block or unregister it when testing in a browser (see `.claude/skills/verify`).*

## Browser Suites

`tests/e2e/*.mjs` drive the app in headless system Chrome (`CHROME_PATH` to name another); each has a `pnpm test:e2e:...` script. They need `static/data/` and do not run in CI. The suite that checks reading offline serves a production build: run `pnpm build` first.

Each suite makes the state it starts from and checks it before its first assertion: KJV, WEB and OEB installed and nothing else, factory settings, one pane on Genesis 1, no annotations. The first run on a new profile installs the library, which takes a minute or two. The profile, `.e2e/chrome-profile` by default, belongs to the suites and is cleared each time. A directory that holds a profile they did not make is refused.

To run suites side by side, start one dev server of the same checkout and give each suite its own profile; an empty directory is a new one:

```bash
pnpm dev --port 5301 --strictPort
E2E_PORT=5301 E2E_PROFILE=/tmp/e2e-a pnpm test:e2e            # in a second terminal
E2E_PORT=5301 E2E_PROFILE=/tmp/e2e-b pnpm test:e2e:history    # in a third
```

A suite takes the server on its port only when it is this checkout's own. A preview of the last build here counts: `pnpm build`, `pnpm preview --port 5199 --strictPort`, then the suite, which says that it runs on the production build. `commentary-passages` reads a source file and needs the dev server.

A second dev server, `pnpm check` or `pnpm build` in the same checkout reloads the pages of a running suite, which then fails.

A suite says `ALL PASS` only when as many checks ran as it planned, and all passed. It counts them and does not know what each one looks at. One that stops early exits 1 and says how far it got, and what a run cannot measure is listed as `NOT MEASURED`. A new suite passes its number of checks to `makeChecker({ plan })`; when you add a check, raise it. No suite needs the Internet Archive; `E2E_NETWORK=1` also checks that a link to a scan still resolves there.
