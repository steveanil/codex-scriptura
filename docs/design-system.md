# Design System

The rules the interface is built from. Tokens live in `src/app.css`; this
document says what each family means and how to choose from it. Findings
come from the UI/UX design audit of 2026-08-19 (the audit itself lives in
the Codex Scriptura Design System project on claude.ai/design); the v0.4.2
milestone turned them into the rules below.

Two governing habits:

- **A component never invents a value.** Colour, size, radius, row height,
  elevation and typography come from a token family. If the family lacks
  what you need, extend the family in `app.css` and write down the rule.
- **The scripture column is the protagonist.** Everything else (chrome,
  panels, markers) is quieter than the text it serves.

## Colour

- `--color-bg` / `--color-bg-deep` / `--color-bg-elevated` are the three
  opaque page backgrounds. `--color-bg-surface` and `--color-bg-control`
  are opaque resting surfaces for cards and controls.
- `--color-bg-hover` is the only translucent wash, and it is for hover
  states only. Never use it as a resting background: over anything but the
  page it goes see-through.
- Text is a three-step ramp: `--color-text-primary`, `-secondary`,
  `-muted`. Muted is the floor for any text, including 12px captions.
- `--color-border` is a decorative hairline; `--color-border-control` is
  the boundary of anything interactive (3:1 against the page).
- The accent means "interactive or selected" and nothing else.
  `--color-mark` is the one attention colour (search hit, jump flash,
  lineage seed). Categorical colour comes from the `--cat-*` pool.
- Text on an accent wash (`--color-accent-subtle`, or a `color-mix` of the
  accent with transparent) is `--color-text-primary`, never the accent: the
  accent is tuned for text on a plain surface, and its own tint behind it
  takes that away. A selected state or a link on a wash also has a border,
  a weight, an underline or an icon, so nothing hangs on the text colour.
  A mark whose colour means something else (red letter, the Hebrew and
  Greek badges) keeps its hue, in a shade that holds there too, with one
  exception: red letter in the dark theme on divergence shading inside a
  hovered or selected verse, where one wash lies on another. It is 3.6:1 at
  worst there, because the first red that holds is a pink.
  `src/lib/accent-wash.test.ts` looks for every wash in the sources and
  fails when text on one is under 4.5:1 (an icon under 3:1, the exception
  under 3.5:1) in either theme with any of the six presets. An accent the
  reader picks freely is not covered, and Settings says so.

## Elevation

Three steps and no others:

| Step | Recipe | Used for |
|---|---|---|
| flat | `--color-bg`, no border, no shadow | the page |
| raised | `--color-bg-elevated` + 1px `--color-border` hairline, no shadow | panels, bars, cards, rails, the sidebar |
| floating | `--color-bg-elevated` + `--shadow-floating`; `--color-scrim` behind anything modal | popovers, menus, modals, drawers, toasts, sheets |

`--shadow-sm` and `--shadow-md` remain for the two in-between uses that
already exist (card hover lift, the divergence map). Nothing new picks them.

## Row heights and density

Every list-like surface declares exactly one row height from
`--row-h-sm` (32px), `--row-h-md` (40px) or `--row-h-lg` (48px):

| Surface | Height |
|---|---|
| Sidebar nav items, palette results, entity rows, lineage rows, settings rows | md |
| Graph link rows, topic rows | lg |
| Dense metadata rows (future: cross-reference lists in a rail) | sm |

The Settings **Density** control shifts the whole set one step
(`data-density="compact"` or `"relaxed"` on `<html>`); it does not touch the
scripture column, whose rhythm is its own leading. Devotional surfaces
(Story Mode, reading plans) opt out by redeclaring the three tokens at their
base values on their own root.

## Typography

Two scales that never move together:

- **UI scale**: `--font-size-2xs` (11px, the floor and the single legal size
  for mono metadata) through `xs`, `sm`, `md` (15px, section headings),
  `base`, `lg`, `xl`, `2xl` and `display` (page titles). The reader slider
  never touches it.
- **Scripture family**: `--scripture-size` (user-set, default 19px),
  `--scripture-leading` (1.95) and `--scripture-measure` (720px). Settings
  edits exactly these three (size, line spacing, column width) and the
  reader column reads them. Nothing else declares a scripture size.

A new text-corpus surface declares its own triple derived from the family
instead of hardcoding one, so the user's slider moves every corpus at
once. Two are pre-declared for the surfaces on the roadmap:

| Surface | Size | Leading | Measure |
|---|---|---|---|
| Interlinear (v0.5) | `--interlinear-size` = 0.85 x scripture | 1.5 | same as scripture |
| Church Fathers (v0.6, a resource read in a text pane) | `--fathers-size` = 0.95 x scripture | scripture - 0.15 | scripture - 80px |

Search results and preview cards quote scripture at UI sizes: they are UI
surfaces, not corpora.

### Hierarchy

- **Section heading** (`.section-heading`): 15px / 600, primary text, a
  hairline rule above (`.section-rule`) with generous space before, and an
  optional one-line description under (`.section-desc`). Settings sections,
  sidebar groups, rail headings, thread dividers.
- **Data label** (`.data-label`): the 11px uppercase micro-label, reserved
  for a label attached to a control or a datum (TESTAMENT, GENERATIONS, a
  book group in the picker, an entity type). It never does sectioning.
- **Card kicker** (`.card-kicker`): the 11px mono uppercase label that
  identifies a bounded card section (the Settings cards). Used only where
  the containing card already supplies the section boundary; it does not
  replace `.section-heading` on uncontained page sections.
- Components declare sizes only from the scale and weights only from
  400 / 500 / 600 / 700, which the loaded faces ship. Literal pixel sizes
  fail the type-scale test.

## Components

Primitives live in `src/lib/components/ui/`. A surface uses the primitive
rather than restyling a `<button>` or `<div>`; if the primitive cannot do
what you need, extend it.

- **Button** (`Button.svelte`): primary / secondary / ghost / danger, three
  sizes. An icon-only button must pass `label`; it becomes the aria-label
  and the tooltip, and the prop types make an unlabelled `iconOnly` a
  compile error.
- **Icon-only rule** (issue #259): every icon-only button or link, hand
  rolled or not, carries an `aria-label` (its name) and a `title` (its
  tooltip). `src/lib/a11y-icon-controls.test.ts` scans every component and
  fails on a control that has only an icon and lacks either.
- **SelectTrigger** (`SelectTrigger.svelte`): the disclosure trigger for
  pickers and popovers; it opens a chooser and always carries a chevron.
- **SegmentedControl** (`SegmentedControl.svelte`): one exclusive choice
  among a few options. Two sizes (`sm` 24px segments for inline filters,
  `md` 28px for settings and toolbars). The active segment is marked with an
  accent underline on a raised surface, never an accent fill, so the
  switcher stops being the loudest element on the page. Arrow keys move the
  choice; a `shortcut` prop cycles it from anywhere on the page.

  **Overflow rule**: up to four options render as a segmented row. At five
  or more the same control renders as a labelled dropdown with the
  shortcut shown as a hint. Callers never branch on the count; the rule is
  `segmentedPresentation()` in `segmented.ts` and it is tested.

  Multi-select chips (the translation filter on the search page) are not
  segmented controls; they stay chips.
- **Skeleton** (`Skeleton.svelte`): content that is on its way. Three
  shapes (text lines, list rows with a leading dot, one card), announced
  once as busy with what is loading; the real content replaces it in
  place so nothing jumps. Shimmer stops under reduced motion.
- **EmptyState** (`EmptyState.svelte`): nothing to show, and that is
  information rather than a fault. One sentence, at most one action
  (button or link), neutral colour only. "Nothing is tagged with this
  theme yet", "This library does not include a topical index".
- **InlineError** (`InlineError.svelte`): something went wrong, said where
  it happened. The cause in one sentence, the underlying reason in mono
  beneath, and a retry that does the specific thing again; never a bare
  failure and never a page reload. Danger colour, because this is a fault.

  **DatasetGate** (`src/lib/components/DatasetGate.svelte`, issue #244)
  applies the three to a feature that needs an enhancement dataset. It
  wraps only the block that needs the data: Skeleton while the dataset
  streams in behind the live reader, InlineError with a per-dataset retry
  when its install failed, EmptyState when the deploy does not carry it,
  the children once the receipt lands (a live query, so no reload). The
  Who's here panel, the topical search and the graph's link matrix go
  through it; the reader's cross-reference pills and entity marks re-query
  on the same signal.
- **Announcer** (`Announcer.svelte`, `announce(text)` in
  `stores/announcer.svelte.ts`): one polite live region for the whole app,
  for a change on screen that focus does not move to. New code uses it
  rather than adding a live region. Every message is read, in order, so a
  message that goes out of date within moments waits until it has settled.
  Moves through the router are already announced by SvelteKit; do not
  announce them again.

## Reader passage bar

Two zones, and a rule for what goes where:

- **Locate** (left): previous / next chapter and one book-and-chapter
  trigger that opens the passage picker (`PassagePicker.svelte`): type a
  book to filter or a reference such as `Ps 23`, arrows move the highlight,
  Enter goes, Escape closes; the chapter grid follows the highlighted book;
  the current location and its reading-time estimate sit at the top. The
  chapter-pill strip is a second presentation of the same control, shown
  only when it fits: `chapterStripMode()` in `utils/chapterStrip.ts` keeps
  pills for books of at most 25 chapters that fit the bar and folds them
  into the trigger otherwise (Psalms never gets a strip).
- **View** (right): search, the **Layers** menu, translation, scratch pad,
  split, Study Rail toggle. Display mode (Prose / Lines) is a Settings
  preference, not a bar control: it was in the bar briefly and read as
  bloat in testing.
- **Layers** (`LayersMenu.svelte`) is where every overlay the reader draws
  over the text lives: Entities (underline people, places and events; click
  to open), Red letter, Cross-references, Footnotes, Verse numbers. A new
  overlay (provenance, speaker marking, resource-driven decorations at
  v0.6, plugin decorations at v1.1) is a checkbox row here, never a new
  header icon, and it draws through the decoration grammar below.
- **Verse badges**: the cross-reference count and quotation badge sit
  inline after the verse, low contrast, click-only (no hover behaviour; a
  margin gutter was tried in #249 and rejected in testing as the wrong
  place for them). They follow the Cross-references layer, which is off by
  default for fresh profiles.
- **Footnote callouts**: a superscript lower-case letter right after the
  annotated word, quiet like a verse number and never selectable. Click
  (or Enter/Space) opens the verse's notes in a row under the verse, the
  way the quotation badge opens its row; one row per pane, no hover
  behaviour. A callout never splits a mark or a shaded span: one that
  would fall inside an entity mark or a divergence span sits just after it.
- Every icon-only control in the bar carries a `title` and an `aria-label`.

### The text from the keyboard

The scripture text of a pane is one Tab stop, however many verses, names,
callouts and badges it holds; one Tab goes in and one goes out
(`reader/textKeys.ts`, issue #515).

- **A verse is reached through its number**, which is a toggle button
  ("Verse 3", pressed when selected; "Verse 3, highlighted, has a note" when
  it carries those). The words themselves get no role: it
  would hide them from a screen reader, or nest the controls among them.
  With verse numbers hidden the button is hidden from sight only.
- **Up, Down, Home, End** move by verse; **Left, Right** move between the
  controls of one verse and the rows open under it. A new control in the
  text is `tabindex="-1"` and joins them; it is never a Tab stop of its own.
- **A name is a control only while pressing it opens something**: always for
  the Table of Nations, otherwise with the Entities layer.
- **The ring goes round the whole verse** when its number has the focus: a
  3px accent outline. It is an outline, not the shared `--focus-ring`
  shadow, because it has to follow a verse over its lines and to show in
  forced colours. Any other control in the verse has the shared ring.
- **What takes the focus away gives it back.** When what had it goes (the
  toolbar after an action, Undo after a highlight is taken off, the rail, the
  notes drawer, a verse drawn again, a split pane) it returns to the verse; a menu or the palette, closed without
  going anywhere, returns it to what opened it. Back and the trail return to
  the verse a keyboard reader left, and to the scroll place for everyone else.
- **A pointer never puts the focus in the text**, and then the arrows scroll
  as always. A number and a name are not focusable while the mouse button
  goes down on them. They must not be blurred afterwards instead: that ends
  the drag or the text selection that starts there.
- **One action, one message.** A change of the selection is said once it has
  settled. An action that ends the selection says what it did ("Verses 3 to 5
  highlighted", or its toast) in place of "Selection cleared".
- **An action is for the verses selected when it is given.** Their selection
  ends there and then, not when the write is done, so whatever the reader
  selects or opens meanwhile is left alone. A highlight names its verses, and
  also the chapter or the translation once the pane shows another; the toasts
  of a tag, a note and a highlight taken off name none. A write that fails
  says so, and the selection comes back unless the reader has moved on. The
  note editor is the exception: its selection stays until the note is
  written, because the draft goes with it, and longer if the reader has
  written on meanwhile. If the editor is gone when the write fails, a toast
  has the text and offers to try again; that saves the text and touches
  nothing else.
- **Verses that follow each other on screen are one passage.** A number the
  edition leaves out between two selected verses belongs to it (Matthew 17:20
  and 22 in the BSB are 17:20-22), and verses an edition joins count as all
  of them, so what is said, copied, highlighted, tagged and noted is the same
  passage. The number itself is never selected: whatever reads the selection
  (the count, the eraser, Edit note, the commentary) sees only verses that are
  on screen, and `passageOf` in `textKeys.ts` adds the number where a passage
  is written or named. The scratch pad quotes verse by verse.
- **A toast goes by itself**, after four seconds, or eight with an action
  such as Undo, but not while the focus or the pointer is on it; its time
  starts again when they leave. Three stay until they are used or dismissed:
  an action that failed and is offered again, the text of a note that could
  not be saved and whose editor is gone, and the Undo of Clear annotations in
  Settings, which has the only copy of everything of a kind. A newer toast
  never pushes one of these out.
- **Escape** closes one thing at a time: a menu, dialog or picker, the theme
  field, the row open under the verse, and last the selection.

### Selection toolbar

Selected verses bring up `SelectionToolbar.svelte` in the pane's text
column (`.reader-column`, the box around `.reader-content`), never over
the Study Rail: centred on the column, `--space-6` above its foot
(`--space-4` on phones, which keeps it 16px clear of the tab bar) and at
least `--space-4` in from each side. A split shows one per pane, each
acting on its own pane's selection (#473). It stacks above the text and
under the rail's menu, the passage picker, the Layers menu, the phone
sheet and dialogs. It fits by the column's width through container
queries, never by scrolling sideways on desktop: labelled where it fits,
then icons only (each action keeps its word as its accessible name, and
a `title`), then two rows, count and colours above the actions, with
`--radius-lg` in place of the pill. Phones keep the one labelled row that
scrolls sideways. The theme popover sits above it in the same column.
It is one Tab stop, the next after the text: Left, Right, Home and End move
along it. Nothing in it has a fixed id, since a split shows several.

### Decoration grammar

Where the toggle lives is the easy half. The hard half is what several
active layers do to the same run of text, and it gets harder with every
layer added. So the reader owns a finite set of semantic channels, and
every decoration, core or not, is a request for one of them:

| Channel | Carries | Occupied today by |
|---|---|---|
| Text colour | who is speaking | Red letter |
| Underline / mark | a name or term the reader can open | Entity marks |
| Background emphasis | a span singled out | Highlights (the user's), divergence shading, the search hit and jump flash (transient) |
| Inline badge | a count or pointer after the verse | Cross-reference and quotation badges |
| Structural marker | where the text is, not what it says | Verse numbers, bridged ranges, footnote callouts |

Rules:

- **One occupant per channel per span.** Two decorations that want the
  same channel on overlapping text do not stack: nothing draws a second
  underline or a second tint. Precedence on a collision is the user's own
  marks, then core layers, then resource decorations, then plugin
  decorations, and inside a tier the layer higher in the Layers menu
  wins. The loser is not drawn on that span; it is not restyled.
- **A decoration names a channel and a tone, never a style.** The
  `VerseDecoration` shape in [plugin-api.md](plugin-api.md) asks for
  `underline`, `highlight` or `emphasis` with a `tone`; those are requests
  for the underline, background and text-colour channels, and the reader
  maps them onto tokens. Badges and structural markers are not open to
  resources or plugins. No CSS crosses the boundary (D7).
- **Tones are tokens.** A decoration draws from the categorical pool
  (`--cat-*`), `--color-mark` for attention, or the channel's own token
  (`--dv-shade`, the red-letter pair). Nothing supplies a hex value.
- **One authoritative control per optional reader layer.** Layers is the
  in-reader home for toggling optional overlays; Settings may mirror a
  persistent layer preference, as it does for cross-references. Transient
  states (search hits, the jump flash, selection) and user-authored marks
  (highlights) occupy channels but are not Layers entries, and divergence
  shading is a split-view control (the split toolbar, mirrored in
  Settings), not a layer. A decoration does not imply a checkbox.
- **A decoration that fits none of the five channels is a design-system
  change first**: extend this table and write the rule, then build it.

## Study Rail

The one right-hand column a reader pane has (`StudyRail.svelte`, state in
`stores/studyRail.svelte.ts`), and a core host surface: the host owns the
column, the tab model and every tab's chrome. Three kinds of thing appear
as tabs, in the order they arrive: core tools (dictionary lookup, Who's
here, entity detail, lineage, all shipped), resource-backed content (the
commentary tab, shipped in v0.5.0, then dictionary and patristic-citation
tabs at v0.6, each a host-owned tab kind with the resource as its
selected content) and, at v1.1, panels registered by executable plugins.
Extensible content does not make a tab a "plugin panel": before v1.1
nothing on the rail executes third-party code. Nothing else may claim
the column.

- **Header**, fixed 56px: kind icon, title, optional mono qualifier
  ("Person", "Gen 10:2", "Easton's"), overflow menu (close other tabs,
  close all, hide rail and keep tabs), close (closes the active tab). At
  340px wide and narrower the kind icon is dropped so the title and
  qualifier stay whole.
- **Residency**: up to four tabs stay resident; showing a fifth evicts the
  least recently used of the others, but never the commentary, which holds
  the reader's place in a long text. There is one commentary tab to a pane,
  so another can always go. Re-showing an id updates it in place. Tabs survive
  chapter changes (the Who's here tab follows the chapter). The strip with
  count badges appears at two tabs; arrow keys move between them.
- **Per pane**: every pane has its own rail, so a split remembers which
  tab each side had. Hiding keeps tabs resident; the header toggle brings
  the last active tab back.
- **Resize**: drag the left edge, 320 to 520px, persisted as
  `studyRailWidth` in preferences.
- **Bounded by its pane**: the rail never leaves its pane's text less than
  20rem (`--rail-min-column`), so on screen it can be narrower than the
  saved width, and a drag saves only what was shown. A pane too narrow
  for that column beside the rail's 320px lays the rail over its text,
  edge to edge with its close button in reach, and the covered text leaves
  the tab order until the rail closes.
- **Empty state**: the rail open with no tabs lists what it can show and
  how to get there: Who's here (a button with the chapter's count, disabled
  when none are recorded; while they are still being installed or read, or
  could not be, it says that and stays usable), commentary (a button), word
  lookup (double-click any word), lineage (tap a Table of Nations name),
  annotations (a button). This is where discoverability for the invisible
  entry points lives.
- **Resource tabs**: a passage-contextual resource type gets one
  host-owned tab kind (commentary, dictionary entry, citations); which
  commentary or dictionary fills it is a selection inside the tab, the
  way a pane selects a translation. The host draws the header, qualifier
  and body; the resource supplies content. The commentary tab is built;
  dictionary-entry and citation tabs arrive at v0.6.0.
- **Commentary tab** (v0.5.0, #366, #537; `CommentaryPanel.svelte`, tab
  kind `commentary`): the first resource tab and the pattern for the next.
  One per pane, with the commentary's title as its qualifier ("Commentary
  Catena Aurea"); where it is reading is on its own passage bar. It shows one
  passage (one stored entry) at a time, never the whole chapter in one
  scroll, and keeps three things apart:
  - **Reading**: the passage on show. Previous, next, the outline and the
    links at the passage's foot change it.
  - **Selected**: the passages that cover the reader's verse selection.
    Derived, never stored; marked in the outline and named at the foot.
  - **Following**: whether a new selection, or a verse the reader asks
    for, moves Reading. A toggle on the bar, on by default.

  **The selection does not own the panel.** Selecting verses is also how a
  reader highlights, notes, tags and copies them, so only a newly
  selected verse moves the panel, only while Following is on, and only
  when the passage being read covers none of the new verses; it then goes
  to the first passage, in stored order, that covers one. Turning
  Following on and "Go there" first go to the reader's chapter when it is
  another; within it they apply the same rule to the whole selection:
  if the passage being read covers at least one selected verse, it stays
  (where two passages hold John 1:14, the one being read is kept), and
  the line under the bar offers no move. An entry over a chapter end is
  listed in both chapters, so a change of chapter does not drop the place:
  the new chapter's entries settle it, by the same rule, or with nothing
  selected on the chapter's first passage, and if that is the passage
  being read its scroll position stays. **The place in each chapter is
  kept** (#635), passage and scroll position, while the panel is in others:
  a cross-reference and Back, or the next chapter and back, return to the
  line, and to within about a line of it when the phone was turned, the
  rail resized or the text enlarged while the panel was away. It lives in
  the tab, so it goes with the tab and with the page.
  **Going to a verse** by the palette, the passage picker, a search result
  or a link selects nothing, but counts as selecting it does: a commentary
  opened there begins on that verse, and one on show follows. It comes
  after a selection and before a kept place. A reference followed to
  another chapter counts too; inside the chapter it does not, since the
  reader is looking something up, and neither does the browser's Back,
  which is a return. Turning Follow on goes to a selection only, not to a
  verse gone to while it was off. Clearing or narrowing the selection,
  highlighting, copying and a verse inside the passage being read move
  nothing, scroll position included. A word lookup never moves the panel:
  the reader counts the second click of a double-click, which puts the
  selection back as it was before the first, and the panel undoes that
  pair of changes, moved or not. There is no time window; a deselect,
  Clear or highlight is never taken for a lookup.
  With Following off the reader moves nothing at all; one quiet line
  under the bar says where the selection or the reader is, with "Go
  there". With Following on, the same line says when no passage covers a
  newly selected verse; that notice lasts only until the reader's next
  change. The rules are pure functions in `lib/commentary-reading.ts`;
  the place (Reading, Following, the chapter, the outline and the block
  at the top) is copied to the tab's payload, so hiding the rail or
  showing another tab comes back to it.

  **Passage bar**: one fixed row above the only scroller, never a second
  permanent row: previous, the passage's reference with its place ("3/14")
  as a button that opens the outline, next, and Follow, a labelled toggle
  (the word, no icon; `aria-pressed`, the same width on and off). At
  either end previous and next stay focusable with `aria-disabled`. When
  the reference and its count do not both fit, the count gives way first
  (its position is still spoken), and only a reference too long on its own
  ends in an ellipsis. Controls are 32px on desktop and 44px on phones. A
  control that removes itself (Go there, a foot button, the lemma toggle)
  leaves focus in the panel. Under the bar the passage reads lemma (clamped
  to two lines, with a toggle only when it overflows), excerpts, then a
  foot: the scanned-page link on the left as a link, and on the right
  another selected passage and the next passage as quiet bordered buttons,
  since they move the panel. The
  **outline** takes the passage's place: the commentary's title, the
  selector, "About this text" (byline, licence, source, the resource's own
  description with what this copy lacks, how citations are marked),
  then one row per passage (reference, the start of its lemma, its number
  of excerpts), the current row marked with `aria-current` and a row that
  covers a selected verse tagged "selected". It opens at the current row,
  in the middle of the view unless the first screen has it, with the focus
  on it. The rows are one Tab stop; the arrows, Home and End go through
  them. Escape, the reference and the current row all go back to the line
  being read, the focus on the reference. A menu, picker or palette open
  over it takes the Escape first. Choosing another commentary
  keeps the outline, and its selector, open.

  The panel names no commentary: it lists what the manifest carries
  (offline, what is installed) and shows a selector only when there is
  more than one. Its header (title, author, publisher, license, first
  source) comes from the resource descriptor. The body sits behind
  `DatasetGate`, so entries are read only once the dataset's receipt is
  present. Content is drawn by `CommentaryContent.svelte` from parser
  tokens, never as HTML. A resource that carries per-excerpt records
  gets a status line under each excerpt (citation checked and by whom,
  unverified OCR reading, or unresolved with its question) and a link to
  the scanned page; a resource without them shows neither. Citations
  stay text until they are checked.
- **Plugin contract** (v1.1.0): an executable plugin registers a panel
  through `registerPanel` ([plugin-api.md](plugin-api.md)) and it appears
  as a tab of kind `plugin` through the same `rail.show()`, rendered
  inside a container the host owns. The kind exists in `RailTabKind`
  today so nothing else can claim the column later.
- On phones the rail overlays the pane; #253 turns it into a bottom sheet.

## Phones

The contract set before the v0.9 mobile pass (#68, #72), so v0.5 surfaces
have something to follow:

- **Pane header** at 48px with 44px targets: previous, next, one
  passage trigger, Layers (icon only), translation, Study Rail. Search is
  the tab bar's; the scratch pad and split are desktop only. The trigger
  takes the room the others leave and never less than 44px, so no control
  can be laid over another and the bar never scrolls sideways (#545). It
  shows the full book name when it fits, else the short one
  (`bookShortName`: "Matt", "Ps", "1 Thess"), else only the chapter and
  the chevron; its accessible name is always the full name and the
  chapter. At 430px and narrower the translation is a 48px control with
  just the code, centred and without an arrow ("OEB (partial)" ends in an
  ellipsis); it is the same native select with the same name and title.
  A split pane's header follows the same rules. A translation download's
  progress or failure is a line of its own under the bar, never in it.
- **Study Rail as a bottom sheet**: the same primitive, above the tab bar,
  with two stops (peek and full). Peek is 45vh; in portrait it is less
  where 45vh would leave the reader text under the pane header less than
  40% of the window (landscape keeps 45vh). The scrim hides the rail and
  keeps its tabs. Header, tab strip and body are unchanged.
- **The sheet's grip** (#592) is a button named "Study rail at full
  height", at both stops: `aria-expanded` says which one it is at, and a
  name that changed as well would contradict it. A tap, Enter, Space and a
  screen reader's click are all its click, which moves the sheet to the
  other stop. A drag of 40px or more moves it up or down, and the click a
  mouse drag ends in is ignored. Anything shorter is a press if the browser
  gives it a click: always for a mouse or a pen, for a finger only when it
  hardly moved. Its focus ring goes round the bar in it, since the sheet
  clips at the grip's own edges.
- **A phone on its side** (480 to 768px wide, 480px high or less): the
  height is short and the width is not, so rows sit side by side, at both
  stops. The grip (44px wide), the rail header and the tab strip share one
  row for every tab. Beside a strip the header has up to half the row and
  drops the kind icon and the qualifier to give it to the title; a name
  too long for that ("Mother of Zebedees children" at 568px) ends in an
  ellipsis. Tabs are as tall as the row at every density, and the rings of
  the header's buttons go round their icons. The commentary's passage bar and
  reader line share the next, where the line's words take two short lines
  before they are cut and its button is never cut. Controls stay 44px and
  the order on screen is the document's. That leaves at least two complete
  lines of commentary at the default text size from 568x320 up.
- **The tab strip brings the selected tab into view**: it has no
  scrollbar, so it scrolls itself when the selection, the number of tabs
  or the window's width changes, in every layout and without animation. A
  strip scrolled by hand stays where it was put until one of those does.
- **Commentary at the peek stop** (#566): the lemma is shown at the full
  stop only, and the passage bar, rail header and Go there line keep no
  padding beyond their 44px controls. When the lemma comes or goes with the
  reader scrolled into the passage, the scroll moves by its height, so the
  line being read stays put between the stops. The sheet grows past its
  peek to keep a minimum of commentary under its fixed rows: two lines at
  the default text size but never past 45vh (only a small phone with both a
  tab strip and a reader line needs this, and Scripture keeps at least what
  the 45vh peek left), and with enlarged text (a window under 20em wide)
  72px, two lines at 150% and one at 200%. Every other state at the default
  size keeps 40% of the window for Scripture in portrait. Readable means complete lines
  of excerpt text inside the scroller, counted, never pixels of it
  (`tests/e2e/commentary-peek.mjs`).
- **Verse badges** get taller padding on touch.
- **A link that stands alone in a rail tab** (the commentary's scanned-page
  links, and the links and controls on its passage bar and at a passage's
  foot) is a 44px target with room of its own: its row grows to hold the
  box, the box takes the place of the margins around it, and no other
  text or link lies under it. Do not get the size from a negative margin.
  A box laid over its neighbours loses its lower edge to whatever follows
  it and takes taps meant for the line above. The 44px is a minimum, so a
  label that wraps at a large text size grows the box. A link inside a
  sentence stays text.
- The passage picker stacks its book and chapter columns.

## Settings

The page is a sticky section rail (168px, scroll-spied, a chip row on
phones) beside a column of raised cards, one per section
(`SettingsCard.svelte`), each opening with a `.card-kicker` header strip.
Rows (`SettingRow.svelte`) are label and hint on the left, control on the
right, 52px minimum, a hairline between; a wide control stacks under its
text. A control that is unavailable because something is missing keeps
its full contrast, loses its pointer, and says why and what to do on one
line beneath it (the red-letter row when WEB is not installed). The
reader specimen at the top of the Reader card draws from the same tokens
the reader uses, so every control shows its effect.

### Library

Library is the user-facing name; the architecture calls the same surface
the Resource Manager (D2, D12), and at v0.6.0 the two converge:
translations, commentaries, dictionaries, topical Bibles, the Church
Fathers and sideloaded `.csdata` all install, update and uninstall here.
Today's category list (Translations, Manuscripts, Lexicons, Church
Fathers) is a placeholder from the old corpus split; the descriptor's
`type` replaces it, and filtering is by type and by installed state, with
counts (the segmented-control overflow rule applies at five or more).

A resource row shows four things at rest: title, one meta line (type,
then only the facts that change what the row can do: tagged, aligned,
coverage), installed state with size, and the single action that fits the
state (Install, Update, Remove, Retry). Version, license, provenance,
delivery mode and permitted capabilities live one disclosure deeper, in
the row's detail, so a row is never a wall of metadata and every fact
still has a home. License and provenance read from the descriptor; the
credits screen (#235) reads the same fields.

## Navigation

The sidebar is data (`src/lib/nav.ts`) in three groups, and a test pins
the grouping:

| Group | Holds | Today |
|---|---|---|
| Read | the reader | Read |
| Study | tools that operate on scripture | Search, Graph, Themes, Annotations |
| System | the app about itself | What's new, Settings (later: stats, plugins) |

**Placement rule.** Placement follows how a thing behaves, not what kind
of content it is:

- Passage-contextual information, read beside the verse the reader is
  on, is a Study Rail tab: a dictionary entry, a commentary note, a
  patristic citation, Who's here.
- Independently navigable long-form text, read on its own terms, is a
  reader pane: a manuscript transcription, a Church Father, a commentary
  opened for continuous reading. Commentary is either, by reading mode,
  and a rail tab may escalate into a pane the way lineage escalates into
  the full tree. Today only the rail tab exists.
- An immersive tool with its own interaction model earns a workspace and
  a nav entry: Graph today, timeline and manuscript-explorer tools later.
  D8 lets plugins register views and panels along the same line.
- A new preference is a Settings section. Nothing is added to the sidebar
  one item at a time.

**Pane rule.** A pane is core pane shell, then pane type, then selected
resource, never resource then custom UI. `PaneState` is the unit of
reader state: a scripture pane selects a translation, a commentary pane
is the same core UI selecting Matthew Henry or Calvin, a text pane
selects a Father. A resource never brings its own chrome. At v1.1 an
executable plugin may register a further semantic pane or view through
the host API, and it does not own app chrome either.

**Collapsed state.** The rail collapses to `--sidebar-width-collapsed`
(48px) when the user folds it or a split claims the width. Group labels
hide, a hairline keeps the groups apart, and every item carries a `title`
and an `aria-label` because its text is gone.

**Phone tab bar.** Five slots, no groups: Read, Search, Graph, Themes,
Settings. Annotations is a reader mode there (the selection toolbar, the
Study Rail), not a tab.

## Resource capabilities and degradation

D14 makes a resource's rights part of its descriptor, and capabilities
are explicit there, never inferred from delivery mode. A local `.csdata`
translation can support persistent offline use, while search,
concordance, alignment, export and every other derived capability remain
descriptor-driven (YLT and OEB are local and carry no alignment).
Licensed-remote resources additionally constrain capabilities according
to provider policy. The interface treats every absent capability as
information, not as a fault:

- **Status treatments are neutral.** "Online only", "Offline: limited",
  "Search not available", "Export not available" are mono metadata (a
  `.data-label`, muted text) in the Library row detail and on the
  translation picker. They never use the danger colour, a warning icon or
  an alert. Red means something went wrong; a right the license withholds
  has not gone wrong.
- **An absent capability is absent everywhere it would appear.** A
  translation without full-text search is not listed in the search
  multi-select; Word Study says original-language alignment is not
  available for it; backup and export leave it out with one line saying
  so. No control is offered and then fails.
- **An unavailable control keeps its full contrast, loses its pointer and
  says why on one line beneath**, the rule the Settings section already
  sets for the red-letter row. The line names the reason (license,
  offline, not installed) and, where one exists, the action.
- **Offline is a state of the resource, not of the app.** A remote
  translation that cannot be reached shows the chapters it has cached and
  a neutral "not available offline" line where it has none; the rest of
  the reader is unchanged.
- The vocabulary is fixed here, before licensed translations land
  (v0.9.0), so the ESV and API.Bible rows arrive into it instead of
  inventing one.

## Radius

`--radius-xs` for text-level decoration (marks, flashes, kbd hints),
`--radius-sm` for controls, `--radius-md` for cards and fields,
`--radius-lg` for modals, `--radius-pill` for chips.
