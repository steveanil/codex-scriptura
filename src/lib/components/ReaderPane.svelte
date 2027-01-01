<script lang="ts">
    import { tick, untrack } from 'svelte';
    import EntityDetailPanel from '$lib/components/EntityDetailPanel.svelte';
    import EntityListPanel from '$lib/components/EntityListPanel.svelte';
    import LineageRail from '$lib/components/LineageRail.svelte';
    import DictDefinition from '$lib/components/DictDefinition.svelte';
    import VerseNotes from '$lib/components/VerseNotes.svelte';
    import { calloutIndex, focusCallout, footnoteKeydown, toggleFootnote, type OpenFootnote } from '$lib/utils/footnotes';
    import StudyRail from '$lib/components/StudyRail.svelte';
    import CommentaryPanel from '$lib/components/CommentaryPanel.svelte';
    import type { CommentaryPlace } from '$lib/commentary-reading';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import { RAIL_DEFAULT_WIDTH, clampRailWidth, type RailTab } from '$lib/stores/studyRail.svelte';
    import { preferences } from '$lib/stores/preferences.svelte';
    import { renderVerseHtml, getEntitiesForVerse as sharedEntitiesForVerse, parseWjRanges, formatOsisLabel, isVerseInAnnotation, verseHighlightColor, rowVerseFor, type EntityRef } from '$lib/utils/verse-render';
    import type { Divergence } from '$lib/engines/divergence';
    import type { VerseRecord, Annotation, Person, Place, BibleEvent, DictionaryEntry, CrossReference, ScratchPadVerseBlock } from '@codex-scriptura/core';
    import { bookDisplayName, parseOsisId, parseVerseNotes, translationDatasetId } from '@codex-scriptura/core';
    import { lookupDictionary, getCrossReferencesForChapter, getRelationshipsForPerson } from '@codex-scriptura/db';
    import { verseHover } from '$lib/actions/verseHover';
    import { formatVerseBlock, verseToScratchBlock } from '$lib/utils/scratchPad';
    import { worstState } from '$lib/utils/datasetState';
    import { scrollFraction, fractionToScrollTop } from '$lib/utils/splitLayout';
    import { ui } from '$lib/stores/ui.svelte';
    import type { PaneState } from '$lib/stores/splitPanes.svelte';
    import { chapterEntities, ENTITY_DATASETS } from '$lib/reader/chapterEntities';
    import type { PassageTarget } from '$lib/reader/navigation';
    import { openWordLookup, tokenAround } from '$lib/reader/wordLookup';
    import { anchorAtTop, scrollTopForAnchor, type ScrollAnchor } from '$lib/reader/scrollAnchor';
    import ReaderEmptyState from '$lib/components/ReaderEmptyState.svelte';
    import SelectionToolbar from '$lib/components/SelectionToolbar.svelte';
    import { announce } from '$lib/stores/announcer.svelte';
    import { extendTo, passageOf, selectionMessage, verseByKey, verseControls, verseName, verseOf, withRange, type Extension } from '$lib/reader/textKeys';

    type SelectedEntity =
        | { type: 'person'; data: Person }
        | { type: 'place'; data: Place }
        | { type: 'event'; data: BibleEvent };

    type HighlightColor = { name: string; id: string; value: string };

    let {
        pane,
        highlightColors,
        showVerseNumbers,
        paragraphMode = true,
        showRedLetters = true,
        showFootnotes = true,
        showRefs = true,
        showEntitiesLayer = false,
        showDivergence = true,
        divergence = null,
        linkedHoverOsis = null,
        onVerseHover,
        onDivergenceClick,
        onSaveAnnotation,
        onDeleteAnnotations,
        onOpenAnnotationSidebar,
        onNavigate,
        onScrollFraction,
        onSendToScratchPad,
    }: {
        /** The pane this component renders: location, verses, enrichment, selection, panel mode. */
        pane: PaneState;
        highlightColors: HighlightColor[];
        showVerseNumbers: boolean;
        paragraphMode?: boolean;
        showRedLetters?: boolean;
        /** Footnote callouts in the text (Layers menu); click one for the verse's notes. */
        showFootnotes?: boolean;
        /** Inline cross-reference and quotation badges (Layers menu, split toolbar). */
        showRefs?: boolean;
        /** Layers menu: underline people, places and events even with no rail tab in front. */
        showEntitiesLayer?: boolean;
        /** Gates divergence shading visually (CSS var flip, zero re-render). */
        showDivergence?: boolean;
        /** Per-verse divergence spans vs the other split panes, keyed by osisId. */
        divergence?: Map<string, Divergence> | null;
        /** Cross-pane hover link: this pane echoes the verse hovered in a sibling pane. */
        linkedHoverOsis?: string | null;
        /** Reports the hovered verse's osisId (null on leave) for cross-pane linking. */
        onVerseHover?: (osisId: string | null) => void;
        /** Click on a shaded divergent word: char span in this pane's verse text + screen anchor. */
        onDivergenceClick?: (payload: { osisId: string; verse: number; start: number; end: number; x: number; y: number }) => void;
        onSaveAnnotation: (ann: Annotation) => Promise<void>;
        onDeleteAnnotations: (ids: string[]) => Promise<void>;
        onOpenAnnotationSidebar: () => void;
        /** A passage link in this pane: move this pane there, or open it in a new split pane. */
        onNavigate?: (target: PassageTarget, inNewPane?: boolean) => void;
        /** Reports user scrolls as a 0-1 fraction of scrollable height (sync scroll, issue #24). */
        onScrollFraction?: (fraction: number) => void;
        /** Quotes the selected verses into the workspace scratch pad (issue #23). */
        onSendToScratchPad?: (blocks: ScratchPadVerseBlock[]) => void;
    } = $props();

    // Read-only views of the pane; selection and panel mode are written
    // straight to pane.selectedVerses / pane.panelMode.
    const verses = $derived(pane.verses);
    const loading = $derived(pane.loading);
    const bookId = $derived(pane.book);
    const bookName = $derived(bookDisplayName(pane.book));
    const chapter = $derived(pane.chapter);
    const translationId = $derived(pane.translation);
    const enrichment = $derived(pane.enrichment);
    const allBookAnnotations = $derived(pane.allBookAnnotations);

    // ─── Scratch pad (issue #23) ──────────────────────────────
    // Verse numbers double as drag handles: text/plain carries the quoted
    // block for arbitrary targets, the custom type carries the structured
    // payload the scratch pad registers.
    function handleVerseDragStart(e: DragEvent, verseNum: number) {
        const rec = verses.find((v) => v.verse === verseNum);
        if (!rec || !e.dataTransfer) return;
        const block = verseToScratchBlock(rec, bookId, chapter, translationId);
        e.dataTransfer.setData('application/x-codex-scriptura-verses', JSON.stringify([block]));
        e.dataTransfer.setData('text/plain', formatVerseBlock(block));
        e.dataTransfer.effectAllowed = 'copy';
    }

    // ─── Content scroll (sync scroll + persistence, issue #24) ─
    let scrollEl: HTMLDivElement | undefined = $state();
    // Armed by setScrollFraction so the scroll event a programmatic set
    // fires is not re-reported as a user scroll (feedback loop).
    let suppressScrollEvent = false;

    function handleContentScroll() {
        clearTimeout(stopTimer);
        stopTimer = setTimeout(keepStopInView, 150);
        if (suppressScrollEvent) {
            suppressScrollEvent = false;
            return;
        }
        if (!scrollEl) return;
        onScrollFraction?.(scrollFraction(scrollEl.scrollTop, scrollEl.scrollHeight, scrollEl.clientHeight));
    }

    export function getScrollFraction(): number {
        if (!scrollEl) return 0;
        return scrollFraction(scrollEl.scrollTop, scrollEl.scrollHeight, scrollEl.clientHeight);
    }

    export function setScrollFraction(fraction: number) {
        if (!scrollEl) return;
        const target = fractionToScrollTop(fraction, scrollEl.scrollHeight, scrollEl.clientHeight);
        if (Math.abs(scrollEl.scrollTop - target) < 1) return;
        suppressScrollEvent = true;
        scrollEl.scrollTop = target;
    }

    // Verse-anchored sync scroll (maths in reader/scrollAnchor).

    /** The verse at the top of the viewport, plus how far into it the viewport top sits (0-1). */
    export function getScrollAnchor(): ScrollAnchor | null {
        if (!scrollEl) return null;
        const containerTop = scrollEl.getBoundingClientRect().top;
        const els = scrollEl.querySelectorAll<HTMLElement>('.verse[data-verse]');
        function* boxes() {
            for (const el of els) {
                const r = el.getBoundingClientRect();
                yield { verse: Number(el.dataset.verse), top: r.top, bottom: r.bottom, height: r.height };
            }
        }
        return anchorAtTop(containerTop, boxes());
    }

    /** Scroll so `anchor.verse` sits at the viewport top; false if the verse isn't rendered here. */
    export function setScrollAnchor(anchor: ScrollAnchor): boolean {
        if (!scrollEl) return false;
        const el = scrollEl.querySelector<HTMLElement>(`.verse[data-verse="${anchor.verse}"]`);
        if (!el) return false;
        const c = scrollEl.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const target = scrollTopForAnchor({
            scrollTop: scrollEl.scrollTop,
            scrollHeight: scrollEl.scrollHeight,
            clientHeight: scrollEl.clientHeight,
            containerTop: c.top,
            verseTop: r.top,
            verseHeight: r.height,
            progress: anchor.progress,
        });
        if (Math.abs(scrollEl.scrollTop - target) < 1) return true;
        suppressScrollEvent = true;
        scrollEl.scrollTop = target;
        return true;
    }

    // ─── Study Rail (issue #243) ──────────────────────────────
    // Every side panel is a resident tab on the pane's rail; the panel
    // state that used to live here is the tab payload, so it survives
    // chapter changes and switching between tabs.
    type EntityPayload = { entity: SelectedEntity; dictEntry: DictionaryEntry | null; hasFamily: boolean };
    type LookupPayload = { word: string; dictEntry?: DictionaryEntry; type: 'dictionary' | 'fallback' };
    type LineagePayload = { rootId: string; sourceVerse: number };

    const rail = $derived(pane.rail);
    const activeTab = $derived(rail.open ? rail.active : null);
    /** Entity marks show with the Entities layer on, or while a Who's here or entity tab is in front. */
    const showEntities = $derived(showEntitiesLayer || activeTab?.kind === 'entities' || activeTab?.kind === 'entity');
    const lineageActiveId = $derived(activeTab?.kind === 'lineage' ? (activeTab.payload as LineagePayload).rootId : null);
    const entities = $derived(chapterEntities({
        datasets: worstState(ENTITY_DATASETS.map((id) => datasetStatus.state(id))),
        read: pane.enrichmentRead,
        found: enrichment ? enrichment.persons.length + enrichment.places.length + enrichment.events.length : 0,
        loading,
        verses: verses.length,
    }));

    // Width is a preference (320 to 520); the drag writes it live and the
    // store's debounced save persists it.
    const railWidth = $derived(clampRailWidth(preferences.value?.studyRailWidth ?? RAIL_DEFAULT_WIDTH));
    function setRailWidth(w: number) {
        preferences.update({ studyRailWidth: w });
    }

    function readEntitiesAgain(landed = false): Promise<void> {
        return pane.refreshEnrichment({ landed }).catch((err) => {
            console.warn('[reader] Could not load the chapter\'s people, places and events:', err);
        });
    }

    // People, places and events stream in after the reader is live; when
    // they land, reload the chapter's enrichment so the marks appear.
    let entityCopies: (string | undefined)[] | undefined;
    $effect(() => {
        const copies = ENTITY_DATASETS.map((id) => datasetStatus.copyOf(id));
        const before = entityCopies;
        entityCopies = copies;
        if (!before || copies.every((copy, i) => copy === before[i])) return;
        // One that was missing makes the count on show too low. An update of one that was there does not (issue #440)
        const landed = copies.some((copy, i) => copy && !before[i]);
        untrack(() => { void readEntitiesAgain(landed); });
    });

    // An update can replace the translation on screen while it is being read
    // (issue #562). Read the chapter again then, so the pane never shows an
    // old text beside searches and panes that already have the new one. A
    // move under way settles first; it may have read either copy.
    let readFrom: { translation: string; copy: string } | null = null;
    $effect(() => {
        const translation = translationId;
        const copy = datasetStatus.copyOf(translationDatasetId(translation));
        if (loading || !copy) return;
        const replaced = readFrom?.translation === translation && readFrom.copy !== copy;
        readFrom = { translation, copy };
        if (replaced) untrack(() => { void followReplacedText(); });
    });

    async function followReplacedText() {
        // At the very top the heading is in view, and there is nothing above to push the text down
        let anchor: ScrollAnchor | null = null;
        try {
            await pane.refreshText(() => {
                anchor = scrollEl && scrollEl.scrollTop > 0 ? getScrollAnchor() : null;
                tick().then(() => { if (anchor) setScrollAnchor(anchor); });
            });
        } catch (err) {
            console.warn('[reader] Could not read the updated chapter; it shows from the next move:', err);
        }
    }

    // Genealogy lands after the reader is live: a person opened before
    // then got hasFamily=false from an empty table. When the receipt
    // appears or changes, re-run the lookup for every open person tab so the
    // Family tree button shows up without closing and reopening the panel.
    let genealogyInstalled: string | undefined;
    $effect(() => {
        const installed = datasetStatus.copyOf('genealogy') ?? '';
        if (genealogyInstalled !== undefined && installed && installed !== genealogyInstalled) {
            untrack(() => {
                for (const t of rail.tabs) {
                    if (t.kind !== 'entity') continue;
                    const p = t.payload as EntityPayload;
                    if (p.entity.type !== 'person') continue;
                    const id = t.id;
                    getRelationshipsForPerson(p.entity.data.id).then((links) => {
                        if (datasetStatus.copyOf('genealogy') !== installed) return;
                        const tab = rail.tabs.find((x) => x.id === id);
                        if (tab) rail.update<EntityPayload>(id, { payload: { ...(tab.payload as EntityPayload), hasFamily: links.length > 0 } });
                    });
                }
            });
        }
        genealogyInstalled = installed;
    });

    function openEntitiesTab() {
        rail.show({ id: 'entities', kind: 'entities', title: "Who's here", qualifier: `${bookName} ${chapter}`, badge: entities.count ?? undefined });
    }

    function openCommentaryTab() {
        rail.show({ id: 'commentary', kind: 'commentary', title: 'Commentary' });
    }

    let commentaryFocusWanted = $state(false);
    /**
     * For a caller outside the rail (the command palette, issue #570), whose
     * own control is gone once it closes: open the tab, then move focus into
     * it. The panel takes the focus when it has drawn its passage bar, however
     * long that is, unless the reader has moved on by then.
     */
    export function openCommentaryAndFocus() {
        openCommentaryTab();
        commentaryFocusWanted = true;
    }
    function commentaryFocusSettled(taken: boolean) {
        commentaryFocusWanted = false;
        // No passage bar to take it, so the rail's own button does
        if (!taken) scrollEl?.closest('.reader-body')?.querySelector<HTMLElement>('.study-rail .rail-close')?.focus();
    }
    // Moving on is a press or a focus anywhere, or the commentary no longer in
    // front. A key press is not: a screen reader's own keys would count.
    $effect(() => {
        if (!commentaryFocusWanted) return;
        const drop = () => { commentaryFocusWanted = false; };
        if (activeTab?.kind !== 'commentary') return drop();
        window.addEventListener('pointerdown', drop, true);
        window.addEventListener('focusin', drop, true);
        return () => {
            window.removeEventListener('pointerdown', drop, true);
            window.removeEventListener('focusin', drop, true);
        };
    });

    // The commentary keeps its place in the tab (issue #537), and the panel
    // is its only writer. The qualifier names the commentary; where it is
    // reading is on the panel's own passage bar.
    function saveCommentaryPlace(place: CommentaryPlace) {
        rail.update<CommentaryPlace>('commentary', { payload: place });
    }
    function nameCommentary(title: string | null) {
        rail.update('commentary', { qualifier: title ?? undefined });
    }

    // The Who's here tab follows the chapter: same tab, new qualifier and
    // count. Only the chapter inputs are tracked; touching rail.tabs inside
    // a tracked read would re-run the effect on its own write.
    $effect(() => {
        const qualifier = `${bookName} ${chapter}`;
        const badge = entities.count ?? undefined;
        untrack(() => {
            if (rail.has('entities')) rail.update('entities', { qualifier, badge });
        });
    });

    function openLineage(personId: string, verseNum: number) {
        rail.show<LineagePayload>({
            id: 'lineage',
            kind: 'lineage',
            title: 'Lineage',
            qualifier: `${bookId} ${chapter}:${verseNum}`,
            payload: { rootId: personId, sourceVerse: verseNum },
        });
    }

    function rerootLineage(id: string) {
        const t = rail.tabs.find((x) => x.id === 'lineage');
        if (t) rail.update<LineagePayload>('lineage', { payload: { ...(t.payload as LineagePayload), rootId: id } });
    }

    // ─── Internal pane state ──────────────────────────────────
    let lastSelectedVerse: number | null = $state(null);

    // ─── Cross-reference state ────────────────────────────────
    /** Map of OSIS verse ID → cross-references (sorted by votes desc) for the current chapter */
    let chapterXrefs = $state<Map<string, CrossReference[]>>(new Map());
    /** Set of verse numbers whose xref row is currently expanded */
    let expandedXrefVerses = $state<Set<number>>(new Set());
    /** Set of verse numbers whose full xref list (beyond the limit) is shown */
    let fullyExpandedXrefs = $state<Set<number>>(new Set());
    /** Verse number whose quotation popover is currently open (null = none) */
    let quotationPopoverVerse = $state<number | null>(null);
    /** The one footnote row open in this pane (issue #39) */
    let openFootnote = $state<OpenFootnote | null>(null);

    /**
     * Opening or closing a row redraws that verse's HTML (the callouts carry
     * aria-expanded), which replaces the focused callout: focus the new one.
     */
    function setOpenFootnote(next: OpenFootnote | null, focus: OpenFootnote | null) {
        openFootnote = next;
        if (focus) tick().then(() => focusCallout(scrollEl, focus));
    }

    const XREF_DISPLAY_LIMIT = 5;

    function toggleXrefExpansion(verseNum: number) {
        const next = new Set(expandedXrefVerses);
        if (next.has(verseNum)) {
            next.delete(verseNum);
        } else {
            next.add(verseNum);
        }
        expandedXrefVerses = next;
    }

    function handleXrefClick(osisId: string) {
        const ref = parseOsisId(osisId);
        if (ref && onNavigate) onNavigate(ref);
    }

    // Reset pane-internal state when chapter content changes
    let prevChapterKey = '';
    $effect(() => {
        const key = `${bookId}.${chapter}`;
        if (key !== prevChapterKey) {
            prevChapterKey = key;
            lastSelectedVerse = null;
            expandedXrefVerses = new Set();
            fullyExpandedXrefs = new Set();
            quotationPopoverVerse = null;
            openFootnote = null;
            usedVerse = null;
            extension = null;
        }
    });

    // A pair is stored once and filed under both of its verses; the pill
    // points at whichever end is not this verse.
    const otherEnd = (ref: CrossReference, osisId: string) =>
        ref.sourceVerse === osisId ? ref.targetVerse : ref.sourceVerse;

    // Load cross-references for the chapter in a single batch call. The
    // installed flag is read here so the query re-runs the moment the
    // dataset lands behind a live reader (issue #244).
    $effect(() => {
        const b = bookId;
        const ch = chapter;
        if (!datasetStatus.isInstalled('cross-references')) {
            chapterXrefs = new Map();
            return;
        }
        let active = true;
        getCrossReferencesForChapter(b, ch).then(map => {
            if (active) chapterXrefs = map;
        }).catch(err => {
            console.error(`[reader] Cross-references for ${b} ${ch} failed:`, err);
            if (active) chapterXrefs = new Map();
        });
        return () => { active = false; };
    });

    // ─── Exported methods for parent orchestration ────────────
    export function flashVerse(verseNum: number | string) {
        // data-verse, not a DOM id: several panes render the same verse
        // numbers while a split is open, and duplicate ids are invalid
        // HTML (and getElementById would always hit the first pane).
        // A verse joined into an earlier record is shown on that record's row.
        const row = rowVerseFor(verses, Number(verseNum)) ?? verseNum;
        const el = (scrollEl ?? document).querySelector(`.verse[data-verse="${row}"]`) as HTMLElement | null;
        if (!el) return;
        // Whoever is reading with the keyboard goes along; for anyone else Tab reaches the text here
        const reading = !pointerLast && !!scrollEl?.contains(document.activeElement);
        usedVerse = Number(row);
        if (reading) verseControls(el)[0]?.focus({ preventScroll: true });
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('verse-flash');
        void el.offsetWidth;
        el.classList.add('verse-flash');
        el.addEventListener('animationend', () => el.classList.remove('verse-flash'), { once: true });
    }

    /** For the trail: the verse a keyboard reader is on. Not one that has been scrolled away since, where the scroll place says more. */
    export function readingVerse(): number | undefined {
        if (keyPlace?.chapter !== `${bookId}.${chapter}`) return undefined;
        const verse = verseElement(keyPlace.verse);
        return verse && inView(verse) ? keyPlace.verse : undefined;
    }

    /** Back in a chapter, at its old scroll place: the keyboard goes on at the verse it left, or else at the first on screen. */
    export function resumeAt(verse: number | undefined) {
        const at = verseElement(verse) ?? firstInView();
        if (!at) return;
        usedVerse = Number(at.dataset.verse);
        if (!pointerLast && scrollEl?.contains(document.activeElement)) focusControl(verseControls(at)[0]);
    }

    // ─── Verse highlighting derivations (shared logic in verse-render) ─
    // Highlights are translation-scoped: one made in ASV marks ASV's
    // wording and must not tint the same verse in a KJV pane. Legacy
    // highlights (no translation field) show everywhere.
    let paneAnnotations = $derived(allBookAnnotations.filter(
        a => a.type !== 'highlight' || !a.translation || a.translation === translationId
    ));
    let verseStyles = $derived.by(() => {
        const styles: Record<number, string> = {};
        for (const v of verses) {
            const color = verseHighlightColor(chapter, v.verse, paneAnnotations);
            if (color) styles[v.verse] = `background-color: ${color};`;
        }
        return styles;
    });

    let versesWithNotes = $derived(allBookAnnotations.filter(a => a.type === 'note'));

    function verseHasNote(v: number): boolean {
        return versesWithNotes.some(a => isVerseInAnnotation(chapter, v, a));
    }

    // ─── Verse selection ──────────────────────────────────────
    // Counts the second clicks of double-clicks, each of which puts the selection back as it was
    // before the first click; the commentary undoes that pair rather than following it
    let selectionReverts = $state(0);
    function toggleVerseSelection(v: number, event?: MouseEvent | KeyboardEvent) {
        emptiedByHand = true;
        extension = null;
        usedVerse = v;
        if (event?.shiftKey && lastSelectedVerse !== null) {
            pane.selectedVerses = withRange(verses, pane.selectedVerses, lastSelectedVerse, v);
        } else {
            // Counted before the selection changes, so the panel sees both in one update
            if (event && event.detail >= 2 && event.detail % 2 === 0) selectionReverts++;
            const numbers = withRange(verses, [], v, v);
            if (pane.selectedVerses.includes(v)) pane.selectedVerses = pane.selectedVerses.filter(num => !numbers.includes(num));
            else pane.selectedVerses = withRange(verses, pane.selectedVerses, v, v);
        }
        lastSelectedVerse = v;
    }

    // Said once it has settled: a held Shift+Down is one message, and the two
    // clicks of a double-click, which leave the selection as it was, are none.
    // Nor is a selection that went with a highlight, a tag or a note: that says so itself.
    let said = '';
    let emptiedByHand = false;
    function clearSelection() {
        emptiedByHand = true;
        pane.selectedVerses = [];
    }
    let keyHeld = $state(false);
    $effect(() => {
        const now = pane.selectedVerses.join();
        // Another chapter starts with nothing selected, and that is not news
        if (loading || (!now && !emptiedByHand)) said = '';
        if (now) emptiedByHand = false;
        if (loading || keyHeld || now === said) return;
        const timer = setTimeout(() => {
            said = now;
            announce(selectionMessage(pane.selectedVerses, passageOf(verses, pane.selectedVerses)));
        }, 400);
        return () => clearTimeout(timer);
    });

    // ─── The text from the keyboard (issue #515) ──────────────
    // The whole text is one Tab stop: the number of the verse last used, or
    // whichever control of a verse has the focus. The arrows do the rest.
    let usedVerse = $state<number | null>(null);
    const stopVerse = $derived(verses.some((v) => v.verse === usedVerse) ? usedVerse : verses[0]?.verse);
    let focusInsideVerse = $state(false);
    /** Which of its verse's controls had the focus, to find it again after a redraw. */
    let usedControl = { index: 0, kind: '' };
    let extension: Extension | null = null;
    /** What was used last. A pointer never moves the focus into the text, and never makes the arrows stop scrolling. */
    let pointerLast = false;
    let pointerFocus = false;
    /** The verse last reached with the keys and nothing pressed since, which is where a keyboard reader comes back to. */
    let keyPlace: { chapter: string; verse: number } | null = null;

    const controlKind = (el: Element) => (el.closest('.verse') ? el.classList[0] : 'row');
    // Set on the one number, so that a long chapter does not work it out for
    // every verse, when it is drawn and again on every arrow press.
    $effect(() => {
        void verses;
        if (loading || focusInsideVerse) return;
        const number = verseElement(stopVerse)?.querySelector<HTMLElement>('.verse-num');
        if (!number) return;
        number.tabIndex = 0;
        return () => { number.tabIndex = -1; };
    });

    const verseElement = (n: number | null | undefined) => scrollEl?.querySelector<HTMLElement>(`.verse[data-verse="${n}"]`) ?? null;

    function handleTextFocusIn(e: FocusEvent) {
        const control = e.target as HTMLElement;
        const verse = verseOf(control);
        if (!verse) return;
        pointerFocus = pointerLast;
        usedVerse = Number(verse.dataset.verse);
        keyPlace = pointerLast ? null : { chapter: `${bookId}.${chapter}`, verse: usedVerse };
        usedControl = { index: verseControls(verse).indexOf(control), kind: controlKind(control) };
        focusInsideVerse = !control.matches('.verse-num');
        if (!focusInsideVerse) verse.classList.add('in-use');
        // It is the Tab stop while it has the focus. With none at all in here,
        // Chrome makes the scroller itself one.
        if (focusInsideVerse) control.tabIndex = 0;
    }
    // Clicking a number or a name has never taken the focus, so neither can take
    // it while the button goes down. Taking the focus away again afterwards
    // would also end the drag, or the text selection, that starts there.
    function handleTextMouseDown(e: MouseEvent) {
        const control = (e.target as Element).closest('.verse-num, mark');
        if (!control?.hasAttribute('tabindex')) return;
        control.removeAttribute('tabindex');
        setTimeout(() => {
            // The click may have come first: it can have given it a new one, or made a name no control at all
            if (control.hasAttribute('tabindex') || !control.hasAttribute('role')) return;
            // What is true by now, not what it was: a second press can have followed
            const isStop = !focusInsideVerse && control === verseElement(stopVerse)?.querySelector('.verse-num');
            control.setAttribute('tabindex', isStop ? '0' : '-1');
        });
    }
    function handleTextFocusOut(e: FocusEvent) {
        const control = e.target as HTMLElement;
        if (control.matches('.verse-num')) return verseOf(control)?.classList.remove('in-use');
        control.tabIndex = -1;
        focusInsideVerse = false;
    }

    function handleTextKeys(e: KeyboardEvent) {
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || pointerFocus || !scrollEl) return;
        const control = e.target as HTMLElement;
        const from = verseOf(control);
        if (!from) return;
        const step = e.key === 'ArrowUp' || e.key === 'ArrowDown';
        // Scrolled away from the verse that has the focus: carry on from what is on screen
        const to = step && !e.shiftKey && !inView(from) ? firstInView() : verseByKey(scrollEl, from, e.key);
        if (to) {
            e.preventDefault();
            if (e.shiftKey) {
                const v = Number(to.dataset.verse);
                keyHeld = true;
                extension = extendTo(verses, v, Number(from.dataset.verse), lastSelectedVerse, pane.selectedVerses, extension);
                pane.selectedVerses = extension.selected;
                lastSelectedVerse = v;
            }
            focusControl(verseControls(to)[0]);
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            const controls = verseControls(from);
            const next = controls[controls.indexOf(control) + (e.key === 'ArrowRight' ? 1 : -1)];
            if (!next) return;
            e.preventDefault();
            focusControl(next);
        } else if ((e.key === 'Enter' || e.key === ' ') && control.matches('.verse-num, mark')) {
            // The badges and the footnote letters answer these themselves
            e.preventDefault();
            if (e.repeat) return;
            if (control.matches('mark')) return control.click();
            toggleVerseSelection(Number(from.dataset.verse), e);
            focusControl(control);
        }
    }

    async function focusControl(control: HTMLElement | undefined) {
        control?.focus({ preventScroll: true });
        // The first selected verse brings up the toolbar, which covers the foot of the text
        await tick();
        if (control && document.activeElement === control) scrollToControl(control);
    }

    /** Added under the chapter's last verse, which the toolbar would otherwise lie over with no way to scroll it clear. */
    let endRoom = $state(0);
    $effect(() => { if (pane.selectedVerses.length === 0) endRoom = 0; });

    /** Bring a control into view, the whole verse for a number: clear of the toolbar, and no further than needed. */
    async function scrollToControl(control: HTMLElement) {
        if (!scrollEl) return;
        const box = scrollEl.getBoundingClientRect();
        const dock = scrollEl.parentElement?.querySelector('.selection-dock')?.getBoundingClientRect();
        const at = (control.matches('.verse-num') ? control.closest('.verse')! : control).getBoundingClientRect();
        const room = 8;
        const top = box.top + room;
        const bottom = (dock ? Math.min(dock.top, box.bottom) : box.bottom) - room;
        const by = at.top < top || at.height > bottom - top ? at.top - top : Math.max(0, at.bottom - bottom);
        const left = scrollEl.scrollHeight - scrollEl.clientHeight - scrollEl.scrollTop;
        if (dock && by > left) {
            endRoom += Math.ceil(by - left);
            await tick();
        }
        scrollEl.scrollTop += by;
    }

    function inView(verse: Element): boolean {
        if (!scrollEl) return false;
        const box = scrollEl.getBoundingClientRect();
        const at = verse.getBoundingClientRect();
        return at.bottom >= box.top && at.top <= box.bottom;
    }
    /** The first verse that starts on screen, or the one that fills it. */
    function firstInView(): HTMLElement | null {
        const seen = [...(scrollEl?.querySelectorAll<HTMLElement>('.verse[data-verse]') ?? [])].filter(inView);
        const top = scrollEl?.getBoundingClientRect().top ?? 0;
        return seen.find((v) => v.getBoundingClientRect().top >= top) ?? seen[0] ?? null;
    }

    // Tab into the text lands on a verse that is on screen, not back where the
    // focus last was. A selected verse keeps it: that is where the work is.
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    function keepStopInView() {
        const stop = verseElement(stopVerse);
        if (!stop || inView(stop) || scrollEl?.contains(document.activeElement) || pane.selectedVerses.includes(stopVerse!)) return;
        const first = firstInView();
        if (first) usedVerse = Number(first.dataset.verse);
    }
    $effect(() => () => clearTimeout(stopTimer));

    // Escape: an open row under the verse in use first, then the selection.
    // Every menu, dialog and picker closes itself on Escape, some of them from
    // a window listener of their own that has run by the time ours does, so
    // whether one is open is looked up before any of them.
    let escapeTaken = false;
    function handleWindowKeysFirst(e: KeyboardEvent) {
        pointerLast = false;
        if (e.key === 'Escape') escapeTaken = ui.annotationSidebarOpen || !!document.querySelector('[role="dialog"], [role="menu"]');
    }
    function handleWindowKeys(e: KeyboardEvent) {
        if (e.key !== 'Escape' || e.defaultPrevented || escapeTaken) return;
        const column = scrollEl?.parentElement;
        const at = document.activeElement;
        const onPage = !at || at === document.body;
        if (!column || !(onPage || column.contains(at)) || getComputedStyle(column).visibility === 'hidden') return;
        const verse = !onPage && verseOf(at);
        if (verse && closeRows(verse, at)) return;
        if (pane.selectedVerses.length > 0) clearSelection();
    }
    function closeRows(verse: HTMLElement, at: Element): boolean {
        const v = Number(verse.dataset.verse);
        if (!expandedXrefVerses.has(v) && quotationPopoverVerse !== v) return false;
        if (!at.closest('.verse')) verse.querySelector<HTMLElement>(at.closest('.quotation-row') ? '.quotation-badge' : '.xref-indicator')?.focus();
        if (expandedXrefVerses.has(v)) toggleXrefExpansion(v);
        if (quotationPopoverVerse === v) quotationPopoverVerse = null;
        return true;
    }

    // What has the focus can be taken off the page under the reader: the
    // toolbar after Clear or a highlight, the rail when it closes, a name when
    // its verse is drawn again, the whole text when a link moves the pane. The
    // browser then drops the focus to the page; put it back in the text, where
    // it was. Watched only while something in this pane has the focus.
    let held: { el: HTMLElement; inRail: boolean; tab: string | undefined } | null = null;
    let watcher: MutationObserver | undefined;
    const paneBody = () => scrollEl?.closest<HTMLElement>('.reader-body') ?? null;

    function followFocus(e: FocusEvent) {
        const body = paneBody();
        const el = e.target as HTMLElement;
        watcher?.disconnect();
        held = null;
        // A button that got it from a click gives it back to the page, not to the text
        if (pointerLast || !body?.contains(el) || document.activeElement !== el) return;
        held = { el, inRail: !!el.closest('.study-rail'), tab: activeTab?.id };
        watcher ??= new MutationObserver(restoreFocus);
        watcher.observe(body, { childList: true, subtree: true });
    }
    function restoreFocus() {
        // A chapter on its way: wait for its text
        if (!held || held.el.isConnected || loading) return;
        const { inRail, tab } = held;
        held = null;
        watcher?.disconnect();
        // Not every browser sends a focusout for an element it removes
        focusInsideVerse = false;
        const railBody = inRail && paneBody()?.querySelector<HTMLElement>(':scope > .study-rail .rail-body');
        if (!railBody) return returnToText();
        // A panel that redraws itself looks after its own focus, and so does the
        // commentary once it is there. Any other panel that took its place gets it.
        const lost = !document.activeElement || document.activeElement === document.body;
        if (tab !== activeTab?.id && !commentaryFocusWanted && !pointerLast && lost) focusRailContent(railBody);
    }
    $effect(() => () => watcher?.disconnect());

    /** Give the focus back to the control that last had it in the text, if nothing else has taken it. */
    export function returnToText() {
        if (pointerLast || (notesFromKeys && ui.annotationSidebarOpen)) return;
        if (document.activeElement && document.activeElement !== document.body) return;
        const column = scrollEl?.parentElement;
        if (!column) return;
        if (getComputedStyle(column).visibility === 'hidden') {
            const body = paneBody()?.querySelector<HTMLElement>(':scope > .study-rail .rail-body');
            if (body) focusRailContent(body);
            return;
        }
        const verse = verseElement(stopVerse);
        if (!verse) return;
        const controls = verseControls(verse);
        const same = controls[usedControl.index];
        focusControl(same && controlKind(same) === usedControl.kind ? same : controls[0]);
    }

    // The notes drawer is not part of the pane. Opened from this pane's toolbar
    // with the keyboard it gets the focus, and its closing gives it back.
    let notesFromKeys = $state(false);
    function openNotes() {
        notesFromKeys = !pointerLast;
        onOpenAnnotationSidebar();
    }
    $effect(() => {
        if (!notesFromKeys) return;
        const open = ui.annotationSidebarOpen;
        // Saving a note clears the selection, and the editor that had the focus goes with it
        void pane.selectedVerses;
        tick().then(() => {
            if (!open) {
                notesFromKeys = false;
                returnToText();
                return;
            }
            const drawer = document.querySelector<HTMLElement>('.annotation-sidebar');
            if (!drawer || drawer.contains(document.activeElement)) return;
            (drawer.querySelector<HTMLElement>('.note-editor textarea') ?? drawer.querySelector<HTMLElement>('.close-btn'))?.focus();
        });
    });

    // A name is a control only while pressing it opens something. The verse's
    // HTML carries that as it stands when it is drawn, and turning the layer on
    // or off changes the names on the page: drawing the text again would drop
    // the word a double-click has selected.
    $effect(() => {
        const open = showEntities;
        for (const name of scrollEl?.querySelectorAll<HTMLElement>('mark.entity:not(.lineage)') ?? []) {
            if (open) {
                name.setAttribute('role', 'button');
                name.tabIndex = -1;
            } else {
                // Pressing it closed the tab that made it a control: its verse takes the focus on
                if (name === document.activeElement) verseControls(verseOf(name)!)[0]?.focus({ preventScroll: true });
                name.removeAttribute('role');
                name.removeAttribute('tabindex');
            }
        }
    });

    // ─── Entity tabs ──────────────────────────────────────────
    function chapterVerseNumsFor(entity: SelectedEntity): number[] {
        const prefix = `${bookId}.${chapter}.`;
        return entity.data.verseRefs
            .filter(r => r.startsWith(prefix))
            .map(r => parseOsisId(r)?.verse)
            .filter((n): n is number => n !== undefined)
            .sort((a, b) => a - b);
    }

    const KIND_LABEL = { person: 'Person', place: 'Place', event: 'Event' } as const;

    async function selectEntity(type: 'person' | 'place' | 'event', data: Person | Place | BibleEvent) {
        const id = `entity:${data.id}`;
        // Clicking the entity whose tab is already in front closes it
        if (activeTab?.id === id) {
            rail.close(id);
            return;
        }
        if (rail.has(id)) {
            rail.activate(id);
            return;
        }
        const entity = { type, data } as SelectedEntity;
        rail.show<EntityPayload>({ id, kind: 'entity', title: data.name, qualifier: KIND_LABEL[type], payload: { entity, dictEntry: null, hasFamily: false } });
        const patch = (part: Partial<EntityPayload>) => {
            const t = rail.tabs.find((x) => x.id === id);
            if (t) rail.update<EntityPayload>(id, { payload: { ...(t.payload as EntityPayload), ...part } });
        };
        // Only offer the Family tree button when the person is actually in
        // the genealogy graph (God and many minor figures are not). An answer
        // from a copy replaced meanwhile is dropped: the update asks again
        if (type === 'person') {
            const copy = datasetStatus.copyOf('genealogy');
            getRelationshipsForPerson(data.id).then((links) => { if (datasetStatus.copyOf('genealogy') === copy) patch({ hasFamily: links.length > 0 }); });
        }
        if (!data.description) {
            const entry = await lookupDictionary(data.name);
            patch({ dictEntry: entry ?? null });
        }
    }

    function handleEntityMarkClick(id: string, type: 'person' | 'place' | 'event', name: string) {
        if (!enrichment) return;
        const data =
            type === 'person' ? enrichment.persons.find(p => p.id === id) :
            type === 'place'  ? enrichment.places.find(p => p.id === id) :
                                enrichment.events.find(e => e.id === id);
        if (data) selectEntity(type, data);
    }

    function handleEntityListSelected(payload: { id: string; type: 'person' | 'place' | 'event'; name: string }) {
        handleEntityMarkClick(payload.id, payload.type, payload.name);
    }

    function scrollToVerse(verseNum: number) {
        flashVerse(verseNum);
    }

    // ─── Inline entity highlighting (shared logic in verse-render) ─
    function getEntitiesForVerse(verse: VerseRecord): EntityRef[] {
        return sharedEntitiesForVerse(verse, enrichment, bookId);
    }

    function buildVerseHtml(verse: VerseRecord, entities: EntityRef[], wjRanges: number[][] | undefined, openNote: number | null): string {
        return renderVerseHtml(
            verse.text,
            entities,
            wjRanges,
            {
                redLetters: showRedLetters,
                lineageActiveId,
                footnotes: showFootnotes ? parseVerseNotes(verse.notes) : undefined,
                footnoteVerse: verse.verse,
                openFootnote: openNote,
                openNames: untrack(() => showEntities),
            },
            divergence?.get(verse.osisId)?.spans[translationId]
        );
    }

    // ─── Word double-click lookup ───────────────────────────
    async function lookupWord(word: string, token?: string) {
        await openWordLookup(word, token, enrichment, lookupDictionary, selectEntity, (tab) => rail.show<LookupPayload>(tab));
    }

    function handleWordDoubleClick(e: MouseEvent) {
        e.preventDefault();
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) return;
        const word = selection.toString().trim();
        if (!word || word.includes(' ')) return;
        lookupWord(word, selectedToken(e.currentTarget as Element, selection));
    }

    // Set when the first click of a sequence was on a name that opens a rail tab
    // (a lineage, or an entity while that layer is on). The rail reflows the
    // text, so the rest of that double-click would land on some other word or
    // control; it is swallowed anywhere in the pane.
    let railNameClick = false;

    function swallowRestOfNameClick(e: MouseEvent) {
        if (e.detail <= 1) {
            railNameClick = false;
        } else if (railNameClick) {
            e.stopPropagation();
            e.preventDefault();
        }
    }

    function swallowRestOfNameDoubleClick(e: MouseEvent) {
        if (!railNameClick) return;
        e.stopPropagation();
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
    }

    // On the pane root, which holds both the text and the rail, in the capture
    // phase so they run before anything under the pointer
    $effect(() => {
        const root = scrollEl?.closest<HTMLElement>('.reader-body');
        if (!root) return;
        root.addEventListener('click', swallowRestOfNameClick, true);
        root.addEventListener('dblclick', swallowRestOfNameDoubleClick, true);
        return () => {
            root.removeEventListener('click', swallowRestOfNameClick, true);
            root.removeEventListener('dblclick', swallowRestOfNameDoubleClick, true);
        };
    });

    // A pane too narrow for text and rail lays the rail over the text and hides
    // the text (StudyRail's container query). Hiding it drops the focus it held
    // to the page, so give that focus to the rail now covering the text.
    function keepFocusInPane(e: FocusEvent) {
        if (e.relatedTarget) return;
        const column = e.currentTarget as HTMLElement;
        if (getComputedStyle(column).visibility !== 'hidden') return;
        if (document.activeElement && document.activeElement !== document.body) return;
        const body = column.parentElement?.querySelector<HTMLElement>(':scope > .study-rail .rail-body');
        if (body) focusRailContent(body);
    }

    // The panel's own scroller takes it, so the keys that scroll still scroll.
    // It is focusable only while it holds this focus: made permanent, a click
    // in the text would focus it and the keys would start from there instead.
    function focusRailContent(body: HTMLElement) {
        let target = body;
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const el = n as HTMLElement;
            if (el.clientHeight > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
                target = el;
                break;
            }
        }
        const added = !target.hasAttribute('tabindex');
        if (added) target.setAttribute('tabindex', '-1');
        target.dataset.railFocus = '';
        target.addEventListener('blur', () => {
            if (added) target.removeAttribute('tabindex');
            delete target.dataset.railFocus;
        }, { once: true });
        target.focus({ preventScroll: true });
    }

    // The dash-joined word the selection sits in: a double-click on "Beth"
    // selects only that much of "Beth–el". Undefined when it cannot be measured.
    function selectedToken(verseEl: Element, selection: Selection): string | undefined {
        try {
            const range = selection.getRangeAt(0);
            if (!verseEl.contains(range.startContainer) || !verseEl.contains(range.endContainer)) return undefined;
            const upTo = (node: Node, offset: number) => {
                const r = document.createRange();
                r.setStart(verseEl, 0);
                r.setEnd(node, offset);
                return r.toString().length;
            };
            return tokenAround(verseEl.textContent ?? '', upTo(range.startContainer, range.startOffset), upTo(range.endContainer, range.endOffset));
        } catch {
            return undefined;
        }
    }
</script>

<svelte:window
    onkeydowncapture={handleWindowKeysFirst}
    onkeydown={handleWindowKeys}
    onkeyup={() => { keyHeld = false; }}
    onblur={() => { keyHeld = false; }}
/>
<svelte:document onpointerdowncapture={() => { pointerLast = true; keyPlace = null; }} onfocusin={followFocus} />

<!-- Main Body: verse text + entity panel -->
<div class="reader-body">
    <!-- The text column: .reader-content scrolls, this box does not, so the selection toolbar can sit on it -->
    <div class="reader-column" onfocusout={keepFocusInPane}>
    <div class="reader-content" bind:this={scrollEl} onscroll={handleContentScroll}>
        {#if loading}
            <div class="reader-loading">
                <div class="loading-shimmer"></div>
                <div class="loading-shimmer short"></div>
                <div class="loading-shimmer"></div>
            </div>
        {:else if verses.length === 0}
            <ReaderEmptyState {pane} />
        {:else}
            <article class="scripture-text" class:show-entities={showEntities}>
                <h1 class="chapter-heading">{bookName} {chapter}</h1>
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div class="verse-flow" class:verse-per-line={!paragraphMode} class:hide-verse-numbers={!showVerseNumbers} class:dv-off={!showDivergence}
                    style:padding-bottom={endRoom ? `${endRoom}px` : undefined}
                    onkeydown={handleTextKeys} onmousedown={handleTextMouseDown} onfocusin={handleTextFocusIn} onfocusout={handleTextFocusOut}>
                    {#each verses as verse}
                        {@const verseRefs = chapterXrefs.get(verse.osisId)}
                        {@const refCount = verseRefs?.length ?? 0}
                        {@const isExpanded = expandedXrefVerses.has(verse.verse)}
                        {@const quotationRefs = verseRefs?.filter(r => r.type === 'quotation' && r.sourceVerse === verse.osisId) ?? []}
                        {@const isQuotationOpen = quotationPopoverVerse === verse.verse}
                        <!-- Derived per verse, so a toggle redraws only the verses whose open note changed -->
                        {@const openNote = openFootnote?.osisId === verse.osisId ? openFootnote.index : null}
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <span
                            class="verse"
                            class:selected={pane.selectedVerses.includes(verse.verse)}
                            class:linked-hover={linkedHoverOsis === verse.osisId}
                            data-verse={verse.verse}
                            data-osis={verse.osisId}
                            data-translation={translationId}
                            style={verseStyles[verse.verse] || ''}
                            onmouseenter={onVerseHover ? () => onVerseHover(verse.osisId) : undefined}
                            onmouseleave={onVerseHover ? () => onVerseHover(null) : undefined}
                            ondblclick={handleWordDoubleClick}
                            onkeydown={(e) => {
                                const next = footnoteKeydown(e, openFootnote, verse.osisId);
                                if (next === undefined) return;
                                const from = calloutIndex(e.target);
                                setOpenFootnote(next, from === null ? null : { osisId: verse.osisId, index: from });
                            }}
                            onclick={(e) => {
                                // A footnote callout opens the verse's notes, nothing else
                                const note = calloutIndex(e.target);
                                if (note !== null) {
                                    setOpenFootnote(toggleFootnote(openFootnote, verse.osisId, note), { osisId: verse.osisId, index: note });
                                    return;
                                }
                                const mark = (e.target as Element).closest('mark.entity');
                                // Lineage names are tappable even while plainly reading
                                if (mark && mark.classList.contains('lineage')) {
                                    railNameClick = true;
                                    openLineage(mark.getAttribute('data-entity-id') ?? '', verse.verse);
                                    announce(`Lineage of ${mark.textContent} opened in the study rail`);
                                    return;
                                }
                                if (mark && showEntities) {
                                    railNameClick = true;
                                    const front = activeTab;
                                    handleEntityMarkClick(
                                        mark.getAttribute('data-entity-id') ?? '',
                                        mark.getAttribute('data-entity-type') as 'person' | 'place' | 'event',
                                        mark.getAttribute('data-entity-name') ?? ''
                                    );
                                    // Pressing the name whose tab is in front closes the tab
                                    if (front && !rail.has(front.id)) announce(`${front.title} closed`);
                                    else if (activeTab && activeTab !== front) announce(`${activeTab.title} opened in the study rail`);
                                    return;
                                }
                                // A shaded divergent word opens the comparison popover
                                const dv = (e.target as Element).closest('.dv');
                                if (dv && onDivergenceClick) {
                                    const rect = dv.getBoundingClientRect();
                                    onDivergenceClick({
                                        osisId: verse.osisId,
                                        verse: verse.verse,
                                        start: Number(dv.getAttribute('data-dv-start')),
                                        end: Number(dv.getAttribute('data-dv-end')),
                                        x: rect.left + rect.width / 2,
                                        y: rect.bottom,
                                    });
                                    return;
                                }
                                // Don't toggle verse selection when clicking xref or quotation elements
                                if ((e.target as Element).closest('.verse-badges, .xref-row, .quotation-row')) return;
                                toggleVerseSelection(verse.verse, e);
                            }}
                        >
                            <!-- The verse's control for the keyboard and for a screen reader. The
                                 text beside it has no role: one would hide its words or nest
                                 the controls in it. A <sup> with the role, like the badges
                                 below: Firefox drags a <button> by part of it only (Mozilla
                                 bug 568313), and this is a drag handle. -->
                            <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role -->
                            <sup
                                class="verse-num"
                                class:has-note={verseHasNote(verse.verse)}
                                role="button"
                                tabindex="-1"
                                aria-pressed={pane.selectedVerses.includes(verse.verse)}
                                aria-label={verseName(verse, { highlighted: !!verseStyles[verse.verse], note: verseHasNote(verse.verse) })}
                                draggable="true"
                                ondragstart={(e) => handleVerseDragStart(e, verse.verse)}
                            >{verse.verseEnd ? `${verse.verse}–${verse.verseEnd}` : verse.verse}</sup>
                            <!-- The badges are plain inline spans (role=button) with the
                                 icons as CSS masks, not <button>/<svg>: those are atomic
                                 inlines, which always get a line-break opportunity before
                                 them, so a full last line wrapped the tiny indicator alone
                                 onto its own line. Inline text follows character break rules,
                                 and the leading word joiner (U+2060) glues the badges to the
                                 verse's final word. No whitespace before them for the same
                                 reason. Click opens the row; there is no hover behaviour. -->
                            {@html buildVerseHtml(verse, getEntitiesForVerse(verse), parseWjRanges(verse.wj), openNote)}{#if showRefs && (refCount > 0 || quotationRefs.length > 0)}<span class="verse-badges">{'\u2060'}{#if refCount > 0}<span
                                    class="xref-indicator"
                                    class:xref-active={isExpanded}
                                    role="button"
                                    tabindex="-1"
                                    aria-expanded={isExpanded}
                                    aria-label="{refCount} cross-reference{refCount === 1 ? '' : 's'} for verse {verse.verse}"
                                    title="{refCount} cross-reference{refCount === 1 ? '' : 's'}"
                                    onclick={(e) => { e.stopPropagation(); toggleXrefExpansion(verse.verse); }}
                                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleXrefExpansion(verse.verse); } }}
                                ><span class="xref-icon"></span><span class="xref-count">{refCount}</span></span>{/if}{#if quotationRefs.length > 0}<span
                                    class="quotation-badge"
                                    class:quotation-active={isQuotationOpen}
                                    role="button"
                                    tabindex="-1"
                                    aria-expanded={isQuotationOpen}
                                    aria-label="Verse {verse.verse} quotes earlier scripture ({quotationRefs.length} source{quotationRefs.length === 1 ? '' : 's'})"
                                    title="Quotes earlier scripture ({quotationRefs.length} source{quotationRefs.length === 1 ? '' : 's'})"
                                    onclick={(e) => { e.stopPropagation(); quotationPopoverVerse = isQuotationOpen ? null : verse.verse; }}
                                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); quotationPopoverVerse = isQuotationOpen ? null : verse.verse; } }}
                                ><span class="quotation-icon"></span>{#if quotationRefs.length > 1}<span class="quotation-count">{quotationRefs.length}</span>{/if}</span>{/if}</span>{/if}
                        </span>
                        {#if showRefs && isExpanded && verseRefs}
                            {@const showAll = fullyExpandedXrefs.has(verse.verse)}
                            {@const displayRefs = showAll ? verseRefs : verseRefs.slice(0, XREF_DISPLAY_LIMIT)}
                            <div class="xref-row">
                                <span class="xref-label">Cross-refs</span>
                                <div class="xref-pills">
                                    {#each displayRefs as ref (ref.id)}
                                        {@const other = otherEnd(ref, verse.osisId)}
                                        <button
                                            class="xref-pill"
                                            tabindex="-1"
                                            use:verseHover={{ osisId: other, translationId }}
                                            onclick={() => handleXrefClick(other)}
                                        >{formatOsisLabel(other)}</button>
                                    {/each}
                                    {#if refCount > XREF_DISPLAY_LIMIT && !showAll}
                                        <button class="xref-more-btn" tabindex="-1" onclick={() => { const s = new Set(fullyExpandedXrefs); s.add(verse.verse); fullyExpandedXrefs = s; }}>+{refCount - XREF_DISPLAY_LIMIT} more</button>
                                    {:else if refCount > XREF_DISPLAY_LIMIT && showAll}
                                        <button class="xref-more-btn" tabindex="-1" onclick={() => { const s = new Set(fullyExpandedXrefs); s.delete(verse.verse); fullyExpandedXrefs = s; }}>show fewer</button>
                                    {/if}
                                </div>
                                <a class="xref-graph-link" tabindex="-1" href="/graph?verse={verse.osisId}" title="View in graph" aria-label="View verse {verse.verse} in the graph">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                        <circle cx="6" cy="6" r="3" /><circle cx="18" cy="18" r="3" /><circle cx="18" cy="6" r="3" />
                                        <path d="M8.5 8.5l7 7" /><path d="M8.5 6h7" />
                                    </svg>
                                </a>
                            </div>
                        {/if}
                        {#if showRefs && isQuotationOpen && quotationRefs.length > 0}
                            <div class="quotation-row">
                                <span class="quotation-row-label">Quotes</span>
                                <div class="quotation-pills">
                                    {#each quotationRefs as ref (ref.id)}
                                        <span class="quotation-entry">
                                            <button
                                                class="quotation-pill"
                                                tabindex="-1"
                                                use:verseHover={{ osisId: ref.targetVerse, translationId }}
                                                onclick={() => { handleXrefClick(ref.targetVerse); quotationPopoverVerse = null; }}
                                            >{formatOsisLabel(ref.targetVerse)}</button>
                                            {#if onNavigate}
                                                <button
                                                    class="quotation-split-btn"
                                                    tabindex="-1"
                                                    title="Open in split pane"
                                                    aria-label="Open in split pane"
                                                    onclick={(e) => {
                                                        e.stopPropagation();
                                                        const quoted = parseOsisId(ref.targetVerse);
                                                        if (quoted) onNavigate!({ book: quoted.book, chapter: quoted.chapter }, true);
                                                        quotationPopoverVerse = null;
                                                    }}
                                                >
                                                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                                        <rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="18" rx="1"/>
                                                    </svg>
                                                </button>
                                            {/if}
                                        </span>
                                    {/each}
                                </div>
                            </div>
                        {/if}
                        {#if showFootnotes && openFootnote?.osisId === verse.osisId}
                            {@const open = openFootnote}
                            <VerseNotes
                                notes={parseVerseNotes(verse.notes)}
                                active={open.index}
                                onNavigate={(osisId) => { openFootnote = null; handleXrefClick(osisId); }}
                                onClose={() => setOpenFootnote(null, open)}
                            />
                        {/if}
                        {' '}
                    {/each}
                </div>
            </article>
        {/if}
    </div>
    <SelectionToolbar
        {pane}
        {highlightColors}
        {paneAnnotations}
        {onSaveAnnotation}
        {onDeleteAnnotations}
        onOpenAnnotationSidebar={openNotes}
        onClear={clearSelection}
        {onSendToScratchPad}
    />
    </div>

    <!-- Study Rail (issue #243): the one right-hand column this pane has -->
    {#if rail.open}
        <StudyRail
            {rail}
            width={railWidth}
            onResize={setRailWidth}
            {entities}
            onOpenEntities={openEntitiesTab}
            onOpenAnnotations={onOpenAnnotationSidebar}
            onOpenCommentary={() => (pointerLast ? openCommentaryTab() : openCommentaryAndFocus())}
        >
            {#snippet content(tab: RailTab)}
                {#if tab.kind === 'entities'}
                    <EntityListPanel
                        persons={enrichment?.persons ?? []}
                        places={enrichment?.places ?? []}
                        events={enrichment?.events ?? []}
                        {entities}
                        onRetry={readEntitiesAgain}
                        onEntitySelected={handleEntityListSelected}
                    />
                {:else if tab.kind === 'entity'}
                    {@const p = tab.payload as EntityPayload}
                    {@const inChapter = chapterVerseNumsFor(p.entity)}
                    <EntityDetailPanel
                        entity={p.entity}
                        {bookId}
                        {chapter}
                        chapterVerseNums={inChapter}
                        dictEntry={p.dictEntry}
                        {translationId}
                        hasFamilyLinks={p.hasFamily}
                        onScrollToVerse={scrollToVerse}
                        onGenealogyRequested={(id) => ui.openGenealogyTree(id)}
                        onNavigateToRef={(book, chapter, verse) => onNavigate?.({ book, chapter, verse })}
                    />
                {:else if tab.kind === 'lookup'}
                    {@const p = tab.payload as LookupPayload}
                    <div class="word-lookup-panel">
                        {#if p.type === 'dictionary' && p.dictEntry}
                            <div class="dict-definition">
                                <span class="dict-term">{p.dictEntry.term}</span>
                                <DictDefinition
                                    definition={p.dictEntry.definition}
                                    {translationId}
                                    onNavigate={(book, chapter, verse) => onNavigate?.({ book, chapter, verse })}
                                />
                            </div>
                        {:else}
                            <p class="fallback-text">No definition found for this word.</p>
                        {/if}
                        <a class="search-link" href="/search?q={encodeURIComponent(p.word)}">
                            Search "{p.word}" in Bible &rarr;
                        </a>
                    </div>
                {:else if tab.kind === 'commentary'}
                    <CommentaryPanel
                        {bookId}
                        {chapter}
                        selectedVerses={pane.selectedVerses}
                        {selectionReverts}
                        readerSettled={!pane.loading}
                        saved={tab.payload as CommentaryPlace | undefined}
                        onSave={saveCommentaryPlace}
                        onResource={nameCommentary}
                        focusWanted={commentaryFocusWanted}
                        onFocusSettled={commentaryFocusSettled}
                    />
                {:else if tab.kind === 'lineage'}
                    {@const p = tab.payload as LineagePayload}
                    <LineageRail rootId={p.rootId} onReroot={rerootLineage} />
                {:else}
                    <p class="fallback-text rail-plugin-placeholder">This panel comes from a plugin and has nothing to show yet.</p>
                {/if}
            {/snippet}
        </StudyRail>
    {/if}
</div>

<style>
    /* ─── Reader Body (flex row) ─────────────────────── */
    .reader-body {
        display: flex;
        flex: 1;
        overflow: hidden;
        /* The rail overlays this box on phones */
        position: relative;
        /* The Study Rail sizes itself against this box, its pane */
        container: reader-body / inline-size;
    }

    .reader-column {
        flex: 1;
        min-width: 0;
        display: flex;
        position: relative;
    }

    /* ─── Scripture Content ─────────────────────────── */
    .reader-content {
        flex: 1;
        overflow-y: auto;
        padding: var(--space-8) var(--space-6);
        display: flex;
        justify-content: center;
    }

    .scripture-text {
        position: relative;
        max-width: var(--scripture-measure);
        width: 100%;
    }

    .chapter-heading {
        font-family: var(--font-scripture);
        font-size: var(--font-size-display);
        font-weight: 600;
        color: var(--color-text-primary);
        margin-bottom: var(--space-8);
        letter-spacing: -0.01em;
    }

    .verse-flow {
        font-family: var(--font-scripture);
        font-size: var(--scripture-size);
        line-height: var(--scripture-leading);
        color: var(--color-text-primary);
        /* Divergence shading rides a custom property so the toolbar
           toggle flips it with zero re-render */
        --dv-shade: color-mix(in srgb, var(--color-accent) 16%, transparent);
    }
    .verse-flow.dv-off {
        --dv-shade: transparent;
    }
    .verse-flow :global(.dv) {
        background: var(--dv-shade);
        border-radius: var(--radius-xs);
    }
    /* Shaded words are clickable (comparison popover) - hint on hover */
    .verse-flow :global(.dv):hover {
        text-decoration: underline dotted;
        text-underline-offset: 3px;
    }

    .verse {
        transition: background var(--transition-fast);
        border-radius: var(--radius-xs);
        padding: 1px 2px;
        cursor: pointer;
        /* What the verse's own marks are written in when they stand out: the
           accent, but not on a tint of itself */
        --mark-ink: var(--color-accent);
    }
    .verse:hover {
        background: var(--color-accent-subtle);
        --mark-ink: var(--color-text-primary);
    }
    /* Cross-pane hover link: the sibling pane's hovered verse, echoed
       here so the eye can match verses across differently-wrapped panes */
    .verse.linked-hover {
        background: var(--color-accent-subtle);
        --mark-ink: var(--color-text-primary);
    }
    .verse.selected {
        background: var(--color-accent-subtle) !important;
        --mark-ink: var(--color-text-primary);
        outline: 2px solid color-mix(in srgb, var(--color-accent) 40%, transparent);
        outline-offset: 1px;
        border-radius: var(--radius-xs);
    }

    /* The verse in use from the keyboard. The focus is on its number, the ring
       goes round the whole verse: an outline, which follows a verse over its
       lines and is still drawn in forced colours. Full accent and wider than a
       selected verse's, so a verse that is both shows both. */
    .verse:global(.in-use) {
        outline: 3px solid var(--color-accent);
        outline-offset: 2px;
    }
    .verse-num:focus-visible {
        box-shadow: none;
    }
    /* A name can carry a shadow of its own, and the ring is one */
    .verse-flow :global(mark.entity:focus-visible) {
        box-shadow: var(--focus-ring);
    }
    @media (forced-colors: active) {
        .verse:global(.in-use) {
            outline-color: Highlight;
        }
        /* A <mark> gets a forced text colour of its own, meant for the
           background we take off it: black on black in a dark theme */
        .verse-flow :global(mark) {
            color: CanvasText;
        }
        /* Shadows are not drawn here */
        .verse-flow :global([tabindex]:focus-visible:not(.verse-num)) {
            outline: 2px solid Highlight;
        }
    }

    .verse-flow.verse-per-line .verse {
        display: block;
        margin-bottom: 0;
    }
    .verse-flow.verse-per-line .xref-row,
    .verse-flow.verse-per-line .quotation-row,
    .verse-flow.verse-per-line :global(.verse-notes) {
        margin-bottom: var(--space-2);
    }

    /* ─── Red Letter (Words of Jesus) ──────────────── */
    .verse-flow :global(.wj) {
        color: var(--color-red-letter);
    }

    :global([data-theme="dark"]) .verse-flow :global(.wj) {
        color: var(--color-red-letter-dark);
    }

    /* Out of sight, but still how the keyboard and a screen reader reach the verse */
    .hide-verse-numbers .verse-num {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }

    .verse-num {
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 600;
        color: var(--color-verse-number);
        margin-right: 2px;
        vertical-align: super;
        line-height: 1;
        user-select: none;
    }
    /* Footnote callouts (issue #39): structural markers like verse numbers */
    .verse-flow :global(.fn-call) {
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-style: normal;
        font-weight: 600;
        color: var(--color-verse-number);
        vertical-align: super;
        line-height: 1;
        margin-left: 1px;
        cursor: pointer;
        user-select: none;
        border-radius: var(--radius-xs);
    }
    /* Two callouts at one point read as "a b", not as the two-letter "ab" */
    .verse-flow :global(.fn-call + .fn-call) {
        margin-left: 0.25em;
    }
    .verse-flow :global(.fn-call:hover) {
        color: var(--mark-ink);
    }

    .verse-num.has-note {
        color: var(--mark-ink);
        text-decoration: underline;
        text-decoration-thickness: 2px;
        text-underline-offset: 2px;
    }

    /* ─── Cross-reference expanded row ──────────────── */
    .xref-row {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        padding: var(--space-1) 0 var(--space-1) 20px;
        animation: xrefSlideIn 0.15s ease-out;
    }
    @keyframes xrefSlideIn {
        from { opacity: 0; transform: translateY(-4px); }
        to   { opacity: 1; transform: translateY(0); }
    }
    .xref-label {
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: var(--color-text-muted);
        white-space: nowrap;
        flex-shrink: 0;
    }
    .xref-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        align-items: center;
    }
    .xref-pill {
        background: none;
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-pill);
        padding: 1px 8px;
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        color: var(--color-accent);
        cursor: pointer;
        white-space: nowrap;
        transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
    }
    .xref-pill:hover {
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-on-accent, #fff);
    }
    .xref-more-btn {
        background: none;
        border: none;
        cursor: pointer;
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        color: var(--color-text-muted);
        white-space: nowrap;
        padding: 1px 4px;
        border-radius: var(--radius-sm);
        transition: color var(--transition-fast), background var(--transition-fast);
    }
    .xref-more-btn:hover {
        color: var(--color-text-primary);
        text-decoration: underline;
        background: var(--color-accent-subtle);
    }
    .xref-graph-link {
        display: inline-flex;
        align-items: center;
        padding: 3px;
        color: var(--color-text-muted);
        border-radius: var(--radius-sm);
        transition: color var(--transition-fast), background var(--transition-fast);
        margin-left: auto;
        flex-shrink: 0;
    }
    .xref-graph-link:hover {
        color: var(--color-accent);
        background: var(--color-accent-subtle);
    }

    /* ─── Cross-reference indicator ─────────────────── */
    /* Everything here must stay display: inline (no inline-flex/-block,
       no <svg>): atomic inlines get a line-break opportunity before them
       even with no space, which stranded the badge alone on its own line
       whenever the verse's last line was full. Icons are CSS masks so the
       badge is pure inline text for line-breaking purposes. */
    .verse-badges {
        white-space: nowrap;
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-weight: 600;
        line-height: 1;
        vertical-align: super;
    }
    .xref-indicator {
        cursor: pointer;
        padding: 0 2px;
        color: var(--color-text-muted);
        opacity: 0.55;
        transition: opacity var(--transition-fast), color var(--transition-fast);
    }
    .xref-indicator:hover,
    .xref-indicator.xref-active {
        opacity: 1;
        color: var(--mark-ink);
    }
    .xref-indicator:focus-visible,
    .quotation-badge:focus-visible {
        opacity: 1;
        border-radius: var(--radius-xs);
    }
    .xref-icon {
        padding: 0 5px;
        margin-right: 1px;
        background-color: currentColor;
        -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'/%3E%3Cpolyline points='15 3 21 3 21 9'/%3E%3Cline x1='10' y1='14' x2='21' y2='3'/%3E%3C/svg%3E") center / 10px 10px no-repeat;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'/%3E%3Cpolyline points='15 3 21 3 21 9'/%3E%3Cline x1='10' y1='14' x2='21' y2='3'/%3E%3C/svg%3E") center / 10px 10px no-repeat;
    }
    .xref-count {
        font-size: var(--font-size-2xs);
    }
    /* Touch: a taller tap target without changing the inline layout */
    @media (pointer: coarse) {
        .xref-indicator,
        .quotation-badge {
            padding: 6px 4px;
            opacity: 0.8;
        }
    }

    /* ─── Quotation badge (inline indicator) ────────── */
    /* Inline like .xref-indicator, and for the same wrapping reason */
    .quotation-badge {
        cursor: pointer;
        padding: 0 2px;
        color: #b45309;
        opacity: 0.7;
        transition: opacity var(--transition-fast), color var(--transition-fast);
    }
    :global([data-theme="dark"]) .quotation-badge {
        color: #d97706;
    }
    .quotation-badge:hover,
    .quotation-badge.quotation-active {
        opacity: 1;
    }
    .quotation-icon {
        padding: 0 5px;
        margin-right: 1px;
        background-color: currentColor;
        -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='black'%3E%3Cpath d='M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z'/%3E%3Cpath d='M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z'/%3E%3C/svg%3E") center / 10px 10px no-repeat;
        mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='black'%3E%3Cpath d='M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z'/%3E%3Cpath d='M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z'/%3E%3C/svg%3E") center / 10px 10px no-repeat;
    }
    .quotation-count {
        font-size: var(--font-size-2xs);
    }

    /* ─── Quotation expanded row ────────────────────── */
    .quotation-row {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        padding: var(--space-1) 0 var(--space-1) 20px;
        animation: xrefSlideIn 0.15s ease-out;
    }
    .quotation-row-label {
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: #b45309;
        white-space: nowrap;
        flex-shrink: 0;
    }
    :global([data-theme="dark"]) .quotation-row-label {
        color: #d97706;
    }
    .quotation-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        align-items: center;
    }
    .quotation-entry {
        display: inline-flex;
        align-items: center;
        gap: 2px;
    }
    .quotation-pill {
        background: none;
        border: 1px solid #d97706;
        border-radius: var(--radius-pill);
        padding: 1px 8px;
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        color: #b45309;
        cursor: pointer;
        white-space: nowrap;
        transition: background var(--transition-fast), border-color var(--transition-fast), color var(--transition-fast);
    }
    :global([data-theme="dark"]) .quotation-pill {
        color: #d97706;
        border-color: #92400e;
    }
    .quotation-pill:hover {
        background: #b45309;
        border-color: #b45309;
        color: #fff;
    }
    :global([data-theme="dark"]) .quotation-pill:hover {
        background: #d97706;
        border-color: #d97706;
        color: #000;
    }
    .quotation-split-btn {
        display: inline-flex;
        align-items: center;
        background: none;
        border: none;
        cursor: pointer;
        padding: 2px;
        color: var(--color-text-muted);
        border-radius: var(--radius-sm);
        transition: color var(--transition-fast), background var(--transition-fast);
    }
    .quotation-split-btn:hover {
        color: #b45309;
        background: rgba(180, 83, 9, 0.1);
    }
    :global([data-theme="dark"]) .quotation-split-btn:hover {
        color: #d97706;
        background: rgba(217, 119, 6, 0.15);
    }

    /* ─── Loading State ─────────────────────────────── */
    .reader-loading {
        max-width: var(--scripture-measure);
        width: 100%;
        display: flex;
        flex-direction: column;
        gap: var(--space-4);
        padding-top: var(--space-8);
    }
    .loading-shimmer {
        height: 18px;
        background: linear-gradient(90deg, var(--color-bg-surface) 25%, var(--color-bg-hover) 50%, var(--color-bg-surface) 75%);
        background-size: 200% 100%;
        animation: shimmer 1.5s infinite;
        border-radius: var(--radius-sm);
        width: 100%;
    }
    .loading-shimmer.short { width: 60%; }
    @keyframes shimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
    }

    /* ─── Word Lookup Panel ────────────────────────── */
    .word-lookup-panel {
        padding: var(--space-4);
        display: flex;
        flex-direction: column;
        gap: var(--space-4);
    }

    .dict-definition {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        font-size: var(--font-size-sm);
    }

    .dict-term {
        font-size: var(--font-size-sm);
        font-weight: 700;
        color: var(--color-accent);
        text-transform: capitalize;
    }

    .fallback-text {
        color: var(--color-text-muted);
        font-size: var(--font-size-sm);
    }
    .rail-plugin-placeholder {
        padding: var(--space-4);
    }

    .search-link {
        display: inline-flex;
        align-items: center;
        gap: var(--space-1);
        color: var(--color-text-primary);
        font-size: var(--font-size-sm);
        font-weight: 500;
        text-decoration: none;
        padding: var(--space-2) var(--space-3);
        background: var(--color-accent-subtle);
        border-radius: var(--radius-sm);
        transition: all var(--transition-fast);
    }
    .search-link:hover {
        background: var(--color-accent);
        color: var(--color-on-accent, #fff);
    }

    /* ─── Mobile ────────────────────────────────────── */
    @media (max-width: 768px) {
        .reader-content {
            padding: var(--space-4) var(--space-4);
        }
    }
</style>
