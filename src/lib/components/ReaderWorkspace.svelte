<script lang="ts">
    import { onMount, onDestroy, tick, untrack } from 'svelte';
    import { afterNavigate, onNavigate } from '$app/navigation';
    import { page } from '$app/state';
    import AnnotationSidebar from '$lib/components/AnnotationSidebar.svelte';
    import PassagePicker from '$lib/components/PassagePicker.svelte';
    import LayersMenu, { type LayerItem } from '$lib/components/LayersMenu.svelte';
    import DivergenceMap from '$lib/components/DivergenceMap.svelte';
    import DivergencePopover, { type DivergenceClickTarget } from '$lib/components/DivergencePopover.svelte';
    import PaneHeader from '$lib/components/PaneHeader.svelte';
    import ReaderPane from '$lib/components/ReaderPane.svelte';
    import ScratchPad from '$lib/components/ScratchPad.svelte';
    import SplitToolbar from '$lib/components/SplitToolbar.svelte';
    import VersePreviewCard from '$lib/components/VersePreviewCard.svelte';
    import SelectTrigger from '$lib/components/ui/SelectTrigger.svelte';
    import PassageLabel from '$lib/components/PassageLabel.svelte';
    import ChapterPills from '$lib/components/ChapterPills.svelte';
    import TranslationSelect from '$lib/components/TranslationSelect.svelte';
    import { chapterStripMode } from '$lib/utils/chapterStrip';
    import { saveAnnotation, saveAnnotations } from '@codex-scriptura/db';
    import { toast } from '$lib/stores/toast.svelte';
    import { announce } from '$lib/stores/announcer.svelte';
    import { translationLibrary, requestPaneTranslation } from '$lib/stores/translationLibrary.svelte';
    import { resolveActiveTranslation, DEFAULT_TRANSLATION } from '$lib/utils/activeTranslation';
    import { pickSplitTranslation } from '$lib/utils/translationSelection';
    import { bookDisplayName, parseOsisId } from '@codex-scriptura/core';
    import type { Translation, Annotation } from '@codex-scriptura/core';
    import { withAlpha } from '$lib/utils/color';
    import { formatOsisLabel } from '$lib/utils/verse-render';
    import { passageOf } from '$lib/reader/textKeys';
    import { preferences } from '$lib/stores/preferences.svelte';
    import { ui } from '$lib/stores/ui.svelte';
    import { navHistory, type NavEntry } from '$lib/stores/navHistory.svelte';
    import { PaneState, type PaneLocation, persistSplitPanes, restoreSplitLayout } from '$lib/stores/splitPanes.svelte';
    import { modeForNavigation, targetFromUrl, type NavigationIntent, type PassageTarget } from '$lib/reader/navigation';
    import { readerOpening } from '$lib/reader/opening';
    import { notesForSelection, notesForAnchors } from '$lib/annotations/create';
    import { deleteWithUndo } from '$lib/annotations/remove.svelte';
    import { scratchPad } from '$lib/stores/scratchPad.svelte';
    import { normalizeWeights, savedScrollApplies, startDividerDrag } from '$lib/utils/splitLayout';
    import { buildChapterRows, computeChapterDivergence, chapterDivergenceKey, type Divergence } from '$lib/engines/divergence';

    // ─── Pane state ───────────────────────────────────────────
    // Every pane, including the primary, is a PaneState (known-issues
    // #14 - the primary pane used to duplicate all of PaneState's
    // navigation logic with workspace-local $state, and the copies had
    // diverged). Workspace-only concerns - nav history, preferences, the
    // URL, split-layout persistence - hang off the navigation hooks.
    const pane0 = new PaneState();
    pane0.onBeforeNavigate = () => visitCurrent();
    pane0.onAfterNavigate = () => {
        visitCurrent();
        persistSettings();
    };
    pane0.onLoadError = () => {
        routerNamed = null;
        toast.show('That passage could not be loaded');
    };
    pane0.onArrive = (moved) => {
        const named = routerNamed;
        routerNamed = null;
        // Said already: nothing is left to say, of this move or of one just before it
        if (named?.book === pane0.book && named.chapter === pane0.chapter) stopTelling(pane0);
        else if (moved || named) tellArrival(pane0);
    };

    // Installed translations only - what panes can actually render. The
    // pickers list nothing else; downloads live in Settings > Translations.
    let translations = $derived(
        translationLibrary.catalog.filter((t) => translationLibrary.isInstalled(t.id))
    );
    // Picker status line: a download started in Settings keeps running in
    // the shared store, so its progress or failure still shows here.
    let libraryNote = $derived.by(() => {
        for (const t of translationLibrary.catalog) {
            const s = translationLibrary.state(t.id);
            if (s.downloading) return `Downloading ${t.abbreviation}… ${Math.round((s.progress ?? 0) * 100)}%`;
            if (s.error) return `${t.abbreviation} download failed - check your connection`;
        }
        return null;
    });

    // Pane component reference for imperative calls (e.g. flashVerse)
    let paneRef: ReturnType<typeof ReaderPane> | undefined = $state();

    // extraPanes holds the state for panes 1 and 2.
    let extraPanes = $state<PaneState[]>([]);
    let extraPaneRefs = $state<(ReturnType<typeof ReaderPane> | undefined)[]>([]);

    // Which pane the annotation sidebar is bound to (issue #180): 0 = the
    // primary pane, n = extraPanes[n - 1]. Set by whichever pane's toolbar
    // opened the sidebar, so notes read and save against that pane's
    // book/chapter/selection instead of always pane 0's.
    let annotationPaneIndex = $state(0);
    let annotationPane = $derived(annotationPaneIndex === 0 ? pane0 : extraPanes[annotationPaneIndex - 1] ?? pane0);

    function openAnnotationSidebarFor(paneIdx: number) {
        annotationPaneIndex = paneIdx;
        ui.annotationSidebarOpen = true;
    }

    // ─── Split view state (issue #24) ─────────────────────────
    let showRefs = $state(false);
    let showDivergence = $state(true);
    let mapOpen = $state(false);
    // Layers menu (issue #246): the Entities layer underlines people, places
    // and events even with no rail tab in front. Persisted with the other
    // reader toggles in kv.splitPanes.
    let showEntities = $state(false);

    let syncScroll = $state(false);
    // Flex weight per pane (pane 0 first); divider drags trade weight
    // between neighbours.
    let paneWeights = $state<number[]>([1]);
    let dividerDragging = $state(false);
    let panesRowEl: HTMLDivElement | undefined = $state();
    // Per-pane scroll as a 0-1 fraction of scrollable height - plain
    // array, only read for syncing and persistence.
    let paneScrolls: number[] = [0];
    let scrollPersistTimer: ReturnType<typeof setTimeout> | null = null;

    let windowWidth = $state(1280);
    const MIN_PANE_WIDTH = 280;
    /** Room check: another pane may not squeeze any pane under 280px (52px = icon rail). */
    let canAddPane = $derived(extraPanes.length < 2 && (windowWidth - 52) / (extraPanes.length + 2) >= MIN_PANE_WIDTH);

    // The reader claims the sidebar's width while a split is open - the
    // shell collapses to its icon rail and restores on exit.
    $effect(() => {
        ui.splitRail = extraPanes.length > 0;
    });

    function paneCount(): number {
        return 1 + extraPanes.length;
    }

    function paneRefAt(i: number): ReturnType<typeof ReaderPane> | undefined {
        return i === 0 ? paneRef : extraPaneRefs[i - 1];
    }

    function setPaneRef(i: number, ref: ReturnType<typeof ReaderPane> | null | undefined) {
        if (i === 0) paneRef = ref ?? undefined;
        else extraPaneRefs[i - 1] = ref ?? undefined;
    }

    // The palette's "Open commentary" goes through pane 0's own rail menu
    // path. Pane 0 is the pane the address and saved location describe.
    let handledCommentaryRequest = ui.commentaryRequest;
    $effect(() => {
        if (ui.commentaryRequest > handledCommentaryRequest) {
            handledCommentaryRequest = ui.commentaryRequest;
            untrack(() => paneRefAt(0)?.openCommentaryAndFocus());
        }
    });

    /** Flash a verse in the primary pane. */
    function flashLead(verse: number | string) {
        paneRef?.flashVerse(verse as number);
    }

    /** Flash a verse in a pane once its chapter has rendered (the passage pickers). */
    function flashIn(pane: PaneState, verse: number) {
        const { book, chapter } = pane;
        pane.goneTo(verse);
        requestAnimationFrame(() => {
            // Rechecked in the frame: the pane may have closed, shifted or moved on since.
            if (pane.loading || pane.book !== book || pane.chapter !== chapter) return;
            const extra = extraPanes.indexOf(pane);
            if (pane === pane0) paneRefAt(0)?.flashVerse(verse);
            else if (extra >= 0) paneRefAt(extra + 1)?.flashVerse(verse);
        });
    }

    function leadScrollEl(): Element | null {
        // With a split open several .reader-content elements exist;
        // querySelector returns the first, which is pane 0's in DOM order.
        return document.querySelector('.reader-content');
    }

    // ─── Derived values ───────────────────────────────────────
    let showVerseNumbers = $derived(preferences.value?.reader.showVerseNumbers ?? true);
    let paragraphMode = $derived(preferences.value?.reader.paragraphMode ?? true);
    let showRedLetters = $derived(preferences.value?.reader.showRedLetters ?? true);
    let showFootnotes = $derived(preferences.value?.reader.showFootnotes ?? true);

    // ─── Passage bar (issue #246) ─────────────────────────────
    // Locate zone: prev/next and one book-and-chapter trigger; the pill
    // strip is a second presentation of the same control, shown only when
    // it fits. View zone: Layers, translation, split, rail. Display mode
    // (Prose / Lines) is a Settings preference, not a bar control.
    let centerWidth = $state(0);
    const stripMode = $derived(chapterStripMode(pane0.availableChapters.length, centerWidth));

    const layers = $derived<LayerItem[]>([
        { id: 'entities', label: 'Entities', hint: 'Underline people, places and events; click one to open it', checked: showEntities },
        { id: 'redletter', label: 'Red letter', hint: 'Words of Jesus (WEB)', checked: showRedLetters },
        { id: 'refs', label: 'Cross-references', hint: 'Count badge after each verse; click it for the linked passages', checked: showRefs },
        { id: 'footnotes', label: 'Footnotes', hint: 'Translator notes: a letter after the word, click it to read the note', checked: showFootnotes },
        { id: 'versenums', label: 'Verse numbers', checked: showVerseNumbers },
    ]);
    function toggleLayer(id: string, checked: boolean) {
        const prefs = preferences.value;
        if (id === 'entities') { showEntities = checked; persistSplitLayout(); }
        else if (id === 'refs') { showRefs = checked; persistSplitLayout(); }
        else if (id === 'redletter' && prefs) preferences.update({ reader: { ...prefs.reader, showRedLetters: checked } });
        else if (id === 'footnotes' && prefs) preferences.update({ reader: { ...prefs.reader, showFootnotes: checked } });
        else if (id === 'versenums' && prefs) preferences.update({ reader: { ...prefs.reader, showVerseNumbers: checked } });
    }

    let readingTimeMinutes = $derived.by(() => {
        if (pane0.verses.length === 0) return 0;
        const totalWords = pane0.verses.reduce((sum, v) => sum + v.text.split(/\s+/).length, 0);
        const wpm = preferences.value?.readingSpeed ?? 200;
        return Math.max(1, Math.round(totalWords / wpm));
    });

    let highlightColors = $derived(
        (preferences.value?.highlightPresets ?? []).map(p => ({
            name: p.name,
            id: p.id,
            value: withAlpha(p.color, 0.4),
        }))
    );

    // ─── Navigation history helpers ─────────────────────────────
    function getReaderScrollTop(): number {
        const el = leadScrollEl();
        return el ? el.scrollTop : 0;
    }

    /**
     * Record current location in the breadcrumb trail. A passage still
     * loading is not a visit; callers are unaffected, since the before hook
     * runs before its move starts loading and the after calls once it lands.
     */
    function visitCurrent() {
        if (pane0.loading) return;
        navHistory.visit({
            book: pane0.book,
            chapter: pane0.chapter,
            scrollTop: getReaderScrollTop(),
            verseId: paneRefAt(0)?.readingVerse(),
        });
    }

    // The chapter on screen is plain text in the trail. The crumb that was
    // pressed to get there stays a button until focus leaves it: turned into
    // text at once, it would drop the focus to the page (issue #557).
    let pressedCrumb = $state<string | null>(null);

    /** Breadcrumb click: records both ends like a move and brings the URL and saved location along. */
    async function jumpToHistoryEntry(entry: NavEntry) {
        if (entry.book === pane0.book && entry.chapter === pane0.chapter) return;
        visitCurrent();
        if (!(await pane0.goTo({ book: entry.book, chapter: entry.chapter }, { silent: true }))) return;
        // Record the destination as visited so backStack knows where we are
        visitCurrent();
        persistSettings();
        requestAnimationFrame(() => {
            if (!stillShows(0, pane0, entry.book, entry.chapter)) return;
            const scrollEl = leadScrollEl();
            if (scrollEl) scrollEl.scrollTop = entry.scrollTop;
            paneRefAt(0)?.resumeAt(entry.verseId);
        });
    }

    // ─── Persistence ──────────────────────────────────────────
    // True while pane 0 shows a boot-time stand-in for a persisted
    // translation that was not installed. The stand-in is not the user's
    // choice, so it is never written back as the preference; a picker
    // switch is, and clears the flag.
    let translationFellBack = false;

    function persistSettings() {
        // A move that finishes after the reader is gone must not write onto the page now showing
        if (destroyed) return;
        // A chapter with no verses is never the last location: a bare /read
        // would reopen on nothing.
        preferences.update({
            ...(translationFellBack ? {} : { activeTranslation: pane0.translation }),
            ...(pane0.verses.length > 0 ? { lastBook: pane0.book, lastChapter: pane0.chapter } : {}),
        });
        syncAddress();
        persistSplitLayout();
    }

    /** Point the address at pane 0's chapter so a refresh or a shared link opens what is shown. */
    function syncAddress() {
        if (destroyed) return;
        const url = new URL(window.location.href);
        if (url.searchParams.get('book') !== pane0.book || url.searchParams.get('chapter') !== pane0.chapter.toString()) {
            url.searchParams.set('book', pane0.book);
            url.searchParams.set('chapter', pane0.chapter.toString());
            // The anchor named a verse of the chapter the address had (issue #530)
            if (url.hash.startsWith('#verse-')) url.hash = '';
            history.replaceState(history.state, '', url.toString());
        }
    }

    // ─── Split pane helpers ───────────────────────────────────

    function persistSplitLayout() {
        persistSplitPanes({
            locations: [pane0.toLocation(), ...extraPanes.map((p) => p.toLocation())],
            // $state proxies must never reach IndexedDB (DataCloneError,
            // known-issues #35) - snapshot/copy the arrays.
            weights: $state.snapshot(paneWeights),
            syncScroll,
            scrolls: [...paneScrolls],
            showRefs,
            showDivergence,
            mapOpen,
            showEntities,
        });
    }

    /** Debounced layout persist for scroll positions - IndexedDB must not be hit per scroll frame. */
    function schedulePersistScrolls() {
        if (scrollPersistTimer) clearTimeout(scrollPersistTimer);
        scrollPersistTimer = setTimeout(() => {
            scrollPersistTimer = null;
            persistSplitLayout();
        }, 400);
    }

    function createExtraPane(loc: Partial<PaneLocation>): PaneState {
        const pane = new PaneState(loc);
        // Persist every navigation. Previously an extra pane's navigation
        // was only saved when an unrelated layout action happened to fire
        // persistSplitLayout - a translation/chapter switch was lost on
        // reload (known-issues #14).
        pane.onAfterNavigate = () => persistSplitLayout();
        pane.onLoadError = () => toast.show('That passage could not be loaded');
        pane.onArrive = (moved) => { if (moved) tellArrival(pane); };
        return pane;
    }

    async function addPaneAtLocation(book: string, chapter: number, translation?: string) {
        if (extraPanes.length >= 2) return; // max 3 panes total
        const pane = createExtraPane({ book, chapter, translation: translation ?? pane0.translation });
        extraPanes = [...extraPanes, pane];
        extraPaneRefs = [...extraPaneRefs, undefined];
        paneWeights = normalizeWeights($state.snapshot(paneWeights), paneCount());
        paneScrolls = [...paneScrolls, 0];
        await pane.load();
        persistSplitLayout();
    }

    /**
     * Translation for a new pane (issue #404): one that has the book first,
     * one no pane shows second, the source pane's third. Null only when no
     * installed translation has the book - then the pane is not opened.
     */
    async function pickPaneTranslation(book: string, opts: { preferredId?: string | null; inUse: string[]; sourceId: string }): Promise<string | null> {
        const id = pickSplitTranslation(book, await translationLibrary.installedCoverage(), opts);
        if (!id) toast.show(`No installed translation has ${bookDisplayName(book)}`);
        return id;
    }

    async function addPane() {
        if (!canAddPane) return;
        // A new pane opens the same passage in another translation - the
        // main reason to split. It stays independently navigable after.
        const translation = await pickPaneTranslation(pane0.book, {
            preferredId: preferences.value?.activeTranslation,
            inUse: [pane0.translation, ...extraPanes.map((p) => p.translation)],
            sourceId: pane0.translation,
        });
        if (!translation) return;
        // The third pane takes the button that added it away
        const hadFocus = hasFocus();
        await addPaneAtLocation(pane0.book, pane0.chapter, translation);
        await tick();
        if (hadFocus) paneRefAt(extraPanes.length)?.returnToText();
    }

    const hasFocus = () => !!document.activeElement && document.activeElement !== document.body;
    /** What had the focus can go with a pane: the text beside it takes it on. Nothing moves when it was not lost. */
    async function keepFocusBeside(i: number) {
        if (!hasFocus()) return;
        await tick();
        paneRefAt(i)?.returnToText();
    }

    /** The solo picker: the user's choice, so the switch may be written back as the preference. */
    async function choosePane0Translation(id: string) {
        const wasFallback = translationFellBack;
        translationFellBack = false;
        await requestPaneTranslation(pane0, id);
        if (pane0.translation !== id) translationFellBack = wasFallback;
    }

    function removePane(idx: number) {
        keepFocusBeside(idx);
        extraPanes[idx]?.dispose();
        extraPanes = extraPanes.filter((_, i) => i !== idx);
        extraPaneRefs = extraPaneRefs.filter((_, i) => i !== idx);
        // Survivors keep their proportions but are rescaled to fill the row -
        // a lone pane left at its dragged weight would render short of it
        paneWeights = normalizeWeights(
            $state.snapshot(paneWeights).filter((_, i) => i !== idx + 1),
            paneCount()
        );
        paneScrolls = paneScrolls.filter((_, i) => i !== idx + 1);
        // Keep the annotation sidebar bound to the same pane across the shift
        if (annotationPaneIndex === idx + 1) annotationPaneIndex = 0;
        else if (annotationPaneIndex > idx + 1) annotationPaneIndex -= 1;
        persistSplitLayout();
    }

    function closeAllExtraPanes() {
        keepFocusBeside(0);
        for (const pane of extraPanes) pane.dispose();
        extraPanes = [];
        extraPaneRefs = [];
        paneWeights = [1];
        paneScrolls = [paneScrolls[0] ?? 0];
        annotationPaneIndex = 0;
        persistSplitLayout();
    }

    /** Cmd+\ - open a split when reading solo, close every split when not. */
    function toggleSplit() {
        if (extraPanes.length > 0) closeAllExtraPanes();
        else addPane();
    }

    // ─── Sync scroll (issue #24) ──────────────────────────────
    // Panes showing the same chapter sync by verse anchor - "verse N,
    // this far into it" - because translations wrap differently and
    // fraction sync drifts a few verses over a long chapter. Panes on
    // different passages fall back to 0-1 fractions of scrollable height
    // (never raw pixels - content lengths differ).

    function paneAt(i: number): PaneState {
        return i === 0 ? pane0 : extraPanes[i - 1];
    }

    function handlePaneScroll(i: number, fraction: number) {
        paneScrolls[i] = fraction;
        if (dvPopover) dvPopover = null;
        if (syncScroll) {
            const src = paneAt(i);
            const anchor = paneRefAt(i)?.getScrollAnchor() ?? null;
            for (let j = 0; j < paneCount(); j++) {
                if (j === i) continue;
                const ref = paneRefAt(j);
                const dst = paneAt(j);
                const sameChapter = dst.book === src.book && dst.chapter === src.chapter;
                const anchored = sameChapter && anchor ? (ref?.setScrollAnchor(anchor) ?? false) : false;
                if (!anchored) ref?.setScrollFraction(fraction);
                paneScrolls[j] = ref?.getScrollFraction() ?? fraction;
            }
        }
        schedulePersistScrolls();
    }

    function toggleSyncScroll() {
        syncScroll = !syncScroll;
        if (syncScroll) {
            // Align everything to the primary pane on enable
            const fraction = paneRef?.getScrollFraction() ?? 0;
            handlePaneScroll(0, fraction);
        }
        persistSplitLayout();
    }

    // ─── Draggable dividers (issue #24) ───────────────────────

    function onDividerDown(idx: number, e: PointerEvent) {
        if (!panesRowEl) return;
        dividerDragging = true;
        startDividerDrag(e, {
            index: idx,
            rowWidth: panesRowEl.clientWidth,
            startWeights: $state.snapshot(paneWeights),
            onDrag: (w) => { paneWeights = w; },
            onEnd: () => {
                dividerDragging = false;
                persistSplitLayout();
            },
        });
    }

    /** Double-clicking a divider snaps every pane back to equal width. */
    function resetLayout() {
        paneWeights = paneWeights.map(() => 1);
        persistSplitLayout();
    }

    // ─── Divergence (split panes on the same passage) ─────────
    // Panes showing the lead's book+chapter, deduped by translation -
    // the set the divergence engine compares.
    let comparablePanes = $derived.by(() => {
        if (extraPanes.length === 0) return [] as PaneState[];
        const seen = new Set<string>();
        const set: PaneState[] = [];
        for (const p of [pane0, ...extraPanes]) {
            if (p.loading || p.book !== pane0.book || p.chapter !== pane0.chapter) continue;
            if (seen.has(p.translation)) continue;
            seen.add(p.translation);
            set.push(p);
        }
        return set;
    });

    // Toolbar status: what is being compared, or why nothing is. Uses
    // locations rather than comparablePanes so it doesn't flicker to a
    // "reason" while a pane is merely loading.
    let comparisonInfo = $derived.by(() => {
        if (extraPanes.length === 0) return null;
        const onLead = [pane0, ...extraPanes].filter(
            (p) => p.book === pane0.book && p.chapter === pane0.chapter
        );
        const ids = [...new Set(onLead.map((p) => p.translation))];
        if (onLead.length < 2) return { canCompare: false, label: 'Panes show different passages' };
        if (ids.length < 2) return { canCompare: false, label: 'Panes show the same translation' };
        const abbr = (id: string) => translations.find((t) => t.id === id)?.abbreviation ?? id;
        return { canCompare: true, label: `Comparing ${ids.map(abbr).join(' · ')}` };
    });

    // Cross-pane hover link: the hovered verse's osisId, echoed as a soft
    // highlight in every pane rendering that verse (split only).
    let hoveredOsis = $state<string | null>(null);

    // Divergence popover: opened by clicking a shaded word in any pane.
    // The overlay closes it before any other interaction can go stale;
    // pane scrolls close it too (the anchor point no longer matches).
    let dvPopover = $state<DivergenceClickTarget | null>(null);

    function openDivergencePopover(translation: string, p: { osisId: string; verse: number; start: number; end: number; x: number; y: number }) {
        dvPopover = { ...p, translation };
    }

    let divergence = $state<Map<string, Divergence>>(new Map());
    $effect(() => {
        const set = comparablePanes;
        if (set.length < 2) {
            divergence = new Map();
            return;
        }
        const ids = set.map((p) => p.translation);
        const key = chapterDivergenceKey(pane0.book, pane0.chapter, ids);
        const rows = buildChapterRows(set.map((p) => ({ translation: p.translation, verses: p.verses })));
        let active = true;
        computeChapterDivergence(key, rows).then((map) => {
            if (active) divergence = map;
        }).catch((err) => {
            console.error(`[reader] Divergence for ${key} failed:`, err);
            if (active) divergence = new Map();
        });
        return () => { active = false; };
    });

    /** Divergence map for a pane - only when it shows the lead's passage. */
    function paneDivergence(pane: PaneState): Map<string, Divergence> | null {
        if (extraPanes.length === 0) return null;
        return pane.book === pane0.book && pane.chapter === pane0.chapter ? divergence : null;
    }

    /** Divergence Map card click: flash the verse in every pane showing the passage. */
    function jumpToDivergence(verseNum: number) {
        for (let i = 0; i < paneCount(); i++) {
            const p = i === 0 ? pane0 : extraPanes[i - 1];
            if (p.book === pane0.book && p.chapter === pane0.chapter) {
                paneRefAt(i)?.flashVerse(verseNum);
            }
        }
    }

    // ─── Annotation callbacks for panes ───────────────────────
    // No reload after mutating: every pane's allBookAnnotations is a
    // liveQuery subscription (issue #31), so all panes showing the book -
    // and other open tabs - update on their own.
    async function handleSaveAnnotation(_pane: PaneState, ann: Annotation) {
        await saveAnnotation(ann);
    }

    async function handleDeleteAnnotations(pane: PaneState, ids: string[]) {
        // A pane closed since then is not found, which makes it the first
        await deleteWithUndo(ids, pane.allBookAnnotations, () => paneRefAt(extraPanes.indexOf(pane) + 1)?.returnToText());
    }

    // ─── Annotation sidebar callbacks ─────────────────────────

    async function saveNote(text: string, tags: string[], anchors: string[] | undefined, draft: { inEditor: () => boolean; unchanged: () => boolean }) {
        // The pane whose toolbar opened the sidebar (issue #180) - captured
        // once so an await can't rebind the note mid-save.
        const pane = annotationPane;
        const verses = pane.selectedVerses;
        // Scratch pad promotion: explicit OSIS anchors, possibly outside
        // the current chapter. Same one-note-per-contiguous-run rule.
        const promoted = !!anchors && anchors.length > 0;
        const notes = promoted
            ? notesForAnchors({ anchors, text, tags })
            : notesForSelection({ book: pane.book, chapter: pane.chapter, verses: passageOf(pane.verses, verses), text, tags });
        if (notes.length === 0) return;

        const write = async () => {
            await saveAnnotations(notes);
            toast.show('Note saved');
        };
        try {
            await write();
            // Only now, because the draft goes with the selection. Verses selected since, and words written since, are for the next note.
            if (!promoted && pane.selectedVerses === verses && draft.unchanged()) pane.selectedVerses = [];
        } catch (err) {
            if (draft.inEditor()) throw err;
            console.error('[annotations] Could not save the note:', err);
            const on = notes.map((n) => formatOsisLabel(n.verseStart) + (n.verseEnd === n.verseStart ? '' : `-${parseOsisId(n.verseEnd)?.verse}`));
            // The toast has the text from here on, not the drawer
            toast.show(`The note on ${on.join(', ')} could not be saved`, { action: { label: 'Try again', run: write }, stays: true });
        }
    }

    async function handleDeleteAnnotation(id: string) {
        await deleteWithUndo([id], annotationPane.allBookAnnotations);
    }

    // ─── Navigation ───────────────────────────────────────────
    /** Whether the reader is still alive and the pane at `idx` is still `pane`, settled on this book and chapter. */
    function stillShows(idx: number, pane: PaneState, book: string, chapter: number): boolean {
        return !destroyed && paneAt(idx) === pane && !pane.loading && pane.book === book && pane.chapter === chapter;
    }

    // Every "go to this passage" comes through here. Every move of pane 0
    // ends with the URL and the saved last location on the chapter shown;
    // only moves the reader made ('open') go into the trail. The panes'
    // hooks do that bookkeeping for an 'open' move (an extra pane persists
    // the split layout). Going back ('return') and following the browser's
    // own Back and Forward ('replace') move silently, add nothing to the
    // trail, and persist here instead; the browser's move also brings the
    // trail's back stack to where the pane is, so the reader's Back steps
    // on from there. A move that did not land does none of this (except that
    // a router-driven one whose read failed puts the address back on the
    // chapter shown), and a scroll or flash waiting for the next frame is
    // dropped when the pane has moved on or the reader is gone.
    async function navigate(intent: NavigationIntent) {
        if (intent.mode === 'return') {
            // The step is taken off the trail only once the move lands, so a
            // failed Back keeps it. Two Backs pressed while the first is still
            // loading therefore go back one step: the second overtakes the first.
            const entry = navHistory.peekBack();
            if (!entry) return;
            if (!(await pane0.goTo({ book: entry.book, chapter: entry.chapter }, { silent: true }))) return;
            navHistory.goBack();
            persistSettings();
            requestAnimationFrame(() => {
                if (!stillShows(0, pane0, entry.book, entry.chapter)) return;
                const scrollEl = leadScrollEl();
                if (scrollEl) scrollEl.scrollTop = entry.scrollTop;
                paneRefAt(0)?.resumeAt(entry.verseId);
            });
            return;
        }

        const { target } = intent;
        if (intent.pane === 'new') {
            // Opens at the top of the chapter in pane 0's translation, when it has the book
            const translation = await pickPaneTranslation(target.book, { preferredId: pane0.translation, inUse: [], sourceId: pane0.translation });
            if (translation) await addPaneAtLocation(target.book, target.chapter, translation);
            return;
        }

        const idx = intent.pane ?? 0;
        const pane = idx === 0 ? pane0 : extraPanes[idx - 1];
        if (!pane) return;
        const silent = intent.mode === 'replace';
        const stays = pane.book === target.book && pane.chapter === target.chapter;
        if (!(await pane.goTo(target, { silent }))) {
            // The router had already moved the address. loadError is set only
            // for the current request, so an overtaken one writes nothing.
            if (idx === 0 && pane0.loadError) syncAddress();
            return;
        }
        if (silent && idx === 0) {
            navHistory.alignTo(pane0.book, pane0.chapter);
            persistSettings();
        }
        const verse = target.verse;
        if (verse === undefined) return;
        // A reference followed inside the chapter leaves the commentary where it is being read
        if (stillShows(idx, pane, target.book, target.chapter)) pane.goneTo(verse, !silent && (!stays || !!intent.named));
        // Not when the pane fell back to another chapter: the verse belongs to the one asked for
        const flash = () => {
            if (stillShows(idx, pane, target.book, target.chapter)) paneRefAt(idx)?.flashVerse(verse);
        };
        // A URL-driven move has always waited 100 ms before flashing
        if (silent) setTimeout(flash, 100);
        else requestAnimationFrame(flash);
    }

    /** Annotation links (sidebar cards, verse previews) close the sidebar once the pane has moved. */
    async function navigateAndCloseSidebar(intent: NavigationIntent) {
        await navigate(intent);
        ui.annotationSidebarOpen = false;
    }

    // ─── Saying where a move ended (issue #557) ───────────────
    // A move made inside the reader changes the address with replaceState,
    // so SvelteKit's route announcer never hears of it, and the reader names
    // the chapter itself. A move that does go through the router (the palette,
    // the browser's Back) has been named by it already and is not named again.

    // Longer than the gap between quick presses, so a walk through five
    // chapters is told where it ended.
    const SETTLE_MS = 500;
    const arrivals = new Map<PaneState, ReturnType<typeof setTimeout>>();
    /** The passage the route announcer has named for the move under way. */
    let routerNamed: PassageTarget | null = null;

    function stopTelling(pane: PaneState) {
        clearTimeout(arrivals.get(pane));
        arrivals.delete(pane);
    }

    /** Announce the chapter a pane has landed on, once it stays there. */
    function tellArrival(pane: PaneState) {
        stopTelling(pane);
        arrivals.set(pane, setTimeout(() => {
            arrivals.delete(pane);
            const idx = [pane0, ...extraPanes].indexOf(pane);
            if (destroyed || idx < 0) return;
            // On its way elsewhere: say where that ends, also when it fails and the pane is back here
            if (pane.loading) return tellArrival(pane);
            const abbr = translations.find((t) => t.id === pane.translation)?.abbreviation ?? pane.translation;
            announce([
                `${bookDisplayName(pane.book)} ${pane.chapter}`,
                ...(pane.verses.length === 0 ? [`no text in ${abbr}`] : []),
                ...(idx > 0 ? [idx === 1 ? 'second pane' : 'third pane'] : []),
            ].join(', '));
        }, SETTLE_MS));
    }

    // ─── Header helpers ───────────────────────────────────────
    const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

    // ─── Route / URL integration ──────────────────────────────
    // The mount init below reads the URL itself; afterNavigate also fires
    // for the navigation that mounted this component, and that early load
    // ran on the default translation before init switched to the
    // persisted one (issue #400). After that, a link or goto (the command
    // palette) to a reader URL is a move the reader made, so it goes into
    // the trail; the browser's own Back and Forward only follow the URL.
    let initialised = false;
    let destroyed = false;
    // Raised while the component is created, so the layout sees it before it starts the background installs
    const opened = readerOpening();

    /** Where a boot opens when the URL names no passage: a fixed passage, or (default) the last viewed location. */
    function startupLocation(): { book: string; chapter: number } {
        const startup = preferences.value?.startup;
        return startup?.mode === 'fixed'
            ? { book: startup.book, chapter: startup.chapter }
            : { book: preferences.value?.lastBook ?? 'Gen', chapter: preferences.value?.lastChapter ?? 1 };
    }

    // SvelteKit announces a navigation by reading the title one tick after
    // the page changes, long before pane 0 has loaded the passage. So while
    // the pane is on its way to the passage the address names, the title
    // already names it; once the pane settles it names what the pane shows
    // (issue #520). Set here for the navigation that mounts the reader, and
    // in onNavigate for later ones.
    let addressTarget = $state<{ book: string; chapter: number } | null>(
        targetFromUrl(page.url, pane0) ?? startupLocation());
    let settledOnce = $state(false);
    const titlePassage = $derived(addressTarget ?? (settledOnce ? pane0 : null));
    const titleFor = (p: PassageTarget) => `${bookDisplayName(p.book)} ${p.chapter} - Codex Scriptura`;

    $effect(() => {
        if (pane0.loading) return;
        addressTarget = null;
        settledOnce = true;
    });

    let routerSaidLast: string | undefined;
    onNavigate(({ to }) => {
        routerSaidLast = document.getElementById('svelte-announcer')?.textContent?.trim();
        if (to?.route.id === '/read') addressTarget = targetFromUrl(to.url, pane0);
    });

    afterNavigate(async ({ to, type }) => {
        if (!to || !initialised || destroyed) return;
        const target = targetFromUrl(to.url, pane0);
        if (!target) return;
        // The route announcer is not heard when its words stay the same: back
        // to the passage it named last, after moves made inside the reader
        routerNamed = routerSaidLast === titleFor(target) ? null : target;
        await navigate({ target, mode: modeForNavigation(type), named: true });
    });

    onMount(() => {
        function handleKeydown(e: KeyboardEvent) {
            if (e.altKey && e.key === 'ArrowLeft') {
                e.preventDefault();
                navigate({ mode: 'return' });
            }
            // Cmd+\ (Ctrl+\ elsewhere) toggles the split view (issue #24)
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === '\\' || e.code === 'Backslash')) {
                e.preventDefault();
                toggleSplit();
            }
            // Cmd+Shift+P (Ctrl+Shift+P elsewhere) toggles the scratch pad
            // (issue #23). e.code: with Shift held, e.key is 'P' on some
            // layouts and something else entirely on others.
            if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.code === 'KeyP') {
                e.preventDefault();
                scratchPad.toggle();
            }
        }
        window.addEventListener('keydown', handleKeydown);

        // Async initialization (cannot return cleanup from async function in onMount)
        (async () => {
            await translationLibrary.refresh();
            // The persisted translation may be gone (removed in the Translation
            // Manager, mid-replacement, an unknown id): open on KJV, else the
            // first installed, and leave the preference as it is (issue #401).
            const resolved = resolveActiveTranslation(preferences.value?.activeTranslation, translations.map((t) => t.id));
            translationFellBack = resolved.fellBack;

            const bootUrl = new URL(window.location.href);
            let startAt = targetFromUrl(bootUrl, pane0);
            initialised = true;

            // If URL lacks params, open at the configured startup location:
            // a fixed passage, or (default) the last viewed location.
            if (!startAt) {
                startAt = startupLocation();

                const url = new URL(window.location.href);
                url.searchParams.set('book', startAt.book);
                url.searchParams.set('chapter', startAt.chapter.toString());
                history.replaceState(history.state, '', url.toString());
            }

            const addressNamedPassage = targetFromUrl(bootUrl, pane0) !== null;
            await pane0.start({ book: startAt.book, chapter: startAt.chapter, translation: resolved.id ?? DEFAULT_TRANSLATION });
            if (startAt.verse !== undefined && stillShows(0, pane0, startAt.book, startAt.chapter)) pane0.goneTo(startAt.verse);
            // A passage the address named is where the person is now reading,
            // so it becomes the last location once it lands (issue #531). Only
            // the location: the split layout has not been restored yet, and a
            // start overtaken by a newer move leaves the save to that move.
            // A passage with no verses (a book the translation lacks) is
            // never saved: a bare /read would reopen on nothing.
            if (addressNamedPassage && !destroyed && !pane0.loadError && !pane0.loading && pane0.verses.length > 0) {
                preferences.update({ lastBook: pane0.book, lastChapter: pane0.chapter });
            }
            await navHistory.load();

            // Restore the split layout from the previous session. A pane's
            // translation may have been removed via the Translation Manager
            // since it was persisted - fall back to pane 0's (issue #238).
            const layout = await restoreSplitLayout();
            showRefs = layout.showRefs;
            showDivergence = layout.showDivergence;
            mapOpen = layout.mapOpen;
            showEntities = layout.showEntities;
            const restoredPanes = layout.extraLocations.map((loc) =>
                createExtraPane(
                    translationLibrary.isInstalled(loc.translation)
                        ? loc
                        : { ...loc, translation: pane0.translation }
                )
            );
            extraPanes = restoredPanes;
            extraPaneRefs = restoredPanes.map(() => undefined);
            syncScroll = layout.syncScroll;
            paneWeights = normalizeWeights(layout.weights, paneCount());
            // Pane 0's saved scroll belongs to the chapter it was saved on. A
            // link to another chapter opens at the top (issue #511), and the
            // stale fraction must not be persisted again under the new one.
            const resumingLead = savedScrollApplies(layout.leadLocation, pane0);
            paneScrolls = Array.from({ length: paneCount() }, (_, i) =>
                i === 0 && !resumingLead ? 0 : layout.scrolls[i] ?? 0);
            for (const pane of restoredPanes) await pane.load();

            const hash = window.location.hash || bootUrl.hash;
            if (hash.startsWith('#verse-')) {
                const verseNum = hash.slice(7);
                requestAnimationFrame(() => {
                    flashLead(verseNum);
                });
            }

            // Restore each pane's scroll position (as a fraction - content
            // height differs across sessions). Double rAF: panes have just
            // left their loading state, give the verse flow one frame to
            // lay out. A #verse- hash owns the primary pane's scroll.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                for (let i = 0; i < paneCount(); i++) {
                    if (i === 0 && hash.startsWith('#verse-')) continue;
                    const fraction = paneScrolls[i] ?? 0;
                    if (fraction > 0) paneRefAt(i)?.setScrollFraction(fraction);
                }
            }));
        })().finally(opened);

        return () => {
            window.removeEventListener('keydown', handleKeydown);
        };
    });

    onDestroy(() => {
        destroyed = true;
        opened();
        if (scrollPersistTimer) clearTimeout(scrollPersistTimer);
        ui.splitRail = false;
        pane0.dispose();
        for (const pane of extraPanes) pane.dispose();
    });
</script>

<svelte:head>
    <title>{titlePassage ? titleFor(titlePassage) : 'Reader - Codex Scriptura'}</title>
</svelte:head>

<svelte:window bind:innerWidth={windowWidth} />

<div class="reader-page">
    <!-- Passage bar (issue #246). Solo reading: a Locate zone (prev/next,
         one book-and-chapter trigger, pills when they fit) and a View zone
         (Layers, translation, tools). A split moves per-pane
         navigation into each pane's header, so the bar keeps app-level
         controls only. -->
    <header class="reader-header">
        <div class="reader-nav-left" aria-label="Locate">
            {#if extraPanes.length === 0}
                <button class="nav-btn" onclick={() => pane0.prevChapter()} aria-label="Previous chapter" title="Previous chapter" id="prev-chapter">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <path d="M15 18l-6-6 6-6" />
                    </svg>
                </button>
                <button class="nav-btn" onclick={() => pane0.nextChapter()} aria-label="Next chapter" title="Next chapter" id="next-chapter">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <path d="M9 18l6-6-6-6" />
                    </svg>
                </button>
                <SelectTrigger
                    id="book-selector-toggle"
                    expanded={pane0.bookSelectorOpen}
                    onclick={() => pane0.bookSelectorOpen = !pane0.bookSelectorOpen}
                    title="Go to a passage"
                    aria-label="{bookDisplayName(pane0.book)} {pane0.chapter}"
                >
                    <PassageLabel book={pane0.book} chapter={pane0.chapter} />
                </SelectTrigger>
            {/if}
        </div>

        <div class="reader-nav-center" bind:clientWidth={centerWidth}>
            {#if extraPanes.length === 0 && stripMode === 'pills'}
                <ChapterPills pane={pane0} />
            {/if}
        </div>

        <div class="reader-nav-right" aria-label="View">
            <!-- Visible search entry point: opens the command palette (known-issues #31) -->
            <button class="search-affordance" onclick={() => ui.openCommandPalette()} aria-label="Search ({isMac ? 'Cmd' : 'Ctrl'}+K)" title="Search ({isMac ? 'Cmd' : 'Ctrl'}+K)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
                </svg>
                <span class="search-affordance-text">Search…</span>
                <kbd class="search-affordance-kbd">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            {#if extraPanes.length === 0}
                <LayersMenu {layers} ontoggle={toggleLayer} />
                <TranslationSelect
                    value={pane0.translation}
                    {translations}
                    onchange={choosePane0Translation}
                    id="translation-picker"
                    aria-label="Translation"
                />
            {/if}

            <!-- Scratch pad toggle (issue #23) -->
            <button
                class="nav-btn"
                id="scratch-pad-toggle"
                onclick={() => scratchPad.toggle()}
                aria-label="Scratch pad"
                aria-pressed={scratchPad.isOpen}
                title="Scratch pad ({isMac ? '⌘⇧P' : 'Ctrl+Shift+P'})"
            >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9l-5-6z" />
                    <path d="M16 3v6h5" />
                    <path d="M8 13h8M8 17h5" />
                </svg>
            </button>

            <!-- Split pane controls -->
            {#if extraPanes.length < 2}
                <button
                    class="nav-btn split-btn"
                    id="split-pane-btn"
                    onclick={addPane}
                    disabled={!canAddPane}
                    aria-label={extraPanes.length === 0 ? 'Open split view' : 'Add pane'}
                    title={canAddPane ? `${extraPanes.length === 0 ? 'Open split view' : 'Add pane'} (${isMac ? '⌘\\' : 'Ctrl+\\'})` : 'Not enough room for another pane'}
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3" y="3" width="7" height="18" rx="1"/>
                        <rect x="14" y="3" width="7" height="18" rx="1"/>
                    </svg>
                </button>
            {/if}
            {#if extraPanes.length === 0}
            <button
                class="nav-btn rail-toggle-btn"
                id="study-rail-toggle"
                onclick={() => pane0.rail.toggle()}
                aria-label="Study rail and commentary"
                title="Study rail: commentary, who's here, lookups, lineage"
                aria-pressed={pane0.rail.open}
            >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M15 3v18" />
                </svg>
            </button>
            {/if}
        </div>
    </header>

    <!-- A download's progress or failure gets a row of its own: in the bar's
         row it pushed the controls past the window's edge (issue #545) -->
    {#if extraPanes.length === 0 && libraryNote}
        <p class="library-note" role="status">{libraryNote}</p>
    {/if}

    <!-- Passage picker (solo; split panes carry their own) -->
    {#if extraPanes.length === 0}
        <PassagePicker pane={pane0} {translations} {readingTimeMinutes} onVerse={(v) => flashIn(pane0, v)} />
    {/if}

    <!-- Workspace toolbar: split-view controls (issue #24) -->
    {#if extraPanes.length > 0}
        <SplitToolbar
            {syncScroll}
            {showRefs}
            {showDivergence}
            {mapOpen}
            canCompare={comparisonInfo?.canCompare ?? false}
            statusLabel={comparisonInfo?.label ?? ''}
            onToggleSyncScroll={toggleSyncScroll}
            onToggleRefs={() => { showRefs = !showRefs; persistSplitLayout(); }}
            onToggleDivergence={() => { showDivergence = !showDivergence; persistSplitLayout(); }}
            onToggleMap={() => { mapOpen = !mapOpen; persistSplitLayout(); }}
        />
    {/if}

    <!-- One ReaderPane wiring for every pane (issue #172). Pane-level
         differences are decided by idx: pane 0 owns the URL and nav history. -->
    {#snippet readerPane(pane: PaneState, idx: number)}
        <ReaderPane
            bind:this={() => paneRefAt(idx), (el) => setPaneRef(idx, el)}
            {pane}
            {highlightColors}
            {showVerseNumbers}
            paragraphMode={extraPanes.length === 0 && paragraphMode}
            {showRedLetters}
            {showFootnotes}
            {showRefs}
            showEntitiesLayer={showEntities}
            {showDivergence}
            divergence={paneDivergence(pane)}
            linkedHoverOsis={extraPanes.length > 0 ? hoveredOsis : null}
            onVerseHover={extraPanes.length > 0 ? (o) => hoveredOsis = o : undefined}
            onDivergenceClick={(p) => openDivergencePopover(pane.translation, p)}
            onSaveAnnotation={(ann) => handleSaveAnnotation(pane, ann)}
            onDeleteAnnotations={(ids) => handleDeleteAnnotations(pane, ids)}
            onOpenAnnotationSidebar={() => openAnnotationSidebarFor(idx)}
            onNavigate={(target, inNewPane) => navigate({ target, pane: inNewPane ? 'new' : idx })}
            onScrollFraction={(f) => handlePaneScroll(idx, f)}
            onSendToScratchPad={(blocks) => scratchPad.insertBlocks(blocks)}
        />
    {/snippet}

    <!-- Panes Row. Every pane gets the identical compact header (and book
         dropdown) while a split is open; the primary pane cannot close. -->
    <div class="panes-row" class:divider-dragging={dividerDragging} bind:this={panesRowEl}>
        <!-- Primary pane (pane 0) -->
        <div class="pane-wrapper" style="flex: {paneWeights[0] ?? 1} 1 0%">
            {#if extraPanes.length > 0}
                <PaneHeader pane={pane0} {translations} onVerse={(v) => flashIn(pane0, v)} />
            {/if}
            {@render readerPane(pane0, 0)}
        </div>

        <!-- Extra panes (1–2) - each independently navigable -->
        {#each extraPanes as pane, idx (pane.id)}
            <div
                class="pane-divider"
                role="separator"
                aria-orientation="vertical"
                aria-label="Drag to resize panes; double-click to equalize"
                title="Drag to resize; double-click to equalize"
                onpointerdown={(e) => onDividerDown(idx, e)}
                ondblclick={resetLayout}
            ></div>
            <div class="pane-wrapper pane-extra" style="flex: {paneWeights[idx + 1] ?? 1} 1 0%">
                <PaneHeader {pane} {translations} canClose onClose={() => removePane(idx)} onVerse={(v) => flashIn(pane, v)} />
                {@render readerPane(pane, idx + 1)}
            </div>
        {/each}

        {#if extraPanes.length > 0 && mapOpen}
            <DivergenceMap
                panes={comparablePanes}
                {translations}
                {divergence}
                onJump={jumpToDivergence}
            />
        {/if}
    </div>

    <!-- Divergence popover: compare renderings of one clicked word -->
    {#if dvPopover && comparablePanes.length >= 2}
        <DivergencePopover
            target={dvPopover}
            panes={comparablePanes}
            {translations}
            {divergence}
            onClose={() => dvPopover = null}
        />
    {/if}

    <!-- Navigation History Breadcrumb Strip -->
    {#if navHistory.entries.length > 1}
        <div class="nav-breadcrumb-strip">
            <button class="breadcrumb-back-btn" onclick={() => navigate({ mode: 'return' })} title="Go back (Alt+←)" aria-label="Go back" aria-disabled={!navHistory.canGoBack}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
            </button>
            <div class="breadcrumb-trail">
                {#each navHistory.entries as entry, i}
                    {#if i > 0}<span class="breadcrumb-sep">&rarr;</span>{/if}
                    {@const here = entry.book === pane0.book && entry.chapter === pane0.chapter}
                    {@const name = `${bookDisplayName(entry.book)} ${entry.chapter}`}
                    {#if here && pressedCrumb !== name}
                        <span class="breadcrumb-current">{name}</span>
                    {:else}
                        <button
                            class="breadcrumb-item"
                            class:breadcrumb-current={here}
                            aria-current={here ? 'true' : undefined}
                            onclick={() => { pressedCrumb = name; jumpToHistoryEntry(entry); }}
                            onblur={() => { pressedCrumb = null; }}
                        >{name}</button>
                    {/if}
                {/each}
            </div>
        </div>
    {/if}

    <!-- Annotation Sidebar -->
    <AnnotationSidebar
        bind:isOpen={ui.annotationSidebarOpen}
        book={annotationPane.book}
        chapter={annotationPane.chapter}
        selectedVerses={annotationPane.selectedVerses}
        passage={passageOf(annotationPane.verses, annotationPane.selectedVerses)}
        bookAnnotations={annotationPane.allBookAnnotations}
        swatches={highlightColors}
        translationId={annotationPane.translation}
        onSaveNote={saveNote}
        onUpdateAnnotation={saveAnnotation}
        onDeleteAnnotation={handleDeleteAnnotation}
        onNavigate={(book, chapter, verse) => navigateAndCloseSidebar({ target: { book, chapter, verse }, pane: annotationPaneIndex })}
    />
    
    <!-- Scratch Pad (issue #23) - floats over the workspace, survives navigation -->
    <ScratchPad />

    <!-- Verse Hover Preview Layer -->
    <VersePreviewCard onNavigate={(book, chapter, verse) => navigateAndCloseSidebar({ target: { book, chapter, verse } })} />
</div>

<style>
    /* ─── Reader Page ───────────────────────────────── */
    .reader-page {
        display: flex;
        flex-direction: column;
        height: 100vh;
        position: relative;
    }

    /* ─── Header Bar ────────────────────────────────── */
    .reader-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--space-3) var(--space-6);
        background: var(--color-bg-elevated);
        border-bottom: 1px solid var(--color-border);
        height: var(--header-height);
        flex-shrink: 0;
        gap: var(--space-4);
    }

    /* Passage-bar overflow contract: the chapter strip is the only child
       allowed to shrink; every trailing control is flex: none + nowrap so
       nothing gets pushed out or clipped at narrow widths. */
    .reader-nav-left, .reader-nav-right {
        flex: none;
        display: flex;
        align-items: center;
        gap: var(--space-2);
        white-space: nowrap;
    }
    .reader-nav-left { gap: var(--space-1); }

    /* ─── Chapter Navigation ────────────────────────── */
    .reader-nav-center {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex: 1 1 auto;
        min-width: 0;
        justify-content: center;
        overflow: hidden;
    }

    .nav-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        background: none;
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-secondary);
        cursor: pointer;
        transition: all var(--transition-fast);
        flex-shrink: 0;
    }
    .nav-btn:hover {
        color: var(--color-text-primary);
        background: var(--color-bg-hover);
    }
    /* ─── Search affordance ─────────────────────────── */
    .search-affordance {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: var(--space-1) var(--space-2);
        background: var(--color-bg-control);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-muted);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        cursor: pointer;
        transition: border-color var(--transition-fast), color var(--transition-fast);
    }
    .search-affordance:hover {
        color: var(--color-text-primary);
        background: var(--color-bg-control-hover);
    }
    .search-affordance-kbd {
        padding: 0 var(--space-1);
        background: var(--color-bg-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        font-family: var(--font-ui);
        font-size: 0.65rem;
        line-height: 1.4;
    }

    /* Under the bar, like the layout's seeding strip; the text wraps rather than clip */
    .library-note {
        flex-shrink: 0;
        margin: 0;
        padding: var(--space-1) var(--space-4);
        background: var(--color-bg-elevated);
        border-bottom: 1px solid var(--color-border);
        color: var(--color-text-secondary);
        font-size: var(--font-size-xs);
    }

    /* ─── Navigation Breadcrumb Strip ────────────────── */
    .nav-breadcrumb-strip {
        display: flex;
        align-items: center;
        flex-shrink: 0;
        gap: var(--space-2);
        padding: var(--space-2) var(--space-4);
        background: var(--color-bg-elevated);
        border-top: 1px solid var(--color-border);
        font-size: var(--font-size-xs);
    }

    .breadcrumb-back-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        background: var(--color-bg-surface);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-secondary);
        cursor: pointer;
        flex-shrink: 0;
        transition: all var(--transition-fast);
    }
    .breadcrumb-back-btn:hover {
        color: var(--color-accent);
        background: var(--color-bg-hover);
    }

    .breadcrumb-trail {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        overflow-x: auto;
        scrollbar-width: none;
    }
    .breadcrumb-trail::-webkit-scrollbar { display: none; }

    .breadcrumb-item {
        background: none;
        border: none;
        color: var(--color-text-muted);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        padding: 2px var(--space-1);
        border-radius: var(--radius-sm);
        transition: all var(--transition-fast);
    }
    .breadcrumb-item:hover {
        color: var(--color-text-primary);
        background: var(--color-accent-subtle);
    }

    .breadcrumb-sep {
        color: var(--color-text-muted);
        opacity: 0.5;
    }

    .breadcrumb-current,
    .breadcrumb-current:hover {
        color: var(--color-text-primary);
        background: none;
        font-weight: 600;
        white-space: nowrap;
        padding: 0;
        cursor: default;
    }

    /* ─── Panes Row ─────────────────────────────────── */
    .panes-row {
        display: flex;
        flex: 1;
        overflow: hidden;
        min-height: 0;
    }
    .panes-row.divider-dragging {
        cursor: col-resize;
        user-select: none;
    }

    .pane-wrapper {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 280px;
        overflow: hidden;
        position: relative;
    }

    /* ─── Pane divider (drag to resize, issue #24) ──── */
    .pane-divider {
        flex: 0 0 5px;
        cursor: col-resize;
        position: relative;
        background: transparent;
        transition: background var(--transition-fast);
        touch-action: none;
    }
    .pane-divider::before {
        content: '';
        position: absolute;
        left: 2px;
        top: 0;
        bottom: 0;
        width: 1px;
        background: var(--color-border);
    }
    .pane-divider:hover,
    .divider-dragging .pane-divider {
        background: var(--color-accent-subtle);
    }

    /* ─── Split button ──────────────────────────────── */
    .split-btn {
        color: var(--color-text-secondary);
    }
    .split-btn:disabled {
        opacity: 0.4;
        cursor: default;
    }

    /* ─── Narrow-width passage bar (no horizontal overflow, ever) ─ */
    @media (max-width: 1000px) {
        .search-affordance-text,
        .search-affordance-kbd { display: none; }
    }

    /* ─── Mobile ────────────────────────────────────── */
    @media (max-width: 768px) {
        /* The shell swaps the sidebar for a fixed bottom tab bar and caps
           .main-content below it; fill that, not the viewport. */
        .reader-page {
            height: calc(100dvh - var(--mobile-nav-height));
        }
        /* 48px bar, 44px targets (issue #253). The passage trigger takes the
           room the other controls leave, never less than a 44px target, so
           the left group can never be narrower than its three buttons and
           nothing can be laid over it (issue #545). */
        .reader-header {
            --header-height: 48px;
            height: 48px;
            padding: 0 var(--space-2);
            gap: var(--space-1);
        }
        .reader-nav-left {
            flex: 1 1 auto;
            min-width: calc(3 * 44px + 2 * var(--space-1));
        }
        .reader-nav-right { gap: var(--space-1); }
        .reader-nav-left :global(.select-trigger) {
            flex: 1 1 auto;
            min-width: 44px;
            height: 44px;
            padding: 0 6px;
            gap: var(--space-1);
            overflow: hidden;
        }
        .reader-nav-center { display: none; }
        .nav-btn,
        .search-affordance {
            width: 44px;
            height: 44px;
            justify-content: center;
            padding: 0;
        }
        /* Search lives in the tab bar and the scratch pad is desktop furniture */
        .search-affordance,
        #scratch-pad-toggle { display: none; }
        /* Icon-only search button: the palette's only touch entry point */
        .search-affordance-text,
        .search-affordance-kbd { display: none; }
        /* Panes must not force the row wider than the phone; stack any
           split panes instead of squeezing them side by side. Dividers
           (and the split toolbar, hidden by its own component) are
           pointer-driven desktop furniture. */
        .panes-row { flex-direction: column; }
        .pane-wrapper { min-width: 0; }
        /* ~ not +: the (hidden) divider element sits between wrappers */
        .pane-wrapper ~ .pane-wrapper {
            border-top: 1px solid var(--color-border);
        }
        .pane-divider { display: none; }
        .split-btn { display: none; }
    }
</style>
