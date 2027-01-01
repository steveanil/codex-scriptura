<script lang="ts">
    import { tick, untrack } from 'svelte';
    import { bookDisplayName, commentaryLemma, parseCommentaryMarkdown, sourceLocatorUrl, type CommentaryEntry, type ResourceDescriptor } from '@codex-scriptura/core';
    import { getCommentaryForChapter, getInstalledCommentaries } from '@codex-scriptura/db';
    import { getDataManifest, refreshDataManifest, commentaryCatalog } from '$lib/data-manifest';
    import { retryDataset } from '$lib/seed';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import {
        answerReader, choosePassage, chooseResource, joinReader, lemmaPreview, newPlace, passageNames, rangeLabel, readerLine, resolvePassage, samePlace, sameReader, sameTop, selectedPassages, takeBack,
        type CommentaryPlace, type LastChange, type ReaderPlace, type WentTo,
    } from '$lib/commentary-reading';
    import DatasetGate from './DatasetGate.svelte';
    import CommentaryContent from './CommentaryContent.svelte';
    import EmptyState from './ui/EmptyState.svelte';
    import InlineError from './ui/InlineError.svelte';

    /**
     * The Study Rail's commentary section (issues #366, #537): one passage
     * of one installed commentary at a time, under a passage bar, with the
     * chapter's outline one step away. Where it is reading is its own
     * (CommentaryPlace, rules in commentary-reading.ts): the reader's
     * selection moves it only while Following is on, and only to answer a
     * new verse. It reads the catalogue from the manifest and names no
     * commentary itself. Entries are queried only once the dataset's
     * receipt is present (DatasetGate), never on the table alone, because a
     * failed install can leave partial rows.
     */
    let {
        bookId,
        chapter,
        selectedVerses = [],
        wentTo = null,
        selectionReverts = 0,
        readerSettled = true,
        saved,
        onSave,
        onResource,
        focusWanted = false,
        onFocusSettled,
    }: {
        bookId: string;
        chapter: number;
        selectedVerses?: number[];
        /** The verse the reader last went to in this chapter. */
        wentTo?: WentTo | null;
        /** How many double-clicks' second clicks the reader has seen; when it changes with the selection, the selection was just put back as it was before the first click. */
        selectionReverts?: number;
        /** False while the reader's move is in flight: its book and chapter may still roll back. */
        readerSettled?: boolean;
        /** Read once, at mount. */
        saved?: CommentaryPlace;
        onSave?: (place: CommentaryPlace) => void;
        /** The current commentary's title, or null when there is none; said once the catalogue is read and on every change after. */
        onResource?: (title: string | null) => void;
        /** True while the host wants keyboard focus in here: the passage reference takes it as soon as there is one. */
        focusWanted?: boolean;
        /** The answer to `focusWanted`: true when the passage reference took focus, false when the list failed or is empty and there is none. */
        onFocusSettled?: (taken: boolean) => void;
    } = $props();
    const uid = $props.id();

    const readerNow = (): ReaderPlace => ({ book: bookId, chapter, verses: [...selectedVerses], wentTo });
    // The reader as last settled; a move in flight is ignored until it lands or rolls back
    let reader = $state.raw<ReaderPlace | null>(untrack(() => (readerSettled ? readerNow() : null)));
    // The revert count as it was when `reader` was taken, so the two always arrive together
    let readerReverts = untrack(() => selectionReverts);
    $effect(() => {
        if (readerSettled) {
            readerReverts = selectionReverts;
            reader = readerNow();
        }
    });

    let place = $state.raw<CommentaryPlace>(untrack(() => saved ?? newPlace(readerNow())));
    /** R2's verse that no passage covers, shown until the reader's next change or a move. */
    let uncovered = $state<number | null>(null);
    function set(next: CommentaryPlace, notice: number | null = null) {
        if (notice !== null) uncovered = notice;
        else if (next.passageId !== place.passageId || next.book !== place.book || next.chapter !== place.chapter || next.resourceId !== place.resourceId) uncovered = null;
        place = next;
    }

    type Listed = { datasetId: string; resource: ResourceDescriptor };
    let catalog = $state.raw<Listed[] | null>(null);
    let catalogFailed = $state<string | null>(null);
    /** What is new goes at the end: with none chosen the first is the one being read, and it must stay that. */
    const extend = (list: Listed[], more: Listed[]) => [...list, ...more.filter((m) => !list.some((c) => c.datasetId === m.datasetId))];
    // What is installed shows at once. The manifest is fetched, which can take long or fail, and adds the rest (issue #596)
    async function readList(ask: typeof getDataManifest) {
        const installed = getInstalledCommentaries();
        const known = (list: Listed[]) => { catalog = list; catalogFailed = null; };
        installed.then((held) => { if (held.length > 0) known(extend(catalog ?? [], held)); }, () => {});
        try {
            const m = await ask();
            const listed = m ? commentaryCatalog(m).map((c) => ({ datasetId: c.entry.id, resource: c.resource })) : await installed;
            // Its descriptors are the newer ones
            if (m || listed.length > 0) known(extend((catalog ?? []).map((c) => listed.find((l) => l.datasetId === c.datasetId) ?? c), listed));
            else if (catalog === null) catalogFailed = 'The library data could not be reached.';
        } catch (err) {
            if (catalog === null) catalogFailed = String(err);
        }
    }
    // Once when it opens, and again with a later run: the connection is back
    const running = $derived(datasetStatus.phase === 'enhancing');
    let read = false;
    $effect(() => {
        if (!running && read) return;
        read = true;
        untrack(() => { void readList(getDataManifest); });
    });
    let retryingList = $state(false);
    async function retryList() {
        if (retryingList) return;
        retryingList = true;
        await readList(refreshDataManifest);
        retryingList = false;
        if (!current) return;
        // The run that could not reach the library installed nothing either. From the manifest this list was
        // made of, so a deploy that lands now cannot put another text under what is said of this one
        if (!datasetStatus.isInstalled(current.datasetId)) void retryDataset(current.datasetId, getDataManifest);
        // The button goes away with the error
        focusRef();
    }
    // Another copy of a listed commentary can land under this list: by the Retry in its place, which asks for a new
    // manifest because a deploy renames the files, or by another tab. What is said of it is stored with the text
    const copies = new Map<string, string | undefined>();
    let listReads = 0;
    $effect(() => {
        let landed = false;
        for (const { datasetId: id } of catalog ?? []) {
            const copy = datasetStatus.copyOf(id);
            if (copies.has(id) && copy && copy !== copies.get(id)) landed = true;
            copies.set(id, copy);
        }
        if (!landed) return;
        const read = ++listReads;
        getInstalledCommentaries().then((held) => {
            if (read !== listReads || !catalog) return;
            const list = catalog.map((c) => held.find((h) => h.datasetId === c.datasetId) ?? c);
            if (JSON.stringify(list) !== JSON.stringify(catalog)) catalog = list;
        }, () => {});
    });
    const resourceId = $derived(place.resourceId);
    const current = $derived(catalog?.find((c) => c.resource.id === resourceId) ?? catalog?.[0] ?? null);
    const title = $derived(catalog === null ? undefined : (current?.resource.title ?? null));
    $effect(() => {
        const t = title;
        if (t !== undefined) untrack(() => onResource?.(t));
    });

    // Rows are shown only for the resource, book and chapter they were read for, so a pending or
    // late answer never puts one chapter's entries under another
    const panelBook = $derived(place.book);
    const panelChapter = $derived(place.chapter);
    const bookName = $derived(bookDisplayName(panelBook));
    const want = $derived(current && datasetStatus.isInstalled(current.datasetId) ? `${current.resource.id}|${panelBook}.${panelChapter}` : '');
    // An update replaces the entries under the reader; they are read again in place, with the old ones up until then
    const copy = $derived(current ? datasetStatus.copyOf(current.datasetId) : undefined);
    let loaded = $state<{ key: string; rows?: CommentaryEntry[]; error?: string } | null>(null);
    $effect(() => {
        void copy;
        const key = want, c = current, book = panelBook, ch = panelChapter;
        if (!key || !c) return;
        // The key does not say which copy was read, so the answer that counts is the one to the newest question
        let newest = true;
        getCommentaryForChapter(book, ch, c.resource.id).then(
            (rows) => {
                if (!newest) return;
                // The same passage again, with other words above the line being read: that line stays where it is.
                // Its paragraph is found by its text, since one may have come or gone above, or by its place if it changed itself
                const el = scroller, shown = view;
                const top = el && loaded?.key === key && entry && !outlineShown ? topBlock(el) : null;
                const words = top ? blocksOf(el!)[top.block].textContent : null;
                loaded = { key, rows };
                if (top) tick().then(() => {
                    if (view !== shown) return;
                    const blocks = blocksOf(el!);
                    const moved = blocks[top.block]?.textContent === words ? -1 : blocks.findIndex((b) => b.textContent === words);
                    // No height: the width is as it was, and a paragraph that changed itself is another length for that reason
                    toBlock(el!, { block: moved < 0 ? top.block : moved, offset: top.offset });
                });
            },
            (err) => { if (newest) loaded = { key, error: String(err) }; },
        );
        return () => { newest = false; };
    });
    const settled = $derived(loaded && loaded.key === want ? loaded : null);
    const entries = $derived(settled?.rows ?? []);

    /** What the reader's last answered change within the chapter left behind, for its next change only. */
    let last: LastChange | null = null;
    // The reader and revert count this effect last saw: a run for the entries alone is no reader change
    let seenReader: ReaderPlace | null = null;
    let seenReverts = readerReverts;

    // Answer the reader, and place the passage once the chapter's entries are in
    $effect(() => {
        const r = reader, rows = settled?.rows ?? null;
        untrack(() => {
            if (topTimer) commitTop();
            let next = rows ? resolvePassage(place, r, rows) : place;
            let notice: number | null = null;
            const changed = r !== seenReader;
            // A new reader object can say nothing new
            const moved = changed && !!r && !sameReader(seenReader, r);
            const reverted = changed && readerReverts !== seenReverts;
            const prior = changed ? last : null;
            if (changed) {
                seenReader = r;
                seenReverts = readerReverts;
                last = null;
            }
            const back = reverted && prior && r ? takeBack(next, r, prior) : null;
            if (back) next = back;
            else if (r) {
                const before = next;
                ({ place: next, uncovered: notice } = answerReader(next, r, rows));
                const answered = before.answered;
                if (next.answered !== answered && next.book === before.book && next.chapter === before.chapter && answered && answered.book === before.book && answered.chapter === before.chapter) {
                    last = { left: before, verses: answered.verses };
                }
            }
            if (next !== place || notice !== null) set(next, notice);
            // The notice belongs to the reader's latest change: a new one that sets none takes it away,
            // while a run for the entries alone may set it but never takes it away
            if (notice === null && moved) uncovered = null;
        });
    });

    // On arrival in a chapter the place still names the passage read before it, which is not on show until the
    // chapter's entries have settled where the panel goes
    const passageId = $derived(place.arriving ? null : place.passageId);
    const index = $derived(entries.findIndex((e) => e.id === passageId));
    const entry = $derived(index >= 0 ? entries[index] : null);
    const selected = $derived(selectedPassages(place, reader, entries));
    const line = $derived(readerLine(place, reader, entries));
    // An open outline stays while another commentary's entries are read, so its selector is never torn down;
    // on arrival it waits for the entries, as it always has
    const outlineShown = $derived(place.outline ? (settled ? !settled.error : loaded !== null) : !!settled?.rows && entries.length === 0);
    const hasProvenance = $derived(entries.some((e) => e.excerpts?.length));
    // The source the passage being read was printed in: the record whose url its own page link starts with,
    // else every source of the commentary, so a work read from several volumes never names just one
    const sources = $derived.by(() => {
        const all = current?.resource.provenance ?? [];
        const page = entry?.source ? sourceLocatorUrl(entry.source) : null;
        const from = page ? all.find((p) => page === p.url || page.startsWith(p.url.endsWith('/') ? p.url : `${p.url}/`)) : undefined;
        return from ? [from] : all;
    });

    const label = (e: CommentaryEntry) => rangeLabel(e.startRef, e.endRef);
    const names = $derived(passageNames(entries, (e) => e.heading ?? label(e)));
    const nameOf = (e: CommentaryEntry) => names.get(e.id) ?? e.heading ?? label(e);
    const byId = (id: string) => entries.find((e) => e.id === id);
    const pages = (s: NonNullable<CommentaryEntry['source']>) => (s.pageStart ? `p. ${s.pageStart}${s.pageEnd && s.pageEnd !== s.pageStart ? `-${s.pageEnd}` : ''}` : 'Scan');

    const lemma = $derived(entry ? commentaryLemma(entry.content) : null);
    // An excerpt is a paragraph: a "## Verse" heading or a second quote is not one
    const excerptCount = (e: CommentaryEntry) => parseCommentaryMarkdown(e.content).filter((b) => b.type === 'paragraph').length;
    const hasExcerpts = $derived(entry ? excerptCount(entry) > 0 : false);
    let lemmaOpen = $state(false);
    // Whether the lemma overflows two lines; only then is there a toggle
    let lemmaLong = $state(false);
    let lemmaEl = $state<HTMLElement>();
    let lemmaMore = $state<HTMLButtonElement>();
    let lemmaLess = $state<HTMLButtonElement>();
    // Each lemma button replaces the other, so focus moves to the one that takes its place.
    // "Show less" sits under the whole lemma: reaching it must not scroll the text just opened away.
    async function setLemmaOpen(open: boolean) {
        lemmaOpen = open;
        await tick();
        if (open) lemmaLess?.focus({ preventScroll: true });
        else lemmaMore?.focus();
    }
    $effect(() => {
        // The element is reused from passage to passage, so a new passage is measured again
        void entry?.id;
        const el = lemmaEl;
        if (!el) { lemmaLong = false; return; }
        const measure = () => { if (!untrack(() => lemmaOpen)) lemmaLong = el.scrollHeight > el.clientHeight + 1; };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    });
    // On a phone the lemma shows at the sheet's full stop only (#566). When it comes or goes with the reader
    // scrolled into the passage, the scroll moves by its height so the line being read stays where it was.
    // At the top of the passage nothing moves: going to the full stop, the lemma appears above the text.
    let lemmaBox = $state<HTMLElement>();
    $effect(() => {
        const box = lemmaBox, el = scroller;
        if (!box || !el || typeof ResizeObserver === 'undefined') return;
        const textTop = () => {
            const text = box.nextElementSibling;
            return text ? text.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0;
        };
        let shown = box.offsetHeight > 0;
        let at = textTop();
        const watch = new ResizeObserver(() => {
            const now = box.offsetHeight > 0, top = textTop();
            if (now !== shown && el.scrollTop > 0) el.scrollTop += top - at;
            shown = now;
            at = textTop();
        });
        watch.observe(box);
        return () => watch.disconnect();
    });
    const next = $derived(index >= 0 && index < entries.length - 1 ? entries[index + 1] : null);
    // The selected passage the foot names: the next one after this, else the first other
    const otherSelected = $derived.by(() => {
        const others = selected.filter((id) => id !== passageId);
        const after = others.find((id) => entries.findIndex((e) => e.id === id) > index);
        const id = after ?? others[0];
        return id ? byId(id) ?? null : null;
    });
    const outlineRows = $derived(entries.map((e) => {
        const l = commentaryLemma(e.content);
        return { e, lemma: l === null ? null : lemmaPreview(l), count: excerptCount(e) };
    }));
    const announcement = $derived(entry ? `${nameOf(entry)}, passage ${index + 1} of ${entries.length}` : '');

    let refButton = $state<HTMLButtonElement>();
    const focusRef = () => tick().then(() => refButton?.focus());
    $effect(() => {
        if (!focusWanted || (catalog === null && !catalogFailed)) return;
        untrack(() => {
            refButton?.focus();
            onFocusSettled?.(!!refButton);
        });
    });
    function go(id: string, focus = false) {
        last = null;
        set(choosePassage(place, id));
        if (focus) focusRef();
    }
    function step(by: -1 | 1) {
        const to = entries[index + by];
        if (to) go(to.id);
    }
    function toggleOutline() {
        if (!settled?.rows || entries.length === 0) return;
        // The view changes at once, and a scroll that has not rested yet would be dropped with it
        commitTop();
        set({ ...place, outline: !place.outline });
        if (place.outline) tick().then(() => currentRow()?.focus({ preventScroll: true }));
    }
    // The outline is one Tab stop: the row of the passage being read, or the one the arrows have gone to
    let rowStop = $state<string | null>(null);
    const currentRow = () => scroller?.querySelector<HTMLElement>('.outline-row.current');
    function onRowKey(e: KeyboardEvent) {
        const row = (e.currentTarget as HTMLElement).parentElement!;
        const to = { ArrowDown: row.nextElementSibling, ArrowUp: row.previousElementSibling, Home: row.parentElement!.firstElementChild, End: row.parentElement!.lastElementChild }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        to?.querySelector<HTMLElement>('.outline-row')?.focus();
    }
    // One Escape closes one thing. A menu or dialog closes itself, and may have by the time this listener runs, so
    // whether one is open is looked up before any of them, as ReaderPane does.
    let escapeTaken = false;
    function beforeEscape(e: KeyboardEvent) {
        if (e.key === 'Escape') escapeTaken = !!document.querySelector('[role="dialog"], [role="menu"]');
    }
    function closeOutlineOnEscape(e: KeyboardEvent) {
        if (e.key !== 'Escape' || escapeTaken || !place.outline || !outlineShown || !panel?.contains(e.target as Node)) return;
        e.preventDefault();
        toggleOutline();
        focusRef();
    }
    function toggleFollow() {
        last = null;
        if (place.following) { uncovered = null; set({ ...place, following: false }); }
        else set(reader ? joinReader(place, reader, settled?.rows ?? null, true) : { ...place, following: true });
    }
    function goThere() {
        last = null;
        if (reader) set(joinReader(place, reader, settled?.rows ?? null, false));
        // The line holding the button goes away with the move
        focusRef();
    }

    // ─── Scroll: a move starts at the top, a return restores the block that was at the top ───
    let panel = $state<HTMLDivElement>();
    let scroller = $state<HTMLDivElement>();
    const blocksOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.entry .commentary > p, .entry .commentary > blockquote, .entry .commentary > h4')];
    /** The block at the top of the view and how far it is scrolled past; null at the very top. */
    function topBlock(el: HTMLElement): CommentaryPlace['top'] {
        if (el.scrollTop <= 0) return null;
        const viewTop = el.getBoundingClientRect().top;
        const blocks = blocksOf(el);
        const i = blocks.findIndex((b) => b.getBoundingClientRect().bottom > viewTop);
        if (i < 0) return null;
        const box = blocks[i].getBoundingClientRect();
        return { block: i, offset: Math.round(viewTop - box.top), height: box.height };
    }
    /** The same line: as far into the block as it was, whatever its height is now. A gap above the block is no part of it. */
    function toBlock(el: HTMLElement, { block, offset, height }: NonNullable<CommentaryPlace['top']>) {
        const box = blocksOf(el)[block]?.getBoundingClientRect();
        if (box) el.scrollTop += box.top - el.getBoundingClientRect().top + (height && offset > 0 ? offset * box.height / height : offset);
    }
    /** The outline opens at the passage being read: its row in the middle of the view, unless the first screen has it. */
    function toRow(el: HTMLElement) {
        const row = currentRow()?.getBoundingClientRect(), box = el.getBoundingClientRect();
        if (row && row.bottom > box.bottom) el.scrollTop += row.top - box.top - Math.max(0, (box.height - row.height) / 2);
    }
    const view = $derived(`${want}|${entry?.id ?? ''}|${outlineShown}`);
    let outlineWasShown = false;
    $effect(() => {
        void view;
        const el = scroller;
        if (!el) return;
        untrack(() => {
            const outlineOpened = outlineShown && !outlineWasShown;
            outlineWasShown = outlineShown;
            rowStop = null;
            lemmaOpen = false;
            // A scroll read before the view changed belongs to the old view
            clearTimeout(topTimer);
            topTimer = undefined;
            pendingTop = undefined;
            const top = place.top;
            if (!top || outlineShown || !entry) {
                restoring = false;
                el.scrollTop = 0;
                if (outlineOpened) tick().then(() => toRow(el));
                return;
            }
            // Until the block is back in place, a scroll event is the old view's
            restoring = true;
            tick().then(() => {
                toBlock(el, top);
                restoring = false;
            });
        });
    });
    // The top block is read on every scroll and kept once the scroll rests
    let pendingTop: CommentaryPlace['top'] | undefined;
    let topTimer: ReturnType<typeof setTimeout> | undefined;
    let restoring = false;
    function onScroll() {
        const el = scroller;
        if (!el || restoring || outlineShown || !entry) return;
        pendingTop = topBlock(el);
        clearTimeout(topTimer);
        topTimer = setTimeout(commitTop, 150);
    }
    function commitTop() {
        clearTimeout(topTimer);
        topTimer = undefined;
        if (pendingTop === undefined) return;
        const top = pendingTop;
        pendingTop = undefined;
        if (!sameTop(top, place.top)) place = { ...place, top };
    }

    // ─── Saving: a copy goes to the tab whenever a field really changes, and once more on the way out ───
    let lastSaved: CommentaryPlace | null = untrack(() => saved ?? null);
    function save() {
        if (!onSave || samePlace(place, lastSaved)) return;
        lastSaved = place;
        onSave(place);
    }
    $effect(() => {
        void place;
        untrack(save);
    });
    $effect(() => () => {
        if (topTimer) commitTop();
        save();
    });
</script>

{#snippet arrow(d: string)}
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path {d} /></svg>
{/snippet}

<svelte:window onkeydowncapture={beforeEscape} onkeydown={closeOutlineOnEscape} />

<div class="commentary-panel" bind:this={panel}>
    {#if catalogFailed || catalog === null || !current}
        <div class="panel-state">
            {#if catalogFailed}
                <InlineError message="The commentary list could not be read." detail={catalogFailed} onRetry={retryList} retrying={retryingList} />
            {:else if catalog === null}
                <p class="note" role="status">Loading the commentary list</p>
            {:else}
                <EmptyState message="This build carries no commentary yet." />
            {/if}
        </div>
    {:else}
        <nav class="passage-bar" aria-label="Commentary passage">
            <button class="bar-btn passage-prev" aria-label="Previous passage" title="Previous passage" aria-disabled={index <= 0 ? 'true' : undefined} onclick={() => { if (index > 0) step(-1); }}>{@render arrow('M15 18l-6-6 6-6')}</button>
            <button
                class="passage-ref"
                bind:this={refButton}
                aria-expanded={outlineShown}
                aria-controls={outlineShown ? `${uid}-outline` : undefined}
                title="Passages in {bookName} {panelChapter}"
                onclick={toggleOutline}
            >
                <span class="ref-text">
                    <span class="ref-name">{entry ? nameOf(entry) : `${bookName} ${panelChapter}`}</span>
                    {#if entries.length && index >= 0}
                        <span class="ref-place" aria-hidden="true">{index + 1}/{entries.length}</span><span class="visually-hidden">, passage {index + 1} of {entries.length}</span>
                    {/if}
                </span>
                {@render arrow(outlineShown ? 'M18 15l-6-6-6 6' : 'M6 9l6 6 6-6')}
            </button>
            <button class="bar-btn passage-next" aria-label="Next passage" title="Next passage" aria-disabled={next ? undefined : 'true'} onclick={() => { if (next) step(1); }}>{@render arrow('M9 18l6-6-6-6')}</button>
            <button class="bar-btn follow-toggle" aria-pressed={place.following} aria-label="Follow the reader's selection" title={place.following ? "Following the reader's selection" : "Not following the reader's selection"} onclick={toggleFollow}>Follow</button>
        </nav>
        {#if line?.kind === 'elsewhere' && reader}
            <p class="reader-line"><span class="line-words">Reader is at {bookDisplayName(reader.book)} {reader.chapter}.</span> <button class="go-there" onclick={goThere}>Go there</button></p>
        {:else if line?.kind === 'selected'}
            {@const sel = byId(line.passageId)}
            <p class="reader-line"><span class="line-words">Selected: {sel ? nameOf(sel) : ''}.</span> <button class="go-there" onclick={goThere}>Go there</button></p>
        {:else if uncovered !== null && place.following}
            <p class="reader-line" role="status"><span class="line-words">Nothing in this commentary covers verse {uncovered}.</span></p>
        {/if}
        <p class="visually-hidden" aria-live="polite">{announcement}</p>
        <div class="passage-scroll" bind:this={scroller} onscroll={onScroll}>
            <DatasetGate datasets={current.datasetId} label={current.resource.title} skeleton="text" lines={6}>
                {#if settled?.error}
                    <InlineError message={`The commentary on ${bookName} ${panelChapter} could not be read.`} detail={settled.error} />
                {:else if outlineShown}
                    <div class="passage-outline" id="{uid}-outline">
                        <header class="resource">
                            <h3>{current.resource.title}</h3>
                            {#if catalog.length > 1}
                                <label class="resource-pick">
                                    <span>Commentary</span>
                                    <select value={current.resource.id} onchange={(e) => { last = null; set(chooseResource(place, (e.currentTarget as HTMLSelectElement).value)); }}>
                                        {#each catalog as c (c.resource.id)}<option value={c.resource.id}>{c.resource.title}</option>{/each}
                                    </select>
                                </label>
                            {/if}
                            <details class="about">
                                <summary>About this text</summary>
                                <p class="byline">{[current.resource.author, current.resource.publisher].filter(Boolean).join(', ')}</p>
                                <!-- The separator is an expression: Svelte trims plain spaces at the edge of a block -->
                                <p class="byline">
                                    {current.resource.license.name}{#if sources.length}{sources.length === 1 ? ' · source: ' : ' · sources: '}{/if}{#each sources as p, i (p.sourceId)}{i ? ', ' : ''}<a href={p.url} target="_blank" rel="noopener noreferrer">{p.name}</a>{/each}
                                </p>
                                {#if current.resource.description}<p class="note description">{current.resource.description}</p>{/if}
                                {#if hasProvenance}
                                    <p class="note provenance-note">
                                        A margin citation is the OCR's reading unless it is marked as checked against the page; each excerpt links to the page it was read from.
                                    </p>
                                {/if}
                            </details>
                        </header>
                        {#if !settled?.rows}
                            <p class="note">Loading {current.resource.title}</p>
                        {:else if entries.length === 0}
                            <EmptyState message={`This commentary has nothing on ${bookName} ${panelChapter}.`} />
                        {:else}
                            <ol class="outline-list">
                                {#each outlineRows as row (row.e.id)}
                                    {@const isSelected = selected.includes(row.e.id)}
                                    <li>
                                        <button class="outline-row" class:current={row.e.id === passageId} data-entry={row.e.id} aria-current={row.e.id === passageId ? 'true' : undefined} tabindex={row.e.id === (rowStop ?? passageId) ? 0 : -1} onfocus={() => (rowStop = row.e.id)} onkeydown={onRowKey} onclick={() => go(row.e.id, true)}>
                                            <span class="row-head">
                                                <span class="row-ref">{nameOf(row.e)}</span>
                                                {#if isSelected}<span class="row-mark" aria-hidden="true" title="Covers a verse selected in the Bible text">selected</span><span class="visually-hidden">, selected in the Bible</span>{/if}
                                                <span class="row-count">{row.count === 1 ? '1 excerpt' : `${row.count} excerpts`}</span>
                                            </span>
                                            {#if row.lemma}<span class="row-lemma">{row.lemma}</span>{/if}
                                        </button>
                                    </li>
                                {/each}
                            </ol>
                        {/if}
                    </div>
                {:else if entry}
                    <section class="entry" data-entry={entry.id} aria-label={nameOf(entry)}>
                        {#if lemma}
                            <div class="lemma" class:open={lemmaOpen} bind:this={lemmaBox}>
                                <blockquote class="lemma-text" id="{uid}-lemma" bind:this={lemmaEl}>{lemma}</blockquote>
                                {#if lemmaLong && !lemmaOpen}
                                    <!-- Laid over the clamped text, so the whole lemma takes the tap and no row is added -->
                                    <button class="lemma-more" aria-expanded="false" aria-controls="{uid}-lemma" aria-label="Show all of the passage text" title="Show all of the passage text" bind:this={lemmaMore} onclick={() => setLemmaOpen(true)}></button>
                                {:else if lemmaLong}
                                    <button class="lemma-less" aria-expanded="true" aria-controls="{uid}-lemma" bind:this={lemmaLess} onclick={() => setLemmaOpen(false)}>Show less</button>
                                {/if}
                            </div>
                        {/if}
                        {#if hasExcerpts}
                            <CommentaryContent content={entry.content} excerpts={entry.excerpts} source={entry.source} from={lemma === null ? 0 : 1} />
                        {:else}
                            <p class="note no-excerpts">No commentary is recorded under this passage.</p>
                        {/if}
                        <footer class="passage-foot">
                            {#if entry.source}
                                <a class="foot-link scan-link" href={sourceLocatorUrl(entry.source)} target="_blank" rel="noopener noreferrer">{pages(entry.source)}</a>
                            {/if}
                            {#if otherSelected || next}
                                <div class="foot-navs">
                                    {#if otherSelected}
                                        <button class="foot-link foot-nav" onclick={() => go(otherSelected.id, true)}>{selected.includes(passageId ?? '') ? 'Also selected' : 'Selected'}: {nameOf(otherSelected)}</button>
                                    {/if}
                                    {#if next}
                                        <button class="foot-link foot-nav" onclick={() => go(next.id, true)}>Next: {nameOf(next)}{@render arrow('M9 18l6-6-6-6')}</button>
                                    {/if}
                                </div>
                            {/if}
                        </footer>
                    </section>
                {/if}
            </DatasetGate>
        </div>
    {/if}
</div>

<style>
    /* The rail body clips its content: the bar stays put and only the passage scrolls */
    .commentary-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; box-sizing: border-box; }
    .panel-state { padding: var(--space-3) var(--space-4); }

    .passage-bar {
        flex: none;
        display: flex;
        align-items: center;
        gap: var(--space-1);
        min-height: 40px;
        padding: var(--space-1) var(--space-2);
        box-sizing: border-box;
        border-bottom: 1px solid var(--color-border);
    }
    .bar-btn, .passage-ref {
        display: flex;
        align-items: center;
        justify-content: center;
        min-width: 32px;
        min-height: 32px;
        padding: 0;
        background: none;
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        color: var(--color-text-secondary);
        cursor: pointer;
        transition: color var(--transition-fast), background var(--transition-fast);
    }
    .bar-btn { flex: none; }
    .bar-btn:hover:not([aria-disabled='true']), .passage-ref:hover { color: var(--color-text-primary); background: var(--color-bg-hover); }
    .bar-btn[aria-disabled='true'] { opacity: 0.35; cursor: default; }
    .passage-ref {
        flex: 1;
        min-width: 0;
        gap: var(--space-2);
        justify-content: flex-start;
        padding: 0 var(--space-2);
        font-family: var(--font-mono, monospace);
        font-size: 0.75rem;
        font-weight: 600;
        color: var(--color-text-primary);
    }
    /* One line tall: when the name and the count do not both fit, the count wraps to a
       second line that is clipped away, and only a name too long on its own ends in an ellipsis */
    .ref-text {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-wrap: wrap;
        align-content: flex-start;
        column-gap: var(--space-2);
        height: 1.5em;
        line-height: 1.5em;
        overflow: hidden;
    }
    .ref-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ref-place { flex: none; white-space: nowrap; font-weight: 400; color: var(--color-text-secondary); }
    .passage-ref svg { flex: none; margin-left: auto; color: var(--color-text-secondary); }
    .follow-toggle { padding: 0 var(--space-2); font-family: var(--font-ui); font-size: 0.75rem; font-weight: 500; }
    .follow-toggle[aria-pressed='true'] { color: var(--color-text-primary); background: var(--color-accent-subtle); border-color: var(--color-accent); }
    .follow-toggle[aria-pressed='false'] { border-color: var(--color-border); }

    .reader-line {
        flex: none;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 var(--space-2);
        margin: 0;
        padding: var(--space-1) var(--space-4);
        font-size: 0.75rem;
        color: var(--color-text-secondary);
        border-bottom: 1px solid var(--color-border);
    }
    .go-there, .foot-link {
        padding: 0;
        background: none;
        border: none;
        font: inherit;
        color: var(--color-accent);
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
    }
    /* Links at the foot that move the panel look like the bar's buttons, not like the link to the scan.
       The small radius keeps the corners tappable: Chrome gives a point outside a rounded corner to the parent. */
    .foot-nav {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        min-height: 28px;
        padding: 0 var(--space-2);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        color: var(--color-text-primary);
        text-decoration: none;
        transition: color var(--transition-fast), background var(--transition-fast);
    }
    .foot-nav:hover { background: var(--color-bg-hover); }
    /* The passage buttons are one group at the right, so a button that wraps stays at the right too */
    .foot-navs { margin-left: auto; display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: baseline; gap: var(--space-1) var(--space-4); }

    .passage-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: var(--space-3) var(--space-4) var(--space-6); }

    .lemma { position: relative; margin: 0 0 var(--space-3); }
    .lemma-text {
        margin: 0;
        padding-left: var(--space-3);
        border-left: 2px solid var(--color-border);
        font-size: var(--font-size-sm);
        line-height: 1.6;
        color: var(--color-text-secondary);
    }
    .lemma:not(.open) .lemma-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
    .lemma-more { position: absolute; inset: 0; padding: 0; background: none; border: none; border-radius: var(--radius-sm); cursor: pointer; }
    .lemma:has(.lemma-more:hover) .lemma-text { border-left-color: var(--color-accent); }
    .lemma-less {
        margin-top: var(--space-1);
        padding: 0;
        background: none;
        border: none;
        font: inherit;
        font-size: 0.75rem;
        color: var(--color-accent);
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
    }

    .passage-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: var(--space-1) var(--space-4);
        margin-top: var(--space-4);
        padding-top: var(--space-3);
        border-top: 1px solid var(--color-border);
        font-family: var(--font-mono, monospace);
        font-size: 0.75rem;
    }

    .resource h3 { margin: 0; font-size: var(--font-size-base, 1rem); font-weight: 600; }
    .byline, .note { margin: var(--space-1) 0 0; font-size: 0.75rem; color: var(--color-text-secondary); }
    .description { margin: var(--space-2) 0 0; line-height: 1.5; }
    .provenance-note { margin: var(--space-2) 0 0; padding: var(--space-2) var(--space-3); border-left: 2px solid var(--color-border); }
    .resource { margin-bottom: var(--space-3); }
    .resource-pick { display: flex; align-items: center; gap: var(--space-2); margin-top: var(--space-2); font-size: 0.75rem; color: var(--color-text-secondary); }
    .about { margin-top: var(--space-2); }
    .about summary { font-size: 0.75rem; color: var(--color-text-secondary); cursor: pointer; }
    .no-excerpts { margin: 0; }
    a { color: var(--color-accent); text-decoration: underline; text-underline-offset: 2px; }

    .outline-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--color-border); }
    .outline-row {
        display: flex;
        flex-direction: column;
        gap: 2px;
        width: 100%;
        padding: var(--space-2) var(--space-2);
        background: none;
        border: none;
        border-bottom: 1px solid var(--color-border);
        border-left: 2px solid transparent;
        text-align: left;
        font: inherit;
        color: var(--color-text-primary);
        cursor: pointer;
    }
    .outline-row:hover { background: var(--color-bg-hover); }
    .outline-row.current { border-left-color: var(--color-accent); background: var(--color-accent-subtle); }
    .row-head { display: flex; align-items: baseline; gap: var(--space-2); }
    .row-ref { font-family: var(--font-mono, monospace); font-size: 0.75rem; font-weight: 600; }
    /* Echoes the outline a selected verse has in the Bible text, and is not the current row's fill */
    .row-mark { flex: none; padding: 0 4px; font-size: 0.6875rem; line-height: 1.4; white-space: nowrap; color: var(--color-text-primary); border: 1px solid var(--color-accent); border-radius: var(--radius-xs); }
    .row-count { margin-left: auto; font-size: 0.75rem; color: var(--color-text-secondary); white-space: nowrap; }
    .row-lemma { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: 0.75rem; line-height: 1.5; color: var(--color-text-secondary); }

    /* Phones: every control on the bar, and each link at the foot, is a 44px target with room of its own */
    @media (max-width: 768px) {
        .passage-bar { min-height: 45px; padding: 0 var(--space-1); gap: 2px; }
        .reader-line:has(.go-there) { padding-block: 0; }
        /* At the sheet's peek stop (#566) the lemma waits for the full stop: on a small phone it would take
           the first view, and the reader above the sheet shows Scripture already */
        :global(.study-rail:not(.sheet-full)) .passage-scroll { padding-top: var(--space-1); }
        /* The lemma's ResizeObserver keeps the line being read in place; the browser's own anchoring would move it twice */
        .passage-scroll { overflow-anchor: none; }
        :global(.study-rail:not(.sheet-full)) .lemma { display: none; }
        .bar-btn, .passage-ref { min-width: 44px; min-height: 44px; }
        .go-there { min-height: 44px; }
        .lemma-less { display: flex; align-items: center; min-width: 44px; min-height: 44px; margin-top: 0; }
        .passage-foot, .foot-navs { align-items: stretch; gap: var(--space-1) var(--space-4); }
        .passage-foot { padding-top: 0; }
        .foot-link { display: flex; align-items: center; min-width: 44px; min-height: 44px; }
    }
    /* The scroller's minimum, which the sheet's peek grows to hold (StudyRail): two lines at the default text
       size, within 45vh; under 20em wide (enlarged text; 20em is 320px at the default size) 72px, which is two
       lines at 150 percent and one at 200. */
    @media (max-width: 768px) {
        .commentary-panel { height: auto; flex: 1 1 auto; }
        .passage-scroll { flex: 1 1 0px; min-height: 48px; }
    }
    @media (max-width: 768px) and (width < 20em) {
        .passage-scroll { min-height: 72px; }
    }
    /* A phone on its side (StudyRail): the reader line sits beside the bar, not under it. Its words take
       two short lines before they are cut; its button never is. */
    @media (min-width: 480px) and (max-width: 768px) and (max-height: 480px) {
        .commentary-panel:has(> .reader-line) {
            display: grid;
            grid-template: auto minmax(0, 1fr) / fit-content(62%) minmax(0, 1fr);
        }
        /* So a long name is cut at its share of the row, rather than pushing the line's button out of it */
        .passage-bar { min-width: 0; }
        /* Its size comes from the row alone, so a long passage never asks the sheet to grow */
        .commentary-panel:has(> .reader-line) .passage-scroll { grid-column: 1 / -1; contain: size; }
        .reader-line { flex-wrap: nowrap; padding: 0 var(--space-2); }
        .line-words { min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; line-height: 1.3; }
        .go-there { flex: none; min-width: 44px; }
    }
</style>
