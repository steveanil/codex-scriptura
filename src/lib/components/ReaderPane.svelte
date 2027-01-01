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
    let entitiesInstalledKey: string | undefined;
    $effect(() => {
        const key = ENTITY_DATASETS.map((id) => datasetStatus.isInstalled(id)).join();
        if (entitiesInstalledKey !== undefined && key !== entitiesInstalledKey) {
            untrack(() => { void readEntitiesAgain(true); });
        }
        entitiesInstalledKey = key;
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
    // appears, re-run the lookup for every open person tab so the Family
    // tree button shows up without closing and reopening the panel.
    let genealogyInstalled: boolean | undefined;
    $effect(() => {
        const installed = datasetStatus.isInstalled('genealogy');
        if (genealogyInstalled === false && installed) {
            untrack(() => {
                for (const t of rail.tabs) {
                    if (t.kind !== 'entity') continue;
                    const p = t.payload as EntityPayload;
                    if (p.entity.type !== 'person') continue;
                    const id = t.id;
                    getRelationshipsForPerson(p.entity.data.id).then((links) => {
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
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('verse-flash');
        void el.offsetWidth;
        el.classList.add('verse-flash');
        el.addEventListener('animationend', () => el.classList.remove('verse-flash'), { once: true });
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
    function toggleVerseSelection(v: number, event?: MouseEvent) {
        if (event?.shiftKey && lastSelectedVerse !== null) {
            const min = Math.min(lastSelectedVerse, v);
            const max = Math.max(lastSelectedVerse, v);
            const range: number[] = [];
            for (let i = min; i <= max; i++) range.push(i);
            const merged = new Set([...pane.selectedVerses, ...range]);
            pane.selectedVerses = Array.from(merged).sort((a, b) => a - b);
        } else {
            // Counted before the selection changes, so the panel sees both in one update
            if (event && event.detail >= 2 && event.detail % 2 === 0) selectionReverts++;
            if (pane.selectedVerses.includes(v)) pane.selectedVerses = pane.selectedVerses.filter(num => num !== v);
            else pane.selectedVerses = [...pane.selectedVerses, v].sort((a, b) => a - b);
        }
        lastSelectedVerse = v;
    }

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
        // the genealogy graph (God and many minor figures are not)
        if (type === 'person') {
            getRelationshipsForPerson(data.id).then((links) => patch({ hasFamily: links.length > 0 }));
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
                <div class="verse-flow" class:verse-per-line={!paragraphMode} class:hide-verse-numbers={!showVerseNumbers} class:dv-off={!showDivergence}>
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
                                    return;
                                }
                                if (mark && showEntities) {
                                    railNameClick = true;
                                    handleEntityMarkClick(
                                        mark.getAttribute('data-entity-id') ?? '',
                                        mark.getAttribute('data-entity-type') as 'person' | 'place' | 'event',
                                        mark.getAttribute('data-entity-name') ?? ''
                                    );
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
                            <sup
                                class="verse-num"
                                class:has-note={verseHasNote(verse.verse)}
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
                                    tabindex="0"
                                    aria-expanded={isExpanded}
                                    aria-label="{refCount} cross-reference{refCount === 1 ? '' : 's'} for verse {verse.verse}"
                                    title="{refCount} cross-reference{refCount === 1 ? '' : 's'}"
                                    onclick={(e) => { e.stopPropagation(); toggleXrefExpansion(verse.verse); }}
                                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleXrefExpansion(verse.verse); } }}
                                ><span class="xref-icon"></span><span class="xref-count">{refCount}</span></span>{/if}{#if quotationRefs.length > 0}<span
                                    class="quotation-badge"
                                    class:quotation-active={isQuotationOpen}
                                    role="button"
                                    tabindex="0"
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
                                            use:verseHover={{ osisId: other, translationId }}
                                            onclick={() => handleXrefClick(other)}
                                        >{formatOsisLabel(other)}</button>
                                    {/each}
                                    {#if refCount > XREF_DISPLAY_LIMIT && !showAll}
                                        <button class="xref-more-btn" onclick={() => { const s = new Set(fullyExpandedXrefs); s.add(verse.verse); fullyExpandedXrefs = s; }}>+{refCount - XREF_DISPLAY_LIMIT} more</button>
                                    {:else if refCount > XREF_DISPLAY_LIMIT && showAll}
                                        <button class="xref-more-btn" onclick={() => { const s = new Set(fullyExpandedXrefs); s.delete(verse.verse); fullyExpandedXrefs = s; }}>show fewer</button>
                                    {/if}
                                </div>
                                <a class="xref-graph-link" href="/graph?verse={verse.osisId}" title="View in graph" aria-label="View verse {verse.verse} in the graph">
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
                                                use:verseHover={{ osisId: ref.targetVerse, translationId }}
                                                onclick={() => { handleXrefClick(ref.targetVerse); quotationPopoverVerse = null; }}
                                            >{formatOsisLabel(ref.targetVerse)}</button>
                                            {#if onNavigate}
                                                <button
                                                    class="quotation-split-btn"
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
        {onOpenAnnotationSidebar}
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
            onOpenCommentary={openCommentaryTab}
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

    .hide-verse-numbers .verse-num {
        display: none;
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
