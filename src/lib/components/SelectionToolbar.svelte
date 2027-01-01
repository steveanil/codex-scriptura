<script lang="ts">
    import { tick } from 'svelte';
    import { goto } from '$app/navigation';
    import type { Annotation, ScratchPadVerseBlock } from '@codex-scriptura/core';
    import { bookDisplayName } from '@codex-scriptura/core';
    import { getThemes, themeSlug, type ThemeSummary } from '@codex-scriptura/db';
    import { coveringAnnotations, planHighlight } from '$lib/annotations/selection';
    import { themeTagsForSelection } from '$lib/annotations/create';
    import { verseToScratchBlock } from '$lib/utils/scratchPad';
    import { isVerseInAnnotation } from '$lib/utils/verse-render';
    import { formatVersesForCopy } from '$lib/utils/copy-verses';
    import { plural } from '$lib/utils/format';
    import { passageOf, selectionMessage } from '$lib/reader/textKeys';
    import { announce } from '$lib/stores/announcer.svelte';
    import { ui } from '$lib/stores/ui.svelte';
    import { toast } from '$lib/stores/toast.svelte';
    import { scratchPad } from '$lib/stores/scratchPad.svelte';
    import type { PaneState } from '$lib/stores/splitPanes.svelte';

    type HighlightColor = { name: string; id: string; value: string };

    let {
        pane,
        highlightColors,
        paneAnnotations,
        onSaveAnnotation,
        onDeleteAnnotations,
        onOpenAnnotationSidebar,
        onClear = () => { pane.selectedVerses = []; },
        onSendToScratchPad,
    }: {
        /** The pane whose selection this acts on; actions clear pane.selectedVerses. */
        pane: PaneState;
        highlightColors: HighlightColor[];
        /** The annotations the pane shows: its book's, with other translations' highlights left out. */
        paneAnnotations: Annotation[];
        onSaveAnnotation: (ann: Annotation) => Promise<void>;
        onDeleteAnnotations: (ids: string[]) => Promise<void>;
        onOpenAnnotationSidebar: () => void;
        /** Clear pressed: the pane says so, unlike when an action ends the selection. */
        onClear?: () => void;
        /** Quotes the selected verses into the workspace scratch pad (issue #23). */
        onSendToScratchPad?: (blocks: ScratchPadVerseBlock[]) => void;
    } = $props();

    // A split has a toolbar per pane, so no fixed ids in here
    const uid = $props.id();

    const bookId = $derived(pane.book);
    const bookName = $derived(bookDisplayName(pane.book));
    const chapter = $derived(pane.chapter);
    const translationId = $derived(pane.translation);
    const allBookAnnotations = $derived(pane.allBookAnnotations);
    const count = $derived(pane.selectedVerses.length);
    const passage = $derived(passageOf(pane.verses, pane.selectedVerses));

    /**
     * Write something for the verses selected now. The selection goes when the
     * action is given, not when the write is done: by then the reader can have
     * selected other verses, or be in another chapter. It comes back if the
     * write fails, unless they have.
     */
    async function writeForSelection(write: (verses: number[]) => Promise<void>, failed: string) {
        const verses = pane.selectedVerses;
        pane.selectedVerses = [];
        const emptied = pane.selectedVerses;
        try {
            await write(verses);
        } catch (err) {
            console.error(`[reader] ${failed}:`, err);
            if (pane.selectedVerses === emptied) pane.selectedVerses = verses;
            toast.show(failed);
        }
    }

    async function copySelection() {
        const copied = count;
        const selected = pane.verses.filter((v) => pane.selectedVerses.includes(v.verse));
        const text = formatVersesForCopy(bookName, chapter, translationId, selected, passage);
        try {
            await navigator.clipboard.writeText(text);
            toast.show(copied === 1 ? 'Copied 1 verse' : `Copied ${copied} verses`);
        } catch {
            toast.show('Copy failed - clipboard not available');
        }
    }

    function sendSelectionToScratchPad() {
        const blocks: ScratchPadVerseBlock[] = [];
        for (const num of pane.selectedVerses) {
            const rec = pane.verses.find((v) => v.verse === num);
            if (rec) blocks.push(verseToScratchBlock(rec, bookId, chapter, translationId));
        }
        onSendToScratchPad?.(blocks);
    }

    async function applyHighlight(colorValue: string) {
        if (pane.selectedVerses.length === 0) return;
        const records = planHighlight({
            book: bookId,
            chapter,
            verses: pane.selectedVerses,
            rows: pane.verses,
            color: colorValue,
            translation: translationId,
            visible: $state.snapshot(paneAnnotations),
        });
        const given = { chapter: `${bookName} ${chapter}`, translation: translationId, passage };
        await writeForSelection(async (verses) => {
            for (const r of records) await onSaveAnnotation(r);
            // Where it is, once that is no longer what the pane shows
            const elsewhere = given.translation !== translationId ? `of ${given.chapter} in ${given.translation} `
                : given.chapter !== `${bookName} ${chapter}` ? `of ${given.chapter} ` : '';
            announce(selectionMessage(verses, given.passage, `${elsewhere}highlighted`));
        }, 'The highlight could not be saved');
    }

    let selectionNotes = $derived(coveringAnnotations(chapter, pane.selectedVerses, allBookAnnotations, 'note'));

    /** One note: open it in edit mode. Several: open the sidebar so the user picks. */
    function editSelectionNote() {
        const only = selectionNotes.length === 1 ? selectionNotes[0].id : null;
        onOpenAnnotationSidebar();
        if (only) ui.requestNoteEdit(only);
        pane.selectedVerses = [];
    }

    // ─── Theme threading (issue #22) ──────────────────────────

    let themeInputOpen = $state(false);
    let themeInput = $state('');
    let knownThemes = $state<ThemeSummary[]>([]);

    async function openThemeInput() {
        themeInputOpen = !themeInputOpen;
        if (!themeInputOpen) return;
        await tick();
        // Not the autofocus attribute: Svelte leaves the focus where it is when something, here the button, has it
        themeField?.focus();
        knownThemes = await getThemes();
    }
    // It goes with the selection it was opened for, not on to the next one
    $effect(() => {
        if (pane.selectedVerses.length > 0) return;
        themeInputOpen = false;
        themeInput = '';
    });

    async function applyTheme() {
        const label = themeInput.trim();
        if (!label || pane.selectedVerses.length === 0) return;
        const slug = themeSlug(label);
        if (!slug) return;

        const tags = themeTagsForSelection({ book: bookId, chapter, verses: passage, label, slug, existing: allBookAnnotations });
        await writeForSelection(async () => {
            for (const t of tags) await onSaveAnnotation(t);
            toast.show(tags.length > 0 ? `Tagged with "${label}"` : `Already tagged with "${label}"`);
        }, `The tag "${label}" could not be saved`);
    }

    function closeThemeInput() {
        themeInputOpen = false;
        themeInput = '';
        themeButton?.focus();
    }

    // ─── Keyboard (issue #515) ────────────────────────────────
    // A toolbar is one Tab stop, the button last used, and the arrows move
    // along it.
    let toolbar: HTMLDivElement | undefined = $state();
    let themeButton: HTMLButtonElement | undefined = $state();
    let themeField: HTMLInputElement | undefined = $state();
    let stop: HTMLElement | undefined;

    const buttons = () => [...(toolbar?.querySelectorAll('button') ?? [])];
    function setStop(to: HTMLElement | undefined) {
        stop = to;
        for (const b of buttons()) b.tabIndex = b === to ? 0 : -1;
    }
    // The Edit note button comes and goes with the selection
    $effect(() => {
        void selectionNotes.length;
        void highlightColors;
        const all = buttons();
        setStop(all.find((b) => b === stop) ?? all[0]);
    });

    function handleToolbarKeys(e: KeyboardEvent) {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const all = buttons();
        const at = all.indexOf(e.target as HTMLButtonElement);
        const to = { ArrowRight: (at + 1) % all.length, ArrowLeft: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
        if (at === -1 || to === undefined) return;
        e.preventDefault();
        all[to].focus();
    }

    // The scratch pad is a drawer fixed over the right of the window, on top
    // of the text. Keep the toolbar out of the part of the column it covers.
    let dock: HTMLDivElement | undefined = $state();
    let padCover = $state(0);
    $effect(() => {
        const column = dock?.parentElement;
        if (!column || !scratchPad.isOpen) {
            padCover = 0;
            return;
        }
        const measure = () => {
            // Phones have no pad button; one left open there covers nearly the whole screen anyway
            if (matchMedia('(max-width: 768px)').matches) {
                padCover = 0;
                return;
            }
            const pad = document.querySelector<HTMLElement>('.scratch-pad');
            // offsetWidth, not the box: the pad is still sliding in when this first runs
            const padLeft = document.documentElement.clientWidth - (pad?.offsetWidth ?? 0);
            padCover = pad ? Math.max(0, Math.round(column.getBoundingClientRect().right - padLeft)) : 0;
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(column);
        window.addEventListener('resize', measure);
        return () => {
            observer.disconnect();
            window.removeEventListener('resize', measure);
        };
    });

    async function removeHighlightsOnSelection() {
        if (pane.selectedVerses.length === 0) return;
        // Erase only what this pane shows - another translation's
        // highlights on the same verses are not visible here.
        const toDelete = paneAnnotations.filter(a =>
            a.type === 'highlight' &&
            pane.selectedVerses.some(v => isVerseInAnnotation(chapter, v, a))
        );
        if (toDelete.length === 0) return onClear();
        // The toast says it
        await writeForSelection(() => onDeleteAnnotations(toDelete.map(a => a.id)), 'The highlight could not be removed');
    }
</script>

{#if pane.selectedVerses.length > 0}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="selection-dock" bind:this={dock} style:right="{padCover}px" onkeydown={(e) => {
        if (e.key !== 'Escape' || !themeInputOpen) return;
        // Only the theme field: the selection is what the next Escape clears (ReaderPane)
        e.preventDefault();
        closeThemeInput();
    }}>
        {#if themeInputOpen}
            <div class="theme-popover">
                <input
                    class="theme-input"
                    type="text"
                    placeholder="Theme, e.g. covenant"
                    bind:this={themeField}
                    bind:value={themeInput}
                    list="{uid}-themes"
                    onkeydown={(e) => { if (e.key === 'Enter') applyTheme(); }}
                />
                <datalist id="{uid}-themes">
                    {#each knownThemes as t}
                        <option value={t.label}>{t.count} tagged</option>
                    {/each}
                </datalist>
                <button class="theme-apply-btn" onclick={applyTheme} disabled={!themeInput.trim()}>Tag</button>
            </div>
        {/if}

        <!-- svelte-ignore a11y_interactive_supports_focus -->
        <div
            class="selection-toolbar"
            class:with-edit={selectionNotes.length > 0}
            role="toolbar"
            aria-label="Actions for {plural(count, 'selected verse')}"
            bind:this={toolbar}
            onkeydown={handleToolbarKeys}
            onfocusin={(e) => setStop(e.target as HTMLElement)}
        >
            <div class="toolbar-group">
                <span class="selection-count">{plural(count, 'verse')} selected</span>

                <div class="toolbar-divider"></div>

                <div class="color-picker">
                    {#each highlightColors as color}
                        <button
                            class="color-btn"
                            style="background-color: {color.value}"
                            aria-label="Highlight {color.name}"
                            title="Highlight {color.name}"
                            onclick={() => applyHighlight(color.value)}
                        ></button>
                    {/each}
                    <button
                        class="color-btn eraser-btn"
                        aria-label="Remove highlight"
                        title="Remove highlight"
                        onclick={removeHighlightsOnSelection}
                    >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                            <path d="M20 20H7L3 16l11-11 6 6-4 4" /><path d="M6.0001 10L14 18" />
                        </svg>
                    </button>
                </div>
            </div>

            <div class="toolbar-divider between-groups"></div>

            <div class="toolbar-group">
                <button class="action-btn" title="Write a note on the selected verses" onclick={onOpenAnnotationSidebar}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                    </svg>
                    <span class="action-label">Note</span>
                </button>

                {#if selectionNotes.length > 0}
                    <button class="action-btn" onclick={editSelectionNote} title="Edit the note on these verses">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M14 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9" />
                            <path d="M18.4 2.6a2 2 0 0 1 3 3L12 15l-4 1 1-4z" />
                        </svg>
                        <span class="action-label">{selectionNotes.length === 1 ? 'Edit note' : 'Edit notes'}</span>
                    </button>
                {/if}

                <button class="action-btn" class:active={themeInputOpen} aria-expanded={themeInputOpen} bind:this={themeButton} onclick={openThemeInput} title="Tag with a theme and thread it across the whole Bible">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                        <line x1="7" y1="7" x2="7.01" y2="7" />
                    </svg>
                    <span class="action-label">Theme</span>
                </button>

                <button class="action-btn" title="Copy the selected verses" onclick={copySelection}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                    <span class="action-label">Copy</span>
                </button>

                {#if onSendToScratchPad}
                    <button class="action-btn scratch-send" title="Quote the selected verses in the scratch pad" onclick={sendSelectionToScratchPad}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9l-5-6z" />
                            <path d="M16 3v6h5" />
                            <path d="M8 13h8M8 17h5" />
                        </svg>
                        <span class="action-label">Scratch</span>
                    </button>
                {/if}

                <button
                    class="action-btn"
                    title="Explore this verse's connections in the Scripture Graph"
                    onclick={() => goto(`/graph?verse=${bookId}.${chapter}.${pane.selectedVerses[0]}`)}
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="6" cy="6" r="3" /><circle cx="18" cy="18" r="3" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" />
                        <path d="M8.5 8.5l7 7" /><path d="M15.5 8.5l-7 7" /><path d="M8.5 6h7" /><path d="M6 8.5v7" />
                    </svg>
                    <span class="action-label">Graph</span>
                </button>

                <button class="action-btn" title="Clear the selection" onclick={onClear}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                    <span class="action-label">Clear</span>
                </button>
            </div>
        </div>
    </div>
{/if}

<style>
    /* Laid out in the pane's text column (ReaderPane's .reader-column), so it
       never covers the Study Rail and a split shows one per pane. The side
       padding keeps the toolbar var(--space-4) clear of the column's edges. */
    .selection-dock {
        container: selection-dock / inline-size;
        position: absolute;
        left: 0;
        right: 0;
        bottom: var(--space-6);
        padding: 0 var(--space-4);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--space-3);
        /* Above the text, which stacks nothing of its own; below the rail's
           menu (30), the passage picker and Layers menu (49+), the phone
           sheet and its scrim (80+), dialogs and toasts. */
        z-index: 20;
        pointer-events: none;
    }
    .selection-dock > * {
        pointer-events: auto;
    }

    .selection-toolbar {
        max-width: 100%;
        background: var(--color-bg-elevated);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-pill);
        box-shadow: var(--shadow-floating);
        padding: var(--space-2) var(--space-4);
        display: flex;
        align-items: center;
        gap: var(--space-3);
        animation: slideUp 0.2s ease-out;
    }

    /* The two halves only become boxes of their own when the toolbar wraps */
    .toolbar-group {
        display: contents;
    }

    @keyframes slideUp {
        from { opacity: 0; transform: translateY(20px); }
        to { opacity: 1; transform: translateY(0); }
    }

    .selection-count {
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 600;
        color: var(--color-text-secondary);
        white-space: nowrap;
    }

    .toolbar-divider {
        width: 1px;
        height: 20px;
        background: var(--color-border);
    }

    .color-picker {
        display: flex;
        gap: var(--space-2);
    }

    .color-btn {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        border: 2px solid transparent;
        cursor: pointer;
        transition: transform 0.1s;
    }
    .color-btn:hover {
        transform: scale(1.1);
        border-color: var(--color-text-primary);
    }

    .eraser-btn {
        background: var(--color-bg-surface) !important;
        border-color: var(--color-border-control) !important;
        color: var(--color-text-muted);
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .eraser-btn:hover {
        color: var(--color-danger);
        border-color: var(--color-danger) !important;
    }

    .theme-popover {
        max-width: 100%;
        display: flex;
        gap: var(--space-2);
        background: var(--color-bg-elevated);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-lg);
        padding: var(--space-2) var(--space-3);
        box-shadow: var(--shadow-lg);
    }
    .theme-input {
        width: 220px;
        min-width: 0;
        background: var(--color-bg);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-primary);
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        padding: var(--space-1) var(--space-2);
    }
    .theme-apply-btn {
        background: var(--color-accent);
        border: none;
        border-radius: var(--radius-sm);
        color: var(--color-on-accent, #fff);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 600;
        padding: var(--space-1) var(--space-3);
        cursor: pointer;
    }
    .theme-apply-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .action-btn.active {
        color: var(--color-accent);
    }
    .action-btn {
        display: flex;
        align-items: center;
        gap: var(--space-1);
        background: none;
        border: none;
        color: var(--color-text-secondary);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 500;
        cursor: pointer;
        padding: var(--space-1) var(--space-2);
        border-radius: var(--radius-sm);
        transition: background 0.1s;
    }
    .action-btn:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
    }

    /* The shared ring is a shadow, which forced colours do not draw */
    @media (forced-colors: active) {
        .selection-toolbar button:focus-visible {
            outline: 2px solid Highlight;
            outline-offset: 1px;
        }
    }

    /* The room is the dock's content box. Toolbar widths measured in Chrome
       with "150 verses selected", the widest count a chapter gives ("12
       verses selected" is 8px less): 826px with labels, 598px with icons
       only; with the Edit note button 930px and 642px. Each query is that
       width rounded up. Icons only keep the word for screen readers and a
       title for the tooltip. */
    @container selection-dock (width < 52rem) {
        .action-label {
            position: absolute;
            width: 1px;
            height: 1px;
            overflow: hidden;
            clip-path: inset(50%);
            white-space: nowrap;
        }
    }
    @container selection-dock (width < 58.5rem) {
        .with-edit .action-label {
            position: absolute;
            width: 1px;
            height: 1px;
            overflow: hidden;
            clip-path: inset(50%);
            white-space: nowrap;
        }
    }
    /* Still too narrow: count and colours on one row, the actions on the
       next. That first row needs 296px; below it the count goes above the
       colours rather than clip. */
    @container selection-dock (width < 37.5rem) {
        .selection-toolbar {
            flex-direction: column;
            gap: var(--space-2);
            padding: var(--space-2) var(--space-3);
            border-radius: var(--radius-lg);
        }
        .toolbar-group {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: center;
            gap: var(--space-2);
        }
        .between-groups {
            display: none;
        }
        /* A column narrower than the five swatches: they wrap rather than spill past the border, and so does the count */
        .color-picker {
            flex-wrap: wrap;
            justify-content: center;
        }
        .selection-count {
            white-space: normal;
            text-align: center;
        }
    }
    @container selection-dock (width < 40.5rem) {
        .selection-toolbar.with-edit {
            flex-direction: column;
            gap: var(--space-2);
            padding: var(--space-2) var(--space-3);
            border-radius: var(--radius-lg);
        }
        .with-edit .toolbar-group {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: center;
            gap: var(--space-2);
        }
        .with-edit .between-groups {
            display: none;
        }
        .with-edit .color-picker {
            flex-wrap: wrap;
            justify-content: center;
        }
        .with-edit .selection-count {
            white-space: normal;
            text-align: center;
        }
    }

    @media (max-width: 768px) {
        /* Phones keep one row that scrolls sideways, so no narrow modes */
        .selection-dock {
            container-type: normal;
            bottom: var(--space-4);
        }
        .selection-toolbar {
            width: 100%;
            justify-content: space-between;
            padding: var(--space-3) var(--space-4);
            border-radius: var(--radius-md);
            /* More actions than a phone is wide: scroll them instead of clipping. */
            overflow-x: auto;
        }
        .selection-toolbar > :global(*),
        .toolbar-group > :global(*) { flex-shrink: 0; }
    }
</style>
