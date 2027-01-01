<script lang="ts">
    import { onDestroy, onMount, tick, untrack } from 'svelte';
    import { resolveActiveTranslation } from '$lib/utils/activeTranslation';
    import { readInstalledTranslations } from '$lib/translation-capabilities';
    import { page } from '$app/state';
    import { afterNavigate } from '$app/navigation';
    import { toast } from '$lib/stores/toast.svelte';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import { getSavedSearches, saveSearch, deleteSavedSearch, parseStrongsQuery, getTopicById } from '@codex-scriptura/db';
    import type { Translation, SavedSearch } from '@codex-scriptura/core';
    import type { Testament } from '$lib/search/fulltext';
    import { SearchIndexSet } from '$lib/search/index-set.svelte';
    import { ANNOTATIONS_QUERY_KEY, parseSearchUrl, searchHref, type SearchMode } from '$lib/search/urlState';
    import { LatestOnly } from '$lib/utils/latestOnly';
    import InlineError from '$lib/components/ui/InlineError.svelte';
    import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
    import type { SegmentOption } from '$lib/components/ui/segmented';
    import FullTextResults from '$lib/components/search/FullTextResults.svelte';
    import SearchStatus from '$lib/components/search/SearchStatus.svelte';
    import WordStudyResults from '$lib/components/search/WordStudyResults.svelte';
    import TopicsResults from '$lib/components/search/TopicsResults.svelte';
    import AnnotationResults from '$lib/components/search/AnnotationResults.svelte';

    // The shell (issue #364): the query, the mode and the filters that every
    // mode shares, saved searches and deep links. Each mode owns its own
    // results and runs its search when `seq` is bumped, or once when it
    // mounts after a mode switch.

    // ── Search mode ───────────────────────────────────────
    // The standalone Lexicon mode was folded into Word Study (issue #27):
    // mode=lexicon deep links and saved searches map to concordance.
    let searchMode = $state<SearchMode>('fulltext');
    // Four modes today; at five the SegmentedControl becomes a dropdown on
    // its own (issue #252), so morphology (#32) and boolean search can join.
    const MODE_OPTIONS: SegmentOption<SearchMode>[] = [
        { value: 'fulltext', label: 'Full Text', title: 'Best-matching verses for a phrase' },
        { value: 'concordance', label: 'Word Study', title: 'Every occurrence of a word, or the verses of a Strong\'s number' },
        { value: 'topics', label: 'Topics', title: 'Nave\'s topical index' },
        { value: 'annotations', label: 'Annotations', title: 'Your notes, highlights and theme tags' },
    ];
    const TESTAMENT_OPTIONS: SegmentOption<Testament>[] = [
        { value: 'all', label: 'All' }, { value: 'OT', label: 'OT', title: 'Old Testament' }, { value: 'NT', label: 'NT', title: 'New Testament' }, { value: 'AP', label: 'AP', title: 'Apocrypha' },
    ];

    // ── Shared query state ────────────────────────────────
    let query = $state('');
    let includeVariants = $state(false);
    let testamentFilter = $state<Testament>('all');
    let availableTranslations = $state<Translation[]>([]);
    let translationsLoaded = $state(false);
    let selectedTranslations = $state<string[]>(['KJV']);
    let savedSearches = $state<SavedSearch[]>([]);

    /** Bumped whenever the active mode should run its search. */
    let seq = $state(0);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let topics = $state<ReturnType<typeof TopicsResults>>();
    // A search restored from an address; anything the user does takes the screen back
    const linkRun = new LatestOnly();
    onDestroy(() => {
        linkRun.cancel();
        if (debounceTimer) clearTimeout(debounceTimer);
    });

    // ── Indexes ───────────────────────────────────────────
    // Full Text reads them; the pills and the placeholder show their state.
    const indexes = new SearchIndexSet();
    $effect(() => {
        if (!translationsLoaded) return;
        const ids = [...selectedTranslations];
        untrack(() => indexes.sync(ids));
    });
    // A translation can land, be replaced or go behind the open page (issue
    // #562). The page then takes up the new flags at once and the new text's
    // index when it is built; what is on screen is not cleared meanwhile.
    let translationsSeen: string | null = null;
    $effect(() => {
        const copies = datasetStatus.translationCopies;
        if (!translationsLoaded) return;
        const changed = translationsSeen !== null && translationsSeen !== copies;
        translationsSeen = copies;
        if (changed) untrack(() => { void followTranslations(); });
    });
    async function followTranslations() {
        try {
            availableTranslations = await readInstalledTranslations();
            defaultTranslations = defaultSelection();
            const installed = new Set(availableTranslations.map((t) => t.id));
            const kept = selectedTranslations.filter((id) => installed.has(id));
            if (kept.length < selectedTranslations.length) {
                // Removed in another tab: left selected it would answer nothing, and may not even have a pill to take it off
                selectedTranslations = kept.length > 0 ? kept : [...defaultTranslations];
                if (query.trim()) runSearch();
                await tick();
            }
            await indexes.renew();
        } catch (err) {
            console.warn('[search] Could not re-read the installed translations:', err);
        }
    }
    let anyIndexBuilding = $derived(indexes.anyBuilding(selectedTranslations));
    let allIndexesReady = $derived(indexes.allReady(selectedTranslations));
    let failedIndexes = $derived(indexes.failed(selectedTranslations));
    onDestroy(() => indexes.releaseAll());

    // ── Search dispatch ───────────────────────────────────
    function runSearch() {
        seq += 1;
    }

    /** Debounced search: typing and filter pills both go through here. */
    function scheduleSearch() {
        if (debounceTimer) clearTimeout(debounceTimer);
        const delay = searchMode === 'concordance' ? 400 : 150;
        debounceTimer = setTimeout(runSearch, delay);
    }

    function switchMode(mode: SearchMode) {
        linkRun.cancel();
        pendingTopic = null;
        searchMode = mode;
        runSearch();
    }

    function clearQuery() {
        linkRun.cancel();
        query = '';
        runSearch();
    }

    /** From a Word Study group or lexicon card: the full concordance of a Strong's number. */
    function openOccurrences(strongsId: string) {
        linkRun.cancel();
        query = strongsId;
        switchMode('concordance');
    }

    function toggleTranslation(id: string) {
        linkRun.cancel();
        if (selectedTranslations.includes(id)) {
            if (selectedTranslations.length === 1) return; // Keep at least one
            selectedTranslations = selectedTranslations.filter((t) => t !== id);
        } else {
            selectedTranslations = [...selectedTranslations, id];
        }
        if (query.trim()) scheduleSearch();
    }

    function setTestamentFilter(f: Testament) {
        linkRun.cancel();
        testamentFilter = f;
        // An empty query lists every annotation, so the testament filter applies to it too
        if (query.trim() || searchMode === 'annotations') scheduleSearch();
    }

    // ── Saved searches ────────────────────────────────────
    async function handleSave() {
        if (!query.trim()) return;
        const search: SavedSearch = {
            id: crypto.randomUUID(),
            query: query.trim(),
            translationIds: [...selectedTranslations],
            testamentFilter,
            created: Date.now(),
            mode: searchMode,
            includeVariants,
        };
        await saveSearch(search);
        savedSearches = await getSavedSearches();
        toast.show('Search saved');
    }

    async function handleDeleteSaved(id: string) {
        const record = $state.snapshot(savedSearches.find((s) => s.id === id));
        await deleteSavedSearch(id);
        savedSearches = await getSavedSearches();
        if (!record) return;
        toast.show('Saved search deleted', {
            action: {
                label: 'Undo',
                run: async () => {
                    await saveSearch(record);
                    savedSearches = await getSavedSearches();
                },
            },
        });
    }

    function applySavedSearch(s: SavedSearch) {
        linkRun.cancel();
        pendingTopic = null;
        query = s.query;
        // A saved search may reference translations removed since it was
        // saved (issue #238) - restore only what is still installed.
        const installed = new Set(availableTranslations.map((t) => t.id));
        const restorable = s.translationIds.filter((id) => installed.has(id));
        selectedTranslations = restorable.length > 0 ? restorable : selectedTranslations;
        if (s.mode) {
            // Saved lexicon searches predate the fold into Word Study (issue #27)
            searchMode = s.mode === 'lexicon' ? 'concordance' : s.mode;
        }
        if (s.includeVariants !== undefined) {
            includeVariants = s.includeVariants;
        }
        runSearch();
    }

    // A topic deep link that arrives before the topical index is installed
    // (first run, or the index mid-refresh) finds nothing at mount. It is
    // kept and opened when the index lands, not dropped (issue #457).
    // `query` is the query the link carried, empty for a bare ?topic= link.
    let pendingTopic = $state<{ id: string; query: string } | null>(null);
    let openTopicId = $state<string | null>(null);

    /**
     * Opens a topic; a bare ?topic= link has no query, so it takes the topic's name.
     * `isCurrent` turns false once a newer link or the user owns the screen; a stale open writes nothing.
     */
    async function openTopic(id: string, queryFromName: boolean, isCurrent: () => boolean): Promise<boolean> {
        const topic = await getTopicById(id);
        if (!topic || !isCurrent()) return false;
        if (queryFromName) query = topic.name;
        runSearch();
        await tick();
        if (!isCurrent()) return false;
        topics?.showTopic(topic);
        return true;
    }

    $effect(() => {
        const pending = pendingTopic;
        if (!pending || !datasetStatus.isInstalled('naves-topics')) return;
        untrack(() => {
            pendingTopic = null;
            // The index can land long after mount; by then the user may have
            // typed or moved to another mode, and the link must not replace that
            if (searchMode === 'topics' && query.trim() === pending.query) void openTopic(pending.id, !pending.query, linkRun.begin());
        });
    });

    // ── The address (issue #513) ──────────────────────────
    // Mirrored when a search is dispatched (`seq`) or a discrete piece of
    // state changes, never per keystroke: browsers rate-limit replaceState.
    // SvelteKit's own replaceState is shallow routing and Back would land on
    // the URL the page loaded with, so this uses the history API directly,
    // as the reader does, keeping SvelteKit's entry in history.state.
    let urlReady = $state(false);
    let defaultTranslations: string[] = ['KJV'];

    /** KJV when installed, else the first installed; with nothing installed, what was the default before. */
    function defaultSelection(): string[] {
        const id = resolveActiveTranslation(undefined, availableTranslations.map((t) => t.id)).id;
        return id ? [id] : defaultTranslations;
    }

    function writeAddress() {
        // A topic still waiting for the index stays in the address until the user types
        const pending = pendingTopic;
        const topic = openTopicId ?? (pending && query.trim() === pending.query ? pending.id : null);
        const href = searchHref(
            { query, mode: searchMode, topic, testament: testamentFilter, translations: selectedTranslations, variants: includeVariants },
            { translations: defaultTranslations },
        );
        const stored = searchMode === 'annotations' && query.trim() ? query.trim() : null;
        if (href === location.pathname + location.search && stored === storedAnnotationsQuery()) return;
        let entry = history.state;
        if (stored !== storedAnnotationsQuery()) {
            entry = { ...entry };
            if (stored) entry[ANNOTATIONS_QUERY_KEY] = stored;
            else delete entry[ANNOTATIONS_QUERY_KEY];
        }
        history.replaceState(entry, '', href);
    }

    /** The Annotations query kept on the current history entry, out of the address. */
    function storedAnnotationsQuery(): string | null {
        const value: unknown = history.state?.[ANNOTATIONS_QUERY_KEY];
        return typeof value === 'string' && value ? value : null;
    }

    $effect(() => {
        void seq;
        void searchMode;
        void testamentFilter;
        void selectedTranslations.join(',');
        void includeVariants;
        void openTopicId;
        void pendingTopic;
        if (!urlReady) return;
        untrack(writeAddress);
    });

    /**
     * The search an address describes: a deep link, a bookmark, or Back to
     * one (see urlState.ts for the legacy link shapes). Resolves once a
     * topic it names is open, or kept pending for the topical index.
     */
    async function applyLink(params: URLSearchParams) {
        const isCurrent = linkRun.begin();
        // A search typed just before must not fire over the restored one
        if (debounceTimer) clearTimeout(debounceTimer);
        const link = parseSearchUrl(params);
        pendingTopic = null;
        // As with a saved search: only what is still installed. None of it
        // installed, or none named, means the default selection.
        const installed = new Set(availableTranslations.map((t) => t.id));
        const restorable = (link.translations ?? []).filter((id) => installed.has(id));
        selectedTranslations = restorable.length > 0 ? restorable : [...defaultTranslations];
        testamentFilter = link.testament;
        includeVariants = link.variants;
        searchMode = link.mode;
        // An address in Annotations mode carries no words; the entry may hold them.
        // One that does carry q was built on purpose and is honoured.
        query = link.mode === 'annotations' && !link.query ? storedAnnotationsQuery() ?? '' : link.query;
        if (link.topic) {
            const opened = await openTopic(link.topic, !link.query, isCurrent);
            if (!isCurrent()) return;
            if (!opened) pendingTopic = { id: link.topic, query: link.query };
        } else {
            runSearch();
        }
        urlReady = true;
    }

    // A navigation to this route while it is on screen (the sidebar's Search
    // link, or Back and Forward between two searches) does not remount it.
    // The navigation that mounted it is ignored: onMount reads that one.
    let linksReady = false;
    afterNavigate(({ to, type }) => {
        if (!linksReady || to?.route.id !== '/search') return;
        // An address with a search is applied. A bare one is the empty search
        // when Back or Forward lands on it; the bare Search link keeps what is on screen.
        if (to.url.search) void applyLink(to.url.searchParams);
        else if (type === 'popstate') void applyLink(new URLSearchParams());
        else if (urlReady) writeAddress();
    });

    /** What is installed could not be read, so no search of a text can say anything. */
    let listFailed = $state(false);

    onMount(readLibrary);

    async function readLibrary() {
        listFailed = false;
        try {
            // Installed translations only (issue #238) - catalog-only records
            // (not yet downloaded via the Translation Manager) can't be searched.
            availableTranslations = await readInstalledTranslations();
            savedSearches = await getSavedSearches();
        } catch (err) {
            console.error('[search] Could not read the installed translations:', err);
            listFailed = true;
            return;
        }
        defaultTranslations = defaultSelection();
        selectedTranslations = [...defaultTranslations];

        // A bare /search leaves alone whatever was typed while this loaded
        const restoring = page.url.search ? applyLink(page.url.searchParams) : undefined;
        linksReady = true;
        translationsLoaded = true;
        await restoring;
        urlReady = true;
    }
</script>

<svelte:head>
    <title>Search - Codex Scriptura</title>
</svelte:head>

<div class="search-page">
    <div class="search-container">
        <div class="search-header">
            <h1 class="search-title">Search Scripture</h1>

            <!-- Mode switcher: Alt+M cycles it from anywhere on the page -->
            <div class="mode-row">
                <SegmentedControl id="search-mode" label="Search mode" options={MODE_OPTIONS} value={searchMode} onchange={switchMode} shortcut="Alt+M" />
                <kbd class="mode-kbd" title="Next search mode">Alt M</kbd>
            </div>

            <!-- One-line explanation of the active mode (known-issues #29) -->
            <p class="mode-desc">
                {#if searchMode === 'fulltext'}
                    Find the most relevant verses for a phrase or topic, best matches first.
                {:else if searchMode === 'concordance'}
                    See every occurrence of one word, grouped by the original Hebrew or Greek word behind it, or the verses that carry a Strong&rsquo;s number (H7225).
                {:else if searchMode === 'topics'}
                    Browse curated verse lists by subject from Nave&rsquo;s Topical Bible - 5,300 topics, 78,000 references.
                {:else}
                    Find your own notes, highlights and theme tags. Start with #tag to keep one tag, or leave it empty to list everything.
                {/if}
            </p>

            <!-- Search input -->
            <div class="search-input-wrap">
                <svg class="search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
                </svg>
                <input
                    type="text"
                    class="search-input"
                    placeholder={searchMode === 'concordance'
                        ? 'One word (love), Strong\'s number (H7225), or lemma (agape)…'
                        : searchMode === 'topics'
                            ? 'A subject: forgiveness, faith, prayer…'
                            : searchMode === 'annotations'
                                ? 'A word from your notes or highlighted verses, or #tag…'
                            : allIndexesReady
                                ? `Search phrases and topics across ${selectedTranslations.join(', ')}…`
                                : anyIndexBuilding
                                    ? 'Building index…'
                                    : failedIndexes.length > 0 ? 'Search index failed to build' : 'Loading…'}
                    bind:value={query}
                    oninput={() => { linkRun.cancel(); scheduleSearch(); }}
                    id="search-input"
                />
                {#if query}
                    <button class="search-clear" onclick={clearQuery} aria-label="Clear search" title="Clear search">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                {/if}
                {#if query.trim()}
                    <button class="save-btn" onclick={handleSave} title="Save this search" aria-label="Save search">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                    </button>
                {/if}
            </div>

            <!-- Saved searches -->
            {#if savedSearches.length > 0}
                <div class="saved-searches">
                    <span class="data-label">Saved</span>
                    <div class="saved-pills">
                        {#each savedSearches as s (s.id)}
                            <div class="saved-pill">
                                <button class="saved-pill-text" onclick={() => applySavedSearch(s)} title="Re-run this search">
                                    {s.query}
                                    {#if s.testamentFilter !== 'all'}
                                        <span class="saved-pill-meta">{s.testamentFilter}</span>
                                    {/if}
                                </button>
                                <button class="saved-pill-delete" onclick={() => handleDeleteSaved(s.id)} aria-label="Delete saved search" title="Delete saved search">×</button>
                            </div>
                        {/each}
                    </div>
                </div>
            {/if}

            <!-- Filters (translation/testament scoping does not apply to the topical index) -->
            {#if searchMode !== 'topics'}
            <div class="filters-bar">
                <div class="filter-group">
                    <span class="data-label">Testament</span>
                    <SegmentedControl size="sm" label="Testament" options={TESTAMENT_OPTIONS} value={testamentFilter} onchange={setTestamentFilter} />
                </div>

                <!-- Annotations carry their own translation; the pills choose nothing there -->
                {#if availableTranslations.length > 1 && searchMode !== 'annotations'}
                    <div class="filter-group">
                        <span class="data-label">Translations</span>
                        <div class="filter-pills">
                            {#each availableTranslations as t (t.id)}
                                <button
                                    class="filter-pill translation-pill"
                                    class:active={selectedTranslations.includes(t.id)}
                                    class:building={indexes.isBuilding(t.id)}
                                    onclick={() => toggleTranslation(t.id)}
                                    title={t.coverage ? `${t.name}: ${t.coverage} (in-progress translation)` : t.name}
                                >
                                    {t.coverage ? `${t.abbreviation} (partial)` : t.abbreviation}
                                    {#if indexes.isBuilding(t.id)}
                                        <span class="pill-spinner"></span>
                                    {/if}
                                </button>
                            {/each}
                        </div>
                    </div>
                {/if}
            </div>
            {/if}

            <!-- Variant toggle (Word Study only; meaningless for Strong's IDs) -->
            {#if searchMode === 'concordance' && !parseStrongsQuery(query)}
                <label class="variant-toggle">
                    <input
                        type="checkbox"
                        bind:checked={includeVariants}
                        onchange={() => { linkRun.cancel(); if (query.trim()) runSearch(); }}
                    />
                    Match word variants (loved, loves, loveth…)
                </label>
            {/if}
        </div>

        <!-- Results: one component per mode, each owning its results -->
        <div class="search-results">
            {#if searchMode === 'topics'}
                <TopicsResults bind:this={topics} {query} {seq} onTopicChange={(id) => (openTopicId = id)} />
            {:else if searchMode === 'annotations'}
                <AnnotationResults {query} {seq} testament={testamentFilter} />
            <!-- Until the page knows what is installed, a search would look in the default translation or in none,
                 and say that the words do not occur. During an update the list can take seconds. -->
            {:else if listFailed}
                <InlineError message="The translations on this device could not be read, so nothing was searched." onRetry={readLibrary} />
            {:else if !translationsLoaded && query.trim()}
                <SearchStatus loading>
                    <p>Waiting for the list of translations…</p>
                </SearchStatus>
            {:else if translationsLoaded && availableTranslations.length === 0}
                <SearchStatus>
                    <p>No translation is installed, so there is nothing to search.</p>
                </SearchStatus>
            {:else if searchMode === 'concordance'}
                <WordStudyResults
                    {query}
                    {seq}
                    testament={testamentFilter}
                    translations={selectedTranslations}
                    available={availableTranslations}
                    {includeVariants}
                    onOpenOccurrences={openOccurrences}
                />
            {:else}
                <FullTextResults {query} {seq} testament={testamentFilter} translations={selectedTranslations} {indexes} available={availableTranslations} />
            {/if}
        </div>
    </div>
</div>

<style>
    .search-page {
        display: flex;
        justify-content: center;
        min-height: 100vh;
        padding: var(--space-8) var(--space-6);
    }

    .search-container {
        width: 100%;
        max-width: 720px;
    }

    .search-header {
        margin-bottom: var(--space-6);
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
    }

    .search-title {
        font-size: var(--font-size-display);
        font-weight: 700;
    }

    /* ── Input ── */
    .search-input-wrap {
        position: relative;
        display: flex;
        align-items: center;
    }

    .search-icon {
        position: absolute;
        left: var(--space-4);
        color: var(--color-text-muted);
        pointer-events: none;
    }

    /* The query field carries the visual weight on this page (issue
       #252): taller, larger type, a raised surface. The mode switcher
       beside it is a quiet segmented control. */
    .search-input {
        width: 100%;
        height: 52px;
        padding: 0 72px 0 48px;
        background: var(--color-bg-elevated);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-md);
        color: var(--color-text-primary);
        font-family: var(--font-ui);
        font-size: var(--font-size-lg);
        outline: none;
        transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
    }
    .search-input::placeholder { color: var(--color-text-muted); }

    .search-clear, .save-btn {
        position: absolute;
        background: none;
        border: none;
        color: var(--color-text-muted);
        cursor: pointer;
        padding: 6px;
        border-radius: 50%;
        display: flex;
        transition: all var(--transition-fast);
    }
    .search-clear { right: 44px; }
    .search-clear:hover { background: var(--color-bg-hover); color: var(--color-text-primary); }

    .save-btn { right: var(--space-2); }
    .save-btn:hover { background: var(--color-accent-subtle); color: var(--color-accent); }

    /* ── Saved searches ── */
    .saved-searches {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
    }

    .saved-pills {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-2);
    }

    .saved-pill {
        display: inline-flex;
        align-items: center;
        background: var(--color-bg-surface);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-pill);
        overflow: hidden;
    }

    .saved-pill-text {
        background: none;
        border: none;
        padding: 3px var(--space-2);
        color: var(--color-text-secondary);
        font-size: var(--font-size-xs);
        font-weight: 500;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: var(--space-1);
        transition: color var(--transition-fast);
    }
    .saved-pill-text:hover { color: var(--color-accent); }

    .saved-pill-meta {
        background: var(--color-accent-subtle);
        color: var(--color-text-primary);
        padding: 1px 4px;
        border-radius: var(--radius-sm);
        font-size: var(--font-size-2xs);
        font-weight: 700;
    }

    .saved-pill-delete {
        background: none;
        border: none;
        border-left: 1px solid var(--color-border-control);
        padding: 3px var(--space-2);
        color: var(--color-text-muted);
        font-size: var(--font-size-sm);
        cursor: pointer;
        line-height: 1;
        transition: color var(--transition-fast);
    }
    .saved-pill-delete:hover { color: var(--color-danger); }

    /* ── Filters ── */
    .filters-bar {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-4);
        align-items: center;
    }

    .filter-group {
        display: flex;
        align-items: center;
        gap: var(--space-2);
    }

    .filter-pills {
        display: flex;
        gap: 4px;
    }

    .filter-pill {
        padding: 4px var(--space-3);
        background: var(--color-bg-surface);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-pill);
        color: var(--color-text-secondary);
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        font-weight: 500;
        cursor: pointer;
        transition: all var(--transition-fast);
        display: flex;
        align-items: center;
        gap: var(--space-1);
    }
    .filter-pill:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
    }
    .filter-pill.active {
        background: var(--color-accent);
        border-color: var(--color-accent);
        color: var(--color-on-accent, #fff);
        font-weight: 600;
    }

    .pill-spinner {
        display: inline-block;
        width: 8px;
        height: 8px;
        border: 1.5px solid currentColor;
        border-top-color: transparent;
        border-radius: 50%;
        animation: spin 0.7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    /* ── Results ── */
    .search-results {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
    }

    /* ── Mode switcher ── */
    .mode-row {
        display: flex;
        align-items: center;
        gap: var(--space-3);
    }
    .mode-kbd {
        padding: 0 var(--space-1);
        background: var(--color-bg-surface);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-xs);
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        color: var(--color-text-muted);
        line-height: 1.6;
    }

    /* Four modes overrun a phone-width column at the default segment
       padding; there is no Alt key to hint at there either */
    @media (max-width: 480px) {
        .mode-row :global(.segmented) { width: 100%; }
        .mode-row :global(.segment) { flex: 1; padding: 0 var(--space-2); }
        .mode-kbd { display: none; }
    }

    .mode-desc {
        margin: calc(-1 * var(--space-1)) 0 0;
        color: var(--color-text-muted);
        font-size: var(--font-size-xs);
    }

    /* ── Variant toggle ── */
    .variant-toggle {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2);
        font-size: var(--font-size-sm);
        color: var(--color-text-secondary);
        cursor: pointer;
        user-select: none;
    }
    .variant-toggle input { cursor: pointer; }
</style>
