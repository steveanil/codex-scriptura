# Feature Inventory

Everything Codex Scriptura can do today, from a full codebase audit (2026-08-19). This is the source of truth for "what exists" - for the maintainer first, and as the base for future in-app help.

> **Maintenance rule:** a PR that adds, removes, or meaningfully changes a user-facing feature updates this file in the same PR. Stubs and gaps are listed at the bottom so they are not mistaken for features.

## The app in one paragraph

An offline-first Bible study PWA. First boot installs the starter translation (KJV) and opens the reader, then streams the shared datasets in behind it - 299K cross-references, 3,000+ people, 1,200+ places, 450 events, a 14K-entry Strong's lexicon, Nave's topical index, a genealogy graph, and the Catena Aurea commentary on the Gospels - into IndexedDB; six more public-domain translations download on demand from Settings. Everything works fully offline once downloaded. The four surfaces are the reader (`/read`), search (`/search`), graph (`/graph`), and theme threads (`/themes`), plus a global command palette.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Cmd/Ctrl+K` | Open/close the command palette (global) |
| `Cmd/Ctrl+\` | Toggle split view (open a pane / close all extras) |
| `Cmd/Ctrl+Shift+P` | Toggle the scratch pad |
| `Alt+Left` | Navigate back through chapter history |
| `Alt+M` | Cycle the search mode (on `/search`) |
| `Left/Right` on a segmented control | Move the choice (Settings, search mode, testament filter) |
| `Up/Down`, `Home/End` in the text | Move by verse (Tab goes into the text and out of it) |
| `Left/Right` in the text | Move inside a verse: its number, names, footnote letters, badges and their open rows |
| `Space` or `Enter` on a verse | Select or deselect it |
| `Shift+Up/Down` in the text | Extend or shrink the selection |
| `Shift+click` verse | Select a contiguous verse range |
| `Esc` | Close palette / popovers / genealogy modal / clear ring selection; in the reader, close an open row under the verse, then clear the selection |
| `Up/Down`, `Enter` | Navigate and open palette results |

Settings > Keyboard shortcuts lists these read-only (it renders `src/lib/shortcuts.ts`); hints also appear inline (split toolbar, scratch pad footer, palette footer).

---

## Reader (`/read`)

Primary components: `ReaderWorkspace.svelte`, `ReaderPane.svelte`, `PaneState` in `stores/splitPanes.svelte.ts`.

### Navigation

- **Passage picker** - one book-and-chapter trigger opens a keyboard-driven picker: type a book to filter (grouped OT / NT / Apocrypha, partial-translation books greyed with a tooltip and a coverage note) or a reference like `Ps 23` or `John 3:16`; arrows move the highlight, Enter goes, Escape closes, and focus goes back to the trigger; a chapter grid follows the highlighted book; the header shows the current location and its reading-time estimate.
- **Chapter navigation** - prev/next chevrons (roll over book boundaries) in the Locate zone; a chapter-pill strip appears only for books of 25 chapters or fewer when it fits the bar (mouse wheel scrolls it; active pill auto-centers), otherwise the trigger is the chapter control.
- **Layers menu** (View zone) - Entities (underline people, places and events in the text; click one to open its rail tab), Red letter, Cross-references, Footnotes, Verse numbers.
- **Translation picker** - per pane, listing downloaded translations only; "(partial)" label and tooltip for in-progress translations; the rest of the catalog downloads from Settings > Translations; switching falls back to the nearest valid book/chapter, and empty chapters silently walk to the nearest non-empty one.
- **Reading-time estimate** - "~N min" per chapter from the reading-speed preference, shown in the passage picker header.
- **URL sync and deep links** - `?book=&chapter=` always reflects the location (replaceState); `#verse-N` scrolls and flashes a verse; with no params the reader resumes the last-read location.
- **Navigation history** - breadcrumb trail (up to 6 chips) at the bottom with a Back button (`Alt+Left`, 20-entry stack); restores scroll position; persists across sessions in the `kv` table.
- **Page title sync** - browser tab shows "Book Chapter - Codex Scriptura".
- **Chapter announcements** - a move made inside the reader (the chevrons, the chapter strip, the passage picker, Back, a crumb, a passage link) puts the chapter it landed on in a polite live region for screen readers, once, and leaves focus where it is: "Genesis 2", or "Genesis 2, second pane" for the other panes of a split. A quick walk through several chapters says only where it ended, a move that fails says nothing beyond its toast, and a translation change speaks only when the new translation lacks the chapter and the pane moves. The command palette and the browser's Back and Forward are announced by SvelteKit's own route announcer.

### Split view and translation comparison

- **Up to 3 panes** (`Cmd/Ctrl+\` or the split button), each fully independent (own book/chapter/translation and header controls); a room guard disables the button below 280px per pane; layout, weights, and toggles persist across sessions.
- **Draggable dividers** trade width between panes (double-click to equalize); panes stack vertically on mobile.
- **Sync scroll** - toggle; verse-anchored when panes share a chapter, proportional otherwise.
- **Cross-pane linked hover** - hovering a verse softly highlights the same verse in the other panes.
- **Divergence shading** - when two panes show the same chapter in different translations, differing words get an accent tint; clicking a shaded word opens a popover comparing every translation's rendering, with the underlying lemma and a "Word Study" link when word alignment covers it.
- **Divergence Map** - a side panel listing every verse where the compared translations meaningfully disagree, sorted by severity; clicking a card flashes the verse in all panes.
- **Refs toggle** - hides/shows all inline cross-reference and quotation badges while split.
- Sidebar auto-collapses to an icon rail while split.

### Verse display

- Verse numbers (toggleable), verse-range display for bridged verses, prose (the default) vs verse-per-line layout (split view always renders verse-per-line so lines align across panes), note indicator on annotated verse numbers, highlight tinting (translation-scoped), 1.6s flash on every jump-to-verse.
- **Words of Jesus** in red (WEB only; preference-gated).
- **Entity marks** - person/place/event names become colored marks with the Entities layer on, or while a Who's here or entity tab is in front on the Study Rail.
- Live-applied preferences: scripture font, size, line spacing and column width (the `--scripture-size/leading/measure` family; the interface type scale is separate), accent color, theme. Density changes list row heights, never the scripture column.

### Selection and annotation

- **From the keyboard** (#515) - the text of a pane is one Tab stop, on the verse last used or the first one on screen. Up, Down, Home and End move by verse, Left and Right between what a verse holds (its number, names while they open something, footnote letters, the cross-reference and quotation badges, and the rows those open). Space or Enter selects the verse, Shift with an arrow extends the selection, Tab then goes to the toolbar, where Left and Right move between the actions. After an action, or after closing the rail, the notes drawer or a split pane, the focus is back on the verse; after following a reference, Back returns to the verse it was followed from. A verse's number is a toggle button named "Verse 3" ("Verse 3, highlighted, has a note"), in place even when verse numbers are hidden. A change of the selection, a highlight and a name opened from the text are put in a live region ("Verses 3 to 5 selected"). The arrows go on scrolling for anyone whose focus is not in the text.
- **Select verses** by click (toggle), Shift+click (range) or the keys above; Escape clears the selection. Verses that follow each other on screen are one passage, also over a number the translation leaves out: it is saved, copied and said as "17:20-22", and a note on it shows on verse 21 in a translation that has one. A floating toolbar appears with:
  - **Highlight swatches** (from your custom presets) - one annotation per contiguous run; on verses that already carry a highlight in that pane's translation the swatch recolours it in place instead of stacking a second one; eraser removes covering highlights in that pane's translation. On phones the toolbar scrolls sideways.
  - **Note** - opens the annotation sidebar's editor anchored to the selection, with tags.
  - **Edit note** (only when the selection sits on a note) - opens the sidebar with that note in edit mode; with several notes on the selection it opens the sidebar to pick one.
  - **Theme** - tags the selection into a named theme thread (autocomplete from existing themes, duplicate-safe).
  - **Copy** - plain verse text to the clipboard.
  - **Scratch** - quotes the selection into the scratch pad with attribution.
  - **Graph** - jumps to the neighborhood graph seeded on the first selected verse.
- **Annotation sidebar** ("Annotations" under Study in the sidebar, or the Note button; on phones from the reader only) - two tabs: This Chapter and All Annotations (live-updating across books and tabs), grouped into Notes / Highlights / Themes, with jump-to-verse (hover shows a preview card) and delete on every entry. Note editor supports creating tags, with existing tags offered as you type.
- **Edit in place** (#322) - notes and highlights on both tabs have an Edit button that turns the card into an editor (one at a time; Save, Cancel, Escape cancels, Ctrl/Cmd+Enter saves). Notes: text, tags (add and remove) and verse range. Highlights: colour from your presets and verse range. Ranges use chapter and verse pickers inside the same book, with an inline message when the start comes after the end. The record keeps its id and gets a new modified time, so backups and later sync see an edit, not a delete and re-create. Highlights carry no tags, and theme tags keep their verses (jump and delete only).

### Study Rail: entities, word lookup, lineage, maps

- **Study Rail** (rail button in the header, per pane; on phones a bottom sheet with a peek and a full stop, drag or tap the grip) - one tabbed right-hand column for every side panel: up to four tabs stay resident (a fifth takes the place of the least recently used, never the commentary's), tabs survive chapter changes, the strip shows count badges, arrow keys switch tabs, the header has a kind icon, title, qualifier, an overflow menu (close others / close all / hide and keep tabs) and close. Drag the left edge to resize (320 to 520px, persisted). Opened with nothing in it, the rail lists what it can show and how to get there.
- **Who's here** tab - collapsible People / Places / Events lists for the chapter, with avatars, location-confidence badges, and counts; follows the chapter. It says when none are recorded for the chapter, shows a placeholder while they are being installed or read, and offers Retry when that failed.
- **Entity tabs** - one per person/place/event, each part shown only when its data exists: a facts list (name meaning; coordinates and location certainty for places; year for events; how many verses in how many books), verse pills for the current chapter, appearances grouped by book (each row opens the first reference in that book; long lists show eight with "Show all"), the description in its paragraphs (the Easton's entry for people and places), collapsed past about 600 characters with Read more / Show less, Family tree and View-in-graph buttons, and a sources list naming who supplied each part. Places also get an embedded OpenStreetMap Leaflet map (offline-aware fallback). Clicking the entity whose tab is in front closes it.
- **Double-click a word** - lookup cascade: chapter person > place > event > Easton's dictionary > "no definition" fallback, each opening a rail tab; every card offers "Search word in Bible".
- **Verse hover previews** - hovering any verse reference (cross-ref pills, dictionary refs, entity pills, sidebar refs) shows the verse text in a floating card after a short dwell; clicking it navigates.

### Commentary

- **Commentary tab** on the Study Rail (#366) - commentary on the chapter the pane is reading, without leaving the reader. Open it from the empty rail's list ("Commentary"), or with "Open commentary" in the rail's overflow menu or the command palette. One tab per pane; its header names the commentary ("Commentary  Catena Aurea"). A book the commentary does not cover shows an empty state, not an error.
- **One passage at a time** (#537) - the tab shows one passage of the chapter, starting with the one on the verse selected or just gone to (by the palette, the picker, a search result or a link), else with the first, under a passage bar that stays put while the text scrolls: previous, the passage's reference and its place in the chapter ("Matthew 1:3-6, 3/14"), next, and Follow. On a narrow panel the count gives way before the reference is cut. The reference opens the chapter's outline: every passage with the start of its lemma and its number of excerpts, the one being read marked and those covering a selected verse tagged "selected", so any passage is two clicks away. It opens at the one being read; the arrow keys go through the rows and Escape goes back to the text. The lemma (the Gospel text the passage comments on) is clamped to two lines and, when it is longer, opens on a click; the foot of the passage links its scanned pages and has buttons for the next passage and another selected one.
- **Follow** (a labelled toggle, on by default) - selecting a verse that the passage being read does not cover takes the tab to the first passage that does, going to a verse by the palette, the picker or a link does the same, and a new chapter takes it to that chapter. The place in each chapter is kept for the way back (#635), so following a cross-reference and returning, or the next chapter and back, comes back to the line. Nothing else about the selection moves it: clearing it, highlighting, copying, or selecting another verse of the passage being read keeps the passage and the scroll position. Turning Follow on keeps the passage being read, and its scroll position, when it covers a selected verse (as where two passages hold John 1:14). A passage that runs over a chapter end is in both chapters, so a move between them, by Follow or "Go there", keeps it and its scroll position when it covers a selected verse, or when nothing is selected and it is the new chapter's first. Double-clicking a word to look it up never moves the tab, whether or not its verse was selected: the second click puts the selection back, and the tab goes back with it. There is no time window, so a quick Clear or highlight after a move keeps the passage. With Follow off the tab stays where it is, even across chapters, and one line under the bar says what is selected or where the reader is, with "Go there". The place (passage, Follow, scroll position) survives hiding the rail and switching tabs; it does not survive a reload or another page of the app.
- **One commentary ships, the Catena Aurea** (#85) - Thomas Aquinas's chain of comment from the Fathers on the four Gospels, in the English translation published at Oxford from 1841 to 1845: 821 entries holding 12,724 excerpts, on all 89 Gospel chapters. It installs with the shared datasets on first boot and reads offline after that; until its install is complete the tab shows a skeleton or a retry, never partial rows. Once installed it opens at once, whatever the network does; with none installed and the library out of reach it says so and offers a retry. The header gives the title, compiler, edition, license and a link to the source, all from the resource descriptor. The header, and a selector when a build carries more than one commentary, sit at the top of the outline under "About this text"; the choice holds from chapter to chapter.
- **Entries** - one per passage the edition comments on, named by its verse range on the passage bar, with a link at its foot to the scanned page it starts on. The Gospel text stands as a quotation; each excerpt opens with the Father's name in bold and, where the margin has one, its citation in italics. The content is Codex Commentary Markdown, a small subset (paragraphs, quotations, headings, bold, italics, links) drawn from parsed tokens and never interpreted as HTML.
- **Provenance on every excerpt** - the text was read from scans by OCR. The outline's "About this text" shows the resource's own description, the one the credits show, which says so and says what this copy lacks: the edition's Greek and Hebrew, and its footnotes but for stray fragments. A notice under it says how citations are marked. Under each excerpt with a margin citation, a status line says whether the citation was checked against the page image (and whether a person or an AI reading did it, with the date when one is on record), is the OCR's unverified reading, or is unresolved. An excerpt with an open question shows the question and, where one is recorded, its issue number. An excerpt that may be missing words is marked as possibly incomplete. Every excerpt links to the scanned page it was read from at the Internet Archive.
- **Citations are text, not links** - most are unverified OCR readings, so a jump would present a guess as a reference.

### Cross-references and quotations

- **Inline badge** per verse with the cross-reference count (the Cross-references layer, off by default for fresh profiles; Layers menu or Settings); click expands a pill row under the verse (first 5, "+N more"), each pill navigating with flash and hover preview, plus a link into the graph. The badge itself has no hover behaviour.
- **Quotation badge** on verses quoting earlier scripture; its row offers "Open in split pane" to view the quoted source side by side.

### Footnotes

- **Translator notes in the text** (issue #39) - the notes the source editions carry are kept as data on the verse: KJV study notes (6,959), BSB footnotes (4,810), WEB footnotes and cross-reference notes (2,709), OEB (48) and ASV (16). Darby's divine-name signs are not footnotes and are not imported; YLT has none.
- A small lower-case letter after the word marks each note (a, b, c... restarting per verse). KJV study notes, which the source keeps at the end of the verse, are placed after the words they quote (6,745 of 6,959). A note stays at the verse end when its words occur in the verse a different number of times than there are notes on them (147, such as one note on the two "take"s of Gen 27:3) or do not occur at all (66, mostly notes on Psalm titles); the note row shows the quoted words in bold either way. Click a letter, or Enter/Space on it, to open the verse's notes in a row under the verse, again or Escape to close it. One row per pane; it closes on a chapter change. No hover behaviour.
- Quoted words read in bold and alternative renderings in italics; passage references in a note are links that navigate like cross-reference pills. Cross-reference notes read "See ...".
- A note on a verse a translation omits (ASV and OEB "Many authorities insert v. 21") hangs on the end of the verse before it and is labelled with the verse it stands for ("v. 21").
- The Footnotes layer is on by default. Notes are not scripture: search, Strong's search, copy, the scratch pad and annotations all use the plain verse text, and the letters cannot be selected.

### Lineage and genealogy

- **Lineage tab** - in Genesis, Table-of-Nations names are always tappable and open a descendant tree on the Study Rail (re-rootable, breadcrumb, home-to-Noah; the tab's qualifier names the seed verse), escalating via "Open in full tree".
- **Genealogy tree modal** (global) - full family tree over ~1,700 people: generational layout, 1-3 generation slider, re-center by clicking any card, ancestry breadcrumb, Father's/Mother's line toggle when both parents are recorded (e.g. Jesus via Joseph vs Heli), branch color legend, reset.

### Scratch pad

- Persistent free-text pad (`Cmd/Ctrl+Shift+P`); survives reloads.
- Receives verse quotes from the selection toolbar or by **dragging a verse number** into it (drags also carry plain text for external apps).
- **Convert to note** promotes pad text into a real annotation, auto-anchored to the verse references it contains; non-destructive.
- Clear (with confirm) and close.

---

## Search (`/search`)

Four modes (a segmented control; `Alt+M` cycles it), live-as-you-type, with a testament filter (All/OT/NT/AP, segmented), multi-translation selection, saved searches (star to save; pills to re-run/delete), match highlighting, and deep links (`?q=`, `?mode=`, `?topic=`). The address follows the search (query, mode, filters and open topic), so a search can be bookmarked and Back from a result returns to it; an Annotations search keeps its words (your own notes and tags) out of the address and with the history entry instead, so Back within the app returns to the search, while a reload or a bookmark opens Annotations with no words.

### Full Text

- MiniSearch across selected translations: prefix matching, typo-fuzzy for longer terms, stop-word removal, exact-phrase boosting, top 50 results.
- Strong's numbers work here too on tagged translations.
- Indexes are built client-side and cached in IndexedDB, keyed to the translation's dataset version, so a corpus refresh or an index-configuration change rebuilds them and nothing else does.

### Word Study (concordance)

- **Word queries** - exhaustive whole-word concordance in canonical order (uncapped), with an optional "Match word variants" stemmer (loved/loves/loveth...), apostrophe-insensitive matching, per-verse hit counts.
- **Lemma grouping** (the flagship) - with a word-aligned translation selected, English occurrences group by the underlying Hebrew/Greek lemma ("love" splits into agapao, phileo, ahab...), each group headed by its lexicon entry, surface-form counts, expandable verse lists, and "Every HNNNN occurrence, all renderings". In the DBY only main words group, and a group counts its verses: the source gives each English word one number per verse, so a small word ("the", "and") carries a neighbour's number and gets a plain list with the reason (issue #576).
- **Strong's queries** (`H7225`, `g26`) - full concordance across tagged translations with a lexicon header card; falls back to all tagged translations with an explanatory note if yours aren't tagged. Occurrences are counted only in the KJV; the WEB and the DBY show how many verses match, and the WEB marks no word, because its numbers belong to the whole verse, and the DBY marks main words and the few small ones that render the number ("will" in "thy will be done"). Many of the DBY's words have no number, so it finds most numbers in only part of their verses, a few hardly anywhere (G907, baptize: 8 of 65). 1,972 of its Old Testament verses, half of them in the Psalms, have no number at all: the source follows the Hebrew verse numbering, so it had none for 159 of them, and those of another verse on 1,813, which are not shipped (issue #601). The KJV leaves most particles and pronouns untagged (H3605, "all": 24 verses of 4,241). Where a translation has a number in fewer than two thirds of the original's verses, the search says both figures, counts no occurrences and links an installed translation that has more.
- **"From the lexicon"** - gloss/lemma/transliteration matches (diacritic-folded) surface below results, expandable, with "See every occurrence".
- **"Similar spellings in the lexicon"** - below that list, words the lexicon spells another way: Hebrew typed without its vowel letters as the Bible has it (`אלהים`, `יהוה`) and the common transliterations (`elohim`, `shalom`, `hesed`, `kurios`). An English word gets no such list: one a gloss holds, or one the verses just found use.

### Topics

- Nave's Topical Bible: ranked topic-name search over 5,320 topics; topic detail with sections, reference chips into the reader, and See-also links between topics.

### Annotations

- Your own notes, highlights and theme tags. Notes match on their body and tag names, theme tags on their label, highlights on their tags and on the words of the verses they mark (read in the translation the highlight was made in when it is installed, else the active one).
- Every word must match (case-insensitive substring); `"quoted phrases"` match as phrases; a leading `#tag` keeps only annotations with that tag (`#sermon-prep` finds "Sermon prep").
- An empty query lists every annotation. Type filter with counts (All / Notes / Highlights / Theme tags), Bible order or most recently modified first, the testament filter applies, 50 at a time with "Show more". Results follow the database live, so edits and deletes elsewhere (other tabs too) show at once. Each card links to its verse in the reader.
- With no annotations at all, the mode explains how to make one in the reader. `/search?mode=annotations` opens it directly.

### Query cheat sheet

`bread of life` (phrase-boosted full text) · `kingd` (prefix) · `H430` / `g0026` (Strong's) · `love` + variants toggle (concordance) · `agape` / `elohim` (lexicon) · `forgiveness` (topics) · `#prayer grace` (annotations) · `John 3:16` / `1 Cor 13:4-7` / `Gen.1.1` (palette reference jump).

---

## Command palette (`Cmd/Ctrl+K`)

- **Reference jump** - any book/chapter/verse reference format, including abbreviations and OSIS ids.
- **Book jump** - prefix match on names/abbreviations, labeled by testament.
- **Verse text search** - top 5 verses from the active translation (index cached, rebuilt on translation change).
- **Note search** - top 3 of your notes, matched the same way as Search's Annotations mode (body and tag names, every word).
- Grouped results, full keyboard navigation, mouse hover-select, Esc/backdrop close, empty-state hint.
- **Open commentary** - its one action, offered in the reader while the Annotations drawer is closed, for five or more letters of "commentary" or of a word in an installed commentary's title ("catena"). Opens the Commentary tab, in the first pane when the reader is split. No other app commands yet (no toggling theme or opening settings).

---

## Graph (`/graph`)

### Canon ring (overview)

- All 66 books on a circle in 8 canonical sections; node size = chapter count; testament coloring. Each book's arc matches its node, so nothing overlaps, and book labels read outward along the spoke. On phones the ring shows section labels only, names the selected book in the centre, and a tap near the ring picks the nearest book.
- Edges are book-to-book cross-reference counts (TSK-derived): warm = cross-testament, cool = same-testament. Default view draws no edges; "Show all links" draws the strongest 300; clicking a book shows only its links, drawn wider the more references they carry, with the seven strongest (and any tied with the seventh) at full strength; the other links are faint, and the books they reach have a faded fill inside a full outline. A detail panel gives the cross-references to other books, the books linked, the count within the book, and those same strongest links, each clickable.
- "Most cross-referenced" list when nothing is selected, ranked by cross-references to other books across the whole dataset; search box jumps to a book or (with a verse ref) into neighborhood mode; `?book=` deep link; Esc or a click on empty canvas clears. Without the book matrix the ring shows the canon with no links and no counts.

### Neighborhood graph (focus)

- BFS neighborhood seeded from a verse (`?verse=`, reader Graph button, ring search) or an entity (`?person=/place=/event=` via "View in graph").
- 1 or 2 hop depth toggle, 120-node cap, concentric-ring layout, entity nodes as terminal leaves, verses drawn as circles and people, places and events as diamonds (so an event never reads as an OT verse), solid edges = cross-references, dashed = entity mentions, legend.
- Click to inspect (detail panel with stats), click again to re-center the graph there, "Open in reader" for verses, "Books" chip back to the ring.

---

## Themes (`/themes`)

User-authored topical threads (created from the reader's Theme button, not preset content).

- Index of all themes as cards with passage counts; teaching empty state.
- Thread view (`?t=slug`): every tagged passage in canonical order with verse text from the active translation, book dividers, "Read in context" links, and per-passage removal.
- Not reachable from the mobile bottom nav (only via theme pills and URLs).

---

## Settings (`/settings`)

Auto-saved. A sticky section rail on the left (scroll-spied; a chip row on phones) jumps between raised cards, each opening with a mono kicker:

- **Appearance** - theme (Light/Dark/System); accent: six preset swatches, a hex field with a native picker, live AA contrast readouts for the accent itself as text on both theme backgrounds (not for text on the tints made from it, which a very bright free pick can take below AA); the light theme renders the hue darkened just far enough for AA text on the plain light surfaces (background, surface, elevated, hover), unless "Use one hue for both themes" is chosen ("Darken for light theme" undoes that); scripture font, interface font, Greek and Hebrew fonts (system fallback when not installed).
- **Reader** - a live specimen (the first verses of the active translation, drawn with the reader's own tokens) above the controls: translation (the reader's active one), open at launch (last read or a fixed passage), column width, scripture size, line spacing, density (row height of lists and panels), verse numbers, reading speed, paragraph mode (Prose default; split view is always verse-per-line), red letter (red, WEB; the row explains itself and links to the Library when WEB is not installed), cross-references, divergence shading, synced scrolling (the last three mirror the reader's toggles).
- **Highlights** - add/rename/recolor/delete the highlight swatches (min 1).
- **Tags** - every note tag with how many annotations carry it (registered names with none show 0; names found on annotations without a registry row, for example after an import, show too): add, rename inline, delete after a confirm that says how many annotations lose the tag (the annotations stay). Names are unique ignoring case and spacing; renaming onto an existing name offers a merge that states both counts. Below, every theme thread with its passage count and a link to it, with rename (the thread moves to the new label's URL) and merge on a collision; a range tagged in both merged threads stays once. Both lists follow the database live, other tabs included. Each rename, merge or delete is one transaction and stamps `modified` on every annotation it touches. Note tags and theme slugs share an index but never affect each other.
- **Library** - every corpus the app can download, filtered by All / Translations / Manuscripts / Lexicons / Church Fathers / Installed with counts. Translations come from the catalog with tagging/coverage/license notes, verse counts, download progress, Retry on failure, and Remove (guarded: never the last installed translation or the reader's active one). Manuscripts, lexicons and Church Fathers are empty categories that name the milestone that fills them (v0.5.0 for the first two, v0.6.0 for the Fathers, which arrive as a resource).
- **Data** - export a backup (annotations, tags, saved searches, settings and the scratch pad as one JSON file, read as one snapshot; the count and last-export date are shown, and the rail shows a dot on Data while annotations exist with no backup ever written); import a backup: every record is validated first and a bad file is refused with the record and reason named; a preview counts per type what a merge adds, overwrites, keeps because the local copy is newer, and what only this browser has, with the records to be overwritten (and those Replace would delete) listed on demand; Merge is last-write-wins per record by `modified` and never overwrites a newer local copy, Replace makes the backup the whole truth (format contract: [backup-format.md](backup-format.md)); persistent-storage status and request; clear annotations one kind at a time (all highlights, all notes, or all theme tags, each with a live count, an inline confirm that names the count, what stays, and whether a backup was ever exported, and an Undo toast that puts the same records back; clearing notes keeps the tag list, which is a vocabulary rather than content); reset settings to defaults (annotations and corpora untouched).
- **Keyboard shortcuts** - read-only list of the shortcuts that exist (`src/lib/shortcuts.ts`).
- **Plugins** - empty state; resource packs arrive with v0.6.0 and executable plugins with v1.1.0.
- **Storage** - what the browser reports for the app, then per-item bars measured from the records: each installed translation (approximate, Remove), annotations (exact, Export), search index (exact, Rebuild), entity graph (approximate).
- **About** - latest update + What's New button; Send feedback (pre-filled mailto).
- **Credits** - every translation and dataset the app ships, read from the resource descriptors (#51): license with a link, the upstream sources with their own license, pinned commit or accepted-download date, and the attribution wording an upstream requires, verbatim; version and whether it is installed on this device. Place-map tiles credit OpenStreetMap on the map itself.

---

## Offline, PWA, and boot

- Installable PWA (standalone display); everything except place-map tiles and the commentary's links out to scanned pages works offline once seeded/downloaded.
- Service worker precaches the app shell only (seed data is fetched once into IndexedDB, never cached); the app's pages open from that cache, any other address is network-first with an offline shell fallback. So a deploy takes effect one start later: the first start after it still runs the previous app, and fetches the new one behind it, which takes over at the next start.
- Boot: the reader opens at once on a translation the device already holds, whatever the network does; the check for newer data and its downloads follow behind it. On a first run it opens as soon as the active one is installed; the first-run screen lists every dataset with its size and a progress bar, and after that a quiet strip above the reader shows what is still arriving. Multi-tab upgrade notice; a failure before the reader is up shows a retry screen, and so does a first download from which nothing has arrived for 30 seconds.
- Datasets install one at a time and each is either complete or absent (an interrupted install restarts next boot). An installed translation stays readable while its update downloads behind the reader, and the open chapter takes up the new text in place once the update has arrived whole and been checked; an update that fails or is interrupted leaves the old text in use, the banner says so, and the next start tries again. An update of the other data that cannot be downloaded leaves the copy on the device in use as well. A download that stops arriving is given up after 30 seconds of silence and the next one starts; what a lost connection left out is tried again when the browser reports it back. One failure shows a dismissible banner with Retry instead of blocking boot, and a feature that needs the missing dataset shows a skeleton, a retry or an empty state in its place until it lands.
- **What's New** - auto-opens once after an update (silent on true first run), sidebar badge until seen, last 5 entries, reopenable from the sidebar or Settings.

---

## Data shipped

| Translation | License | Strong's | Word-aligned | Notes |
|---|---|---|---|---|
| KJV (1769, with Apocrypha) | Public domain | yes | yes | |
| WEB | Public domain text; CC BY 4.0 as shipped | yes, by verse (derived) | no | Strong's tagging derived from OSHB (CC BY 4.0); only translation with words-of-Jesus spans |
| BSB | Public domain (2023) | withdrawn | no | The source's Strong's numbers are not shipped (issue #562): it uses none below 1000, so words such as God, earth and love are credited to the wrong originals |
| ASV (1901) | Public domain | withdrawn | no | As for the BSB (issue #562) |
| DBY (1890) | Public domain | yes, by verse | most main words | The source gives each English word one number per verse, so small words carry a neighbour's number and occurrences cannot be counted (issue #576); many words have no number at all, so a search finds most numbers in only part of their verses; 1,972 Old Testament verses have none, because the source follows the Hebrew verse numbering (issue #601) |
| YLT (1898) | Public domain | no | no | |
| OEB | Public domain | no | no | NT + partial OT |

Shared datasets: typed cross-references (TSK/OpenBible, one record per verse pair), people, places (geocoded with confidence), events and Easton's dictionary from Theographic, genealogy relationships, the Strong's lexicon (Hebrew and Greek), Nave's topics, and two build-time aggregates (the book-to-book matrix and per-verse degrees). One commentary ships beside them, the Catena Aurea (`commentary:catena-aurea`): public domain, read by OCR from eight Internet Archive scans of the Oxford edition of 1841 to 1845. Its build takes the OCR documents from a pinned, checksummed archive and is refused unless the corpus matches the checksum its acceptance gate recorded. Each Strong's-tagged translation also ships a postings index (`strongs-index:<id>`) that installs with it. A first boot installs the KJV, its postings, the shared datasets and the commentary, about 78 MB; the other translations download on demand. Every resource ships a descriptor (title, license, upstream sources with their pins or accepted checksums, version) that the app keeps in its `resources` table; the Library's license notes and the credits screen read from it.

The table is generated from the pipeline manifest by `pnpm docs:check --update` and checked on every release PR; edit the manifest's inputs, not the table.

<!-- datasets:start -->
| Dataset | Records | Size |
|---|---|---|
| `book-matrix` | 2,101 | 0.1 MB |
| `commentary:catena-aurea` | 821 | 6.9 MB |
| `cross-references` | 298,737 | 32.5 MB |
| `dictionary` | 3,962 | 2.1 MB |
| `events` | 450 | 0.3 MB |
| `genealogy` | 4,479 | 0.5 MB |
| `lexicon-greek` | 5,523 | 1.6 MB |
| `lexicon-hebrew` | 8,674 | 3.0 MB |
| `naves-topics` | 5,320 | 5.2 MB |
| `persons` | 3,069 | 1.9 MB |
| `places` | 1,274 | 1.1 MB |
| `strongs-index:dby` | 10,893 | 4.1 MB |
| `strongs-index:kjv` | 14,076 | 4.3 MB |
| `strongs-index:web` | 14,011 | 4.9 MB |
| `translation:asv` | 31,086 | 6.9 MB |
| `translation:bsb` | 31,086 | 7.1 MB |
| `translation:dby` | 31,099 | 21.2 MB |
| `translation:kjv` | 36,807 | 18.1 MB |
| `translation:oeb` | 11,703 | 2.4 MB |
| `translation:web` | 36,680 | 10.9 MB |
| `translation:ylt` | 31,102 | 6.9 MB |
| `verse-degrees` | 30,290 | 1.0 MB |
| **All datasets** | | **143.0 MB** |
<!-- datasets:end -->

---

## Known gaps and stubs (audited 2026-09-16)

Things a reader of this document might assume exist but do not. Kept here so they inform roadmap decisions instead of surprising users.

- **Backup is whole-file only** - Settings > Data exports and imports one JSON backup (merge or replace); there is no per-book or per-type export. Sync between devices is v0.8.0.
- **Backup merge does not carry deletions** - a record deleted in one browser comes back when a backup that still holds it is merged; deletion records arrive with sync (#59, #62).
- **Tag colors are unused** - stored tag colors are never shown or editable. (Filtering by tag is `#tag` in Search's Annotations mode; maintenance is Settings > Tags.)
- **Bookmark and memorization** annotation types exist in the data model with zero UI.
- **Command palette has one action** - "Open commentary", in the reader while the Annotations drawer is closed; the rest is navigation and search, and there is no `>` syntax.
- **No keyboard navigation of search-page results** (palette only).
- **Pointer only in the reader** - looking a word up (double-click), the comparison popover behind a shaded word, and dragging a verse number to the scratch pad (the toolbar's Scratch does the same from the keyboard).
- **No pan/zoom** on the canon ring, neighborhood graph, or genealogy tree (scroll container only); no search within the genealogy tree.
- **No share action** - clipboard copy only (verse text with its reference); no share sheet or link.
- **Theme threads** cannot be deleted whole (rename and merge live in Settings > Tags; removal is passage by passage on the thread page); themed verses have no inline marker in the reader.
- **One commentary, Gospels only** - the Catena Aurea covers Matthew, Mark, Luke and John, and every other book shows the empty state. A second commentary (Haydock) is #432 and other traditions are #410, both v0.6.0. Commentary cannot be searched (#86, v0.6.0), has no Library or Storage row, so it cannot be removed or downloaded again by hand (#367), and opens only as a rail tab, not as a pane for continuous reading.
- **The Catena is an OCR text, not a verified edition** - of its 6,727 margin citations, 379 are marked checked, every one by an AI reading and none by a person; 13 are unresolved; 6,335 are the OCR's unverified reading (corpus accepted 2026-11-15). None of the Greek and Hebrew the edition prints is reproduced: in the text it stands as misread letters, and in the margin it is missing or shown as a citation or part of one, so some of those margin citations are not citations (#429). The editors' footnotes are left out, but fragments of some stand inside excerpts. Only part of the text has been compared with the page images. A change of speaker that only a margin note marks is not yet audited (#430). One excerpt, on Matthew 15:32-38, is marked possibly incomplete under an approved exception. What is known about each citation is shown on the excerpt itself, and nothing presents a reading as checked when it is not.
- **Entity marks are a reader-only layer** (Layers menu); Settings carries the cross-reference, divergence and sync toggles but not that one. "System" theme does not react live to OS changes (applies on reload).
- **No reduced-motion support beyond the button spinner, no focus traps, no skip links**; modals close on Esc but don't restore focus.
- **Red letter knows one translation** - the Settings row and the Library meta special-case WEB instead of reading a capability from the catalog (#349); the shortcut list is hand-maintained rather than a registry (#350).
- **Library categories are placeholders** - Manuscripts and Lexicons show as empty categories naming v0.5.0, Church Fathers names v0.6.0; the category list is the old corpus split, not the resource types the v0.6.0 Resource Manager will list (D2, D12). Plugins is an empty state until v0.6.0 / v1.1.0.
- Dead code: `toggleTheme()` in the layout, `getChapterConnections()` graph engine ("mid zoom" level).
- PWA: no custom install prompt.
