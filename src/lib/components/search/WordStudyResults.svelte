<script lang="ts">
    import { untrack } from 'svelte';
    import { strongsReach, strongsSearch, parseStrongsQuery, getLexiconEntry, searchLexicon } from '@codex-scriptura/db';
    import { compareCanonical, countsOccurrences, strongsIndexDatasetId } from '@codex-scriptura/core';
    import type { Translation, ConcordanceSearchResult, LexicalMatch, LexiconEntry, LemmaGroup, LemmaSearchResult } from '@codex-scriptura/core';
    import type { Testament } from '$lib/search/fulltext';
    import { searchWord, searchWordByLemma } from '$lib/search/concordance';
    import { highlightSurfaces } from '$lib/search/highlight';
    import { buildWordPattern } from '$lib/search/config';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import { groupCountLabel, groupsByOriginal, sortGroups, strongsCountLine, strongsLimitNote, strongsSearchNote, strongsShortNote, untaggedGroupText, wordStudyNote, type Capabilities, type Short } from '$lib/search/capabilityNotes';
    import { searchHref } from '$lib/search/urlState';
    import { readCatalog } from '$lib/translation-capabilities';
    import SearchStatus from './SearchStatus.svelte';
    import VerseResultCard from './VerseResultCard.svelte';
    import type { LexiconMatch } from '@codex-scriptura/db';
    import { escapeRegex } from '@codex-scriptura/core';

    /**
     * Word Study mode: every occurrence of an English word, grouped by the
     * Strong's lemma behind it when an aligned translation is selected
     * (issue #27), or the full concordance of a Strong's number. The shell
     * bumps `seq` when a search should run; a lexicon or Strong's postings
     * dataset landing behind a live reader (issue #244) re-runs it on its own.
     */
    let {
        query,
        testament,
        translations,
        available,
        includeVariants,
        seq,
        onOpenOccurrences,
    }: {
        query: string;
        testament: Testament;
        /** Selected translation ids. */
        translations: string[];
        /** Every installed translation; decides which are tagged and aligned. */
        available: Translation[];
        includeVariants: boolean;
        seq: number;
        /** Jump to the full concordance of a Strong's number (all renderings). */
        onOpenOccurrences: (strongsId: string) => void;
    } = $props();

    let results = $state<ConcordanceSearchResult[]>([]);
    let searching = $state(false);
    let totalVerses = $derived(results.length);
    // Result lists are paged (issue #165): "lord" or H3068 is thousands of
    // cards, and mounting them in one flush froze the page for seconds.
    const PAGE_SIZE = 50;
    let flatVisible = $state(PAGE_SIZE);
    let groupVisible = $state<Record<string, number>>({});
    function visibleIn(key: string): number {
        return groupVisible[key] ?? PAGE_SIZE;
    }
    function showMoreInGroup(key: string) {
        groupVisible = { ...groupVisible, [key]: visibleIn(key) + PAGE_SIZE };
    }
    // Strong's-number queries: the matched lexicon entry shown above the
    // results, an explanatory note when the search had to leave the user's
    // selected translations, and which translations the results came from
    // (drives the per-result translation badge).
    let strongsEntry = $state<LexiconEntry | null>(null);
    let strongsNote = $state<string | null>(null);
    let targets = $state<string[]>([]);
    // How the numbers of the translations that answered were assigned
    // (issue #576): some can say which verses match but not how often.
    let answering = $state.raw<Capabilities[]>([]);
    let allCounted = $derived(answering.every((t) => countsOccurrences(t.strongsTagging)));
    // The translations that have the number searched for in far fewer verses
    // than the original (issue #599), and an installed one that has more.
    let short = $state.raw<Short[]>([]);
    let fuller = $state.raw<{ label: string; href: string } | null>(null);
    // In a word study, the numbers whose concordance falls as short
    let shortNumbers = $state.raw<ReadonlySet<string>>(new Set());
    // The translations searched whose index is not here, and whether it is on its way: that can change while the note is read
    let unindexed = $state.raw<string[]>([]);
    let indexNote = $derived.by(() => {
        const state = (id: string) => datasetStatus.state(strongsIndexDatasetId(id));
        const coming = unindexed.filter((id) => state(id) === 'loading');
        const missing = unindexed.filter((id) => state(id) === 'failed' || state(id) === 'absent');
        return [
            coming.length > 0 && `The Strong's index for ${coming.join(', ')} is still installing and has not been searched yet.`,
            missing.length > 0 && `The Strong's index for ${missing.join(', ')} is not on this device, so it was not searched.`,
        ].filter(Boolean).join(' ');
    });
    // A number that no translation was searched for: the notes say why, and that is not "none"
    let unsearched = $derived(parseStrongsQuery(query) !== null && answering.length === 0 && !!(strongsNote || indexNote));
    let flatCount = $derived(strongsCountLine(results, answering, short));
    function countIn(result: ConcordanceSearchResult): number {
        const t = answering.find((a) => a.id === result.verse.translationId);
        return countsOccurrences(t?.strongsTagging) && !short.some((s) => s.id === t?.id) ? result.hitCount ?? 0 : 0;
    }

    // Lemma grouping (issue #27): groupedMode distinguishes "grouped search
    // ran" from the flat fallback for untagged translations. expandedGroups
    // is reassigned (never mutated) so Svelte's $state tracks it.
    let groupedMode = $state(false);
    let lemmaGroups = $state<LemmaGroup[]>([]);
    let groupedTotals = $state<{ hits: number; verses: number; shared: number } | null>(null);
    let expandedGroups = $state<Set<string>>(new Set());
    let lexiconExtras = $state<LexiconMatch[]>([]);
    let expandedExtraId = $state<string | null>(null);
    let taggedGroupCount = $derived(lemmaGroups.filter((g) => g.strongsId !== null).length);

    // The datasets this mode answers from, as one string that changes only
    // when one of them lands, is replaced or leaves.
    let datasetsKey = $derived.by(() => {
        const postings = [...datasetStatus.installed].filter((id) => id.startsWith('strongs-index:')).sort().map((id) => `${id}@${datasetStatus.copyOf(id)}`);
        return [datasetStatus.copyOf('lexicon-hebrew'), datasetStatus.copyOf('lexicon-greek'), ...postings].join();
    });

    // Generation counter (the idea behind utils/latestOnly.ts): pill
    // toggles re-run the search immediately, and a slower older run must not
    // overwrite a newer run's results after it resolves (issue #159).
    let generation = 0;

    $effect(() => {
        void seq;
        void datasetsKey;
        untrack(() => { void run(); });
    });

    function reset() {
        results = [];
        flatVisible = PAGE_SIZE;
        groupVisible = {};
        strongsEntry = null;
        strongsNote = null;
        answering = [];
        short = [];
        fuller = null;
        unindexed = [];
        shortNumbers = new Set();
        groupedMode = false;
        lemmaGroups = [];
        groupedTotals = null;
        expandedGroups = new Set();
        lexiconExtras = [];
        expandedExtraId = null;
    }

    async function run() {
        const q = query.trim();
        if (!q) {
            reset();
            return;
        }
        const gen = ++generation;
        searching = true;
        reset();
        try {
            await search(q, gen);
        } finally {
            // A stale run must not clear the spinner the newer run owns; a
            // thrown query must not leave it spinning forever (issue #158).
            if (gen === generation) searching = false;
        }
    }

    async function search(q: string, gen: number) {
        const strongsId = parseStrongsQuery(q);
        const tagged = available.filter((t) => t.strongs).map((t) => t.id);
        // Lemma GROUPING needs word-alignment spans, not just verse-level
        // lemmas: the WEB is tagged (derived, issue #134) but not aligned,
        // so it answers Strong's-number queries yet can't attribute an
        // English word to a lemma. Nor can one tagged per word type when the
        // word is a small one like "the" (issue #576).
        const aligned = available.filter((t) => groupsByOriginal(t, q)).map((t) => t.id);
        const selected = available.filter((t) => translations.includes(t.id));
        const byId = (ids: string[]) => ids.flatMap((id) => available.find((t) => t.id === id) ?? []);

        let merged: ConcordanceSearchResult[];
        if (strongsId) {
            // Strong's-number query: search lemma tokens instead of English
            // text. Only tagged translations can answer; when none of the
            // user's selected translations are tagged, fall back to every
            // tagged one and say so rather than showing zero results. All of
            // them, not just one: no single translation's tagging is complete.
            // A selected translation that cannot answer is always named.
            let chosen = translations.filter((t) => tagged.includes(t));
            const fellBack = chosen.length === 0;
            if (fellBack) chosen = tagged;
            const downloadable = chosen.length === 0
                ? (await readCatalog()).filter((t) => t.strongs).map((t) => t.id)
                : [];
            if (gen !== generation) return;
            // Postings arrive after their translation's verses; until then that translation cannot answer
            unindexed = chosen.filter((tid) => !datasetStatus.isInstalled(strongsIndexDatasetId(tid)));
            targets = chosen.filter((tid) => !unindexed.includes(tid));
            answering = byId(targets);
            strongsNote = [
                strongsSearchNote(selected, targets, fellBack, downloadable, unindexed.length > 0),
                strongsLimitNote(answering),
            ].filter(Boolean).join(' ') || null;
            const entry = (await getLexiconEntry(strongsId)) ?? null;
            const perTranslation = await Promise.all(answering.map((t) => strongsSearch(t.id, strongsId, testament, t.strongsTagging)));
            const reach = await Promise.all(tagged.map(async (id) => ({ id, ...(await strongsReach(id, [strongsId])).get(strongsId) })));
            if (gen !== generation) return;
            strongsEntry = entry;
            short = reach.flatMap(({ id, verses, inOriginal }) => (chosen.includes(id) && inOriginal ? [{ id, verses: verses ?? 0, inOriginal }] : []));
            if (short.length > 0) {
                strongsNote = [strongsShortNote(strongsId, short), strongsNote].filter(Boolean).join(' ');
                const most = reach.reduce((a, b) => ((b.verses ?? 0) > (a.verses ?? 0) ? b : a));
                if (most.verses && !chosen.includes(most.id)) {
                    fuller = {
                        label: `See ${most.verses === 1 ? 'the verse' : `the ${most.verses.toLocaleString('en-US')} verses`} in ${most.id}`,
                        href: searchHref({ query: strongsId, mode: 'concordance', topic: null, testament: 'all', translations: [most.id], variants: false }, { translations: [] }),
                    };
                }
            }
            merged = perTranslation.flat();
        } else {
            const groupTargets = translations.filter((t) => aligned.includes(t));
            if (groupTargets.length > 0) {
                // Lemma-grouped word study (issue #27): every occurrence of
                // the English word, grouped by the Strong's lemma behind it,
                // with the lexicon entry as the group header.
                groupedMode = true;
                targets = groupTargets;
                answering = byId(groupTargets);
                strongsNote = wordStudyNote(selected, groupTargets, aligned, q);
                const perTranslation = await Promise.all(
                    answering.map((t) => searchWordByLemma(t.id, q, includeVariants, testament, t.strongsTagging)),
                );
                if (gen !== generation) return;
                const combined = mergeLemmaResults(perTranslation);
                lemmaGroups = sortGroups(combined.groups, answering);
                groupedTotals = { hits: combined.totalHits, verses: combined.totalVerses, shared: combined.sharedHits };
                if (combined.groups.length === 1) {
                    expandedGroups = new Set([groupKey(combined.groups[0])]);
                }
                // The retired Lexicon tab lives on here: gloss, transliteration
                // and lemma matches ("mercy", agape, nephesh, λόγος) whose
                // lemma didn't already appear as a group above.
                const covered = new Set(combined.groups.map((g) => g.strongsId));
                const glossPattern = buildWordPattern(q, includeVariants);
                const lexResults = (await searchLexicon(q, { gloss: glossPattern ?? undefined, otherSpellings: !isWordOfTheText(q, combined.groups) }))
                    .filter((e) => !covered.has(e.strongsNumber));
                if (gen !== generation) return;
                // Eight as typed, then eight that only a looser spelling matches
                const asTyped = lexResults.filter((e) => !e.otherSpelling).slice(0, 8);
                const listed = new Set(asTyped.map((e) => e.id));
                const extras = [...asTyped, ...lexResults.filter((e) => e.otherSpelling && !listed.has(e.id)).slice(0, 8)];
                const numbers = [...covered].filter((id) => id !== null).concat(extras.map((e) => e.strongsNumber));
                const reaches = await Promise.all(groupTargets.map((id) => strongsReach(id, numbers)));
                if (gen !== generation) return;
                shortNumbers = new Set(reaches.flatMap((r) => [...r].flatMap(([id, { inOriginal }]) => (inOriginal ? [id] : []))));
                lexiconExtras = extras;
                return;
            }
            // No selected translation can group the word: flat scan of the
            // English text, whose counts depend on no tagging.
            strongsNote = wordStudyNote(selected, [], aligned, q);
            targets = [...translations];
            const perTranslation = await Promise.all(translations.map((tid) => searchWord(tid, q, includeVariants, testament)));
            if (gen !== generation) return;
            merged = perTranslation.flat();
        }

        // Sort canonically: book position, chapter, verse, translation (the
        // engines applied the testament filter before reading any verse)
        results = merged.sort((a, b) =>
            compareCanonical(a.verse, b.verse) || a.verse.translationId.localeCompare(b.verse.translationId),
        );
    }

    /**
     * Whether a verse just found uses the query as an ordinary word: in lower
     * case and not inside a joined name. "took" is one, and a Hebrew word that
     * looks like it (tok, oppression) says nothing about it. "shalom" is not,
     * though the KJV has Jehovah-shalom.
     */
    function isWordOfTheText(word: string, groups: LemmaGroup[]): boolean {
        const alone = new RegExp(`(?<![\\p{L}\\p{Pd}])${escapeRegex(word.toLowerCase())}(?![\\p{L}\\p{Pd}])`, 'u');
        return groups.some((g) => g.results.some((r) => alone.test(r.verse.text)));
    }

    function groupKey(g: LemmaGroup): string {
        return g.strongsId ?? '__untagged__';
    }

    function toggleGroup(key: string) {
        const next = new Set(expandedGroups);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        expandedGroups = next;
    }

    /** "loved 45×, love 12×, loveth 3×" - top surface forms of a group, without counts where not every translation has them. */
    function formatSurfaces(surfaces: LexicalMatch[]): string {
        const shown = surfaces.slice(0, 4).map((s) => (allCounted ? `${s.surface} ${s.count}×` : s.surface)).join(', ');
        return surfaces.length > 4 ? `${shown}, …` : shown;
    }

    /** Merge per-translation lemma results into one canonical group list. */
    function mergeLemmaResults(per: LemmaSearchResult[]): LemmaSearchResult {
        if (per.length === 1) return per[0];
        const map = new Map<string | null, LemmaGroup>();
        let totalHits = 0, totalVerses = 0, sharedHits = 0;
        for (const r of per) {
            totalHits += r.totalHits;
            totalVerses += r.totalVerses;
            sharedHits += r.sharedHits;
            for (const g of r.groups) {
                const existing = map.get(g.strongsId);
                if (!existing) {
                    map.set(g.strongsId, { ...g, surfaces: [...g.surfaces], results: [...g.results] });
                    continue;
                }
                existing.hitCount += g.hitCount;
                const sm = new Map(existing.surfaces.map((s) => [s.surface, s.count]));
                for (const s of g.surfaces) sm.set(s.surface, (sm.get(s.surface) ?? 0) + s.count);
                existing.surfaces = Array.from(sm.entries())
                    .map(([surface, count]) => ({ surface, count }))
                    .sort((a, b) => b.count - a.count);
                existing.results = existing.results.concat(g.results);
                if (!existing.entry && g.entry) existing.entry = g.entry;
            }
        }
        const groups = Array.from(map.values());
        for (const g of groups) {
            g.results.sort((a, b) =>
                compareCanonical(a.verse, b.verse) || a.verse.translationId.localeCompare(b.verse.translationId),
            );
        }
        groups.sort((a, b) =>
            (a.strongsId === null ? 1 : 0) - (b.strongsId === null ? 1 : 0) ||
            b.hitCount - a.hitCount,
        );
        return { groups, totalHits, totalVerses, sharedHits };
    }

    function resultHtml(result: ConcordanceSearchResult): string {
        return highlightSurfaces(result.verse.text, result.matches.map((m: LexicalMatch) => m.surface));
    }
</script>

{#snippet showMore(remaining: number, reveal: () => void)}
    {#if remaining > 0}
        <button class="show-more-btn" onclick={reveal}>
            Show {Math.min(PAGE_SIZE, remaining)} more · {remaining} remaining
        </button>
    {/if}
{/snippet}

{#snippet lexHeader(entry: LexiconEntry)}
    <span class="lex-strongs">{entry.strongsNumber}</span>
    <span class="lex-lang-badge" class:lex-hebrew={entry.language === 'hebrew'} class:lex-greek={entry.language === 'greek'}>{entry.language === 'hebrew' ? 'Heb' : 'Grk'}</span>
    <span class="lex-lemma" class:lex-lemma-heb={entry.language === 'hebrew'}>{entry.lemma}</span>
    <span class="lex-translit">{entry.transliteration}</span>
    {#if entry.pronunciation}
        <span class="lex-pron">{entry.pronunciation}</span>
    {/if}
{/snippet}

{#snippet occurrencesButton(strongsId: string, label: string)}
    <button class="lex-occ-btn" onclick={() => onOpenOccurrences(strongsId)}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 12h14" /><path d="M12 5l7 7-7 7" />
        </svg>
    </button>
{/snippet}

{#if query && (groupedTotals !== null || totalVerses > 0 || searching)}
    <p class="search-meta">
        {#if searching}
            Searching…
        {:else if groupedTotals !== null}
            {groupedTotals.hits} occurrence{groupedTotals.hits !== 1 ? 's' : ''} in {groupedTotals.verses} verse{groupedTotals.verses !== 1 ? 's' : ''}{#if taggedGroupCount > 0}&nbsp;· {taggedGroupCount} original word{taggedGroupCount !== 1 ? 's' : ''}{/if}
        {:else}
            {flatCount}
        {/if}
    </p>
    {#if !searching && groupedTotals && groupedTotals.shared > 0}
        <p class="strongs-note">{groupedTotals.shared} occurrence{groupedTotals.shared !== 1 ? 's render' : ' renders'} more than one original word together and {groupedTotals.shared !== 1 ? 'are' : 'is'} counted under each.</p>
    {/if}
{/if}

{#if searching}
    <SearchStatus loading>
        <p>Scanning {translations.join(', ')}…</p>
    </SearchStatus>
{:else if !query}
    <SearchStatus>
        <p class="search-hint">Type a word to see every occurrence grouped by the original Hebrew or Greek word - or a Strong's number (H7225, G26) for the verses that carry it</p>
        <p class="search-hint-sub">8,674 Hebrew and 5,523 Greek lexicon entries back the groups</p>
    </SearchStatus>
{:else}
    {#if strongsEntry}
        <div class="strongs-entry-card">
            <div class="lex-header">
                {@render lexHeader(strongsEntry)}
            </div>
            <p class="lex-gloss">{strongsEntry.gloss}</p>
        </div>
    {/if}
    {#if strongsNote || indexNote}
        <p class="strongs-note">{[strongsNote, indexNote].filter(Boolean).join(' ')}{#if fuller}&nbsp;<a href={fuller.href}>{fuller.label}</a>{/if}</p>
    {/if}
    {#if groupedMode}
        {#if lemmaGroups.length === 0 && lexiconExtras.length === 0}
            <SearchStatus>
                <p>No occurrences of "{query}"</p>
            </SearchStatus>
        {:else}
            {#each lemmaGroups as group (groupKey(group))}
                {@const key = groupKey(group)}
                <div class="lex-card" class:lex-selected={expandedGroups.has(key)}>
                    <button class="lex-toggle" onclick={() => toggleGroup(key)}>
                        <div class="lex-header">
                            {#if group.strongsId !== null}
                                <span class="lex-strongs">{group.strongsId}</span>
                                {#if group.entry}
                                    <span class="lex-lang-badge" class:lex-hebrew={group.entry.language === 'hebrew'} class:lex-greek={group.entry.language === 'greek'}>{group.entry.language === 'hebrew' ? 'Heb' : 'Grk'}</span>
                                    <span class="lex-lemma" class:lex-lemma-heb={group.entry.language === 'hebrew'}>{group.entry.lemma}</span>
                                    <span class="lex-translit">{group.entry.transliteration}</span>
                                {/if}
                            {:else}
                                <span class="untagged-label">{untaggedGroupText(answering).heading}</span>
                            {/if}
                            <span class="hit-badge group-hits">{groupCountLabel(group, answering)}</span>
                        </div>
                        {#if group.entry}
                            <p class="lex-gloss">{group.entry.gloss}</p>
                        {:else if group.strongsId === null}
                            <p class="lex-gloss">{untaggedGroupText(answering).text}</p>
                        {/if}
                        <p class="group-surfaces">{formatSurfaces(group.surfaces)}{#if allCounted} · {group.results.length} verse{group.results.length === 1 ? '' : 's'}{/if}</p>
                    </button>
                    {#if expandedGroups.has(key)}
                        <div class="group-results">
                            {#if group.strongsId !== null}
                                {@render occurrencesButton(group.strongsId, allCounted && !shortNumbers.has(group.strongsId) ? `Every ${group.strongsId} occurrence, all renderings` : `Verses with ${group.strongsId}`)}
                            {/if}
                            {#each group.results.slice(0, visibleIn(key)) as result (result.verse.id)}
                                <VerseResultCard verse={result.verse} html={resultHtml(result)} hitCount={countIn(result)} showTranslation={targets.length > 1} />
                            {/each}
                            {@render showMore(group.results.length - visibleIn(key), () => showMoreInGroup(key))}
                        </div>
                    {/if}
                </div>
            {/each}
            {#if lexiconExtras.length > 0}
                {#each lexiconExtras as entry, i (entry.id)}
                    {#if i === 0 || entry.otherSpelling !== lexiconExtras[i - 1].otherSpelling}
                        <h2 class="section-heading extras-heading">{entry.otherSpelling ? 'Similar spellings in the lexicon' : 'From the lexicon'}</h2>
                    {/if}
                    <div class="lex-card" class:lex-selected={expandedExtraId === entry.id}>
                        <button
                            class="lex-toggle"
                            onclick={() => expandedExtraId = expandedExtraId === entry.id ? null : entry.id}
                        >
                            <div class="lex-header">
                                {@render lexHeader(entry)}
                            </div>
                            <p class="lex-gloss">{entry.gloss}</p>
                        </button>
                        {#if expandedExtraId === entry.id}
                            <div class="lex-detail">
                                {#if entry.description}
                                    <p class="lex-description">{entry.description}</p>
                                {/if}
                                {@render occurrencesButton(entry.strongsNumber, allCounted && !shortNumbers.has(entry.strongsNumber) ? 'See every occurrence' : 'See its verses')}
                            </div>
                        {/if}
                    </div>
                {/each}
            {/if}
        {/if}
    {:else if results.length === 0}
        {#if !unsearched}
            <SearchStatus>
                <p>No {parseStrongsQuery(query) ? 'tagged occurrences' : 'occurrences'} of "{query}"</p>
            </SearchStatus>
        {/if}
    {:else}
        {#each results.slice(0, flatVisible) as result (result.verse.id)}
            <VerseResultCard verse={result.verse} html={resultHtml(result)} hitCount={countIn(result)} showTranslation={targets.length > 1} />
        {/each}
        {@render showMore(results.length - flatVisible, () => flatVisible += PAGE_SIZE)}
    {/if}
{/if}

<style>
    .search-meta {
        font-size: var(--font-size-sm);
        color: var(--color-text-muted);
        margin: 0 0 var(--space-2);
    }

    .show-more-btn {
        display: block;
        margin: var(--space-3) auto 0;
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
    }
    .show-more-btn:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
    }

    .hit-badge {
        font-size: var(--font-size-xs);
        font-weight: 700;
        color: var(--color-text-primary);
        background: var(--color-accent-subtle);
        border-radius: var(--radius-pill);
        padding: 1px 6px;
    }

    /* ── Lexicon cards ── */
    .lex-card {
        display: block;
        width: 100%;
        text-align: left;
        padding: var(--space-3) var(--space-4);
        background: var(--color-bg-elevated);
        border: 1px solid var(--color-border-subtle);
        border-radius: var(--radius-sm);
        transition: all var(--transition-fast);
    }
    /* The expand/collapse control - a real button, kept separate from the
       card so the occurrences button below isn't nested inside it */
    .lex-toggle {
        display: block;
        width: 100%;
        text-align: left;
        padding: 0;
        background: none;
        border: none;
        color: inherit;
        font: inherit;
        cursor: pointer;
    }
    .lex-card:hover {
        background: var(--color-bg-hover);
        border-color: var(--color-border);
        box-shadow: var(--shadow-sm);
    }
    .lex-card.lex-selected {
        border-color: var(--color-accent);
    }

    .lex-header {
        display: flex;
        align-items: baseline;
        gap: var(--space-2);
        margin-bottom: var(--space-1);
        flex-wrap: wrap;
    }
    .lex-strongs {
        font-family: var(--font-mono);
        font-size: var(--font-size-sm);
        font-weight: 700;
        color: var(--color-accent);
    }
    .lex-lang-badge {
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-weight: 600;
        padding: 1px 6px;
        border-radius: var(--radius-pill);
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }
    .lex-hebrew {
        background: rgba(139, 92, 246, 0.12);
        color: #6d28d9;
    }
    :global([data-theme="dark"]) .lex-hebrew {
        background: rgba(139, 92, 246, 0.2);
        color: #ab90fa;
    }
    .lex-greek {
        background: rgba(14, 165, 233, 0.12);
        color: #0369a1;
    }
    :global([data-theme="dark"]) .lex-greek {
        background: rgba(14, 165, 233, 0.2);
        color: #38bdf8;
    }
    .lex-lemma {
        font-size: var(--font-size-lg);
        font-weight: 500;
        color: var(--color-text-primary);
        direction: rtl;
        /* User-selected original-language fonts (Settings); the system
           falls through to any face with the glyphs when absent. */
        font-family: var(--font-greek), serif;
    }
    .lex-lemma-heb {
        font-family: var(--font-hebrew), serif;
    }
    .lex-translit {
        font-size: var(--font-size-sm);
        color: var(--color-text-muted);
        font-style: italic;
    }
    .lex-pron {
        font-size: var(--font-size-sm);
        color: var(--color-text-muted);
    }
    .lex-pron::before {
        content: "\00B7";
        margin-right: var(--space-2);
        opacity: 0.6;
    }
    .lex-gloss {
        font-family: var(--font-ui);
        font-size: var(--font-size-base);
        color: var(--color-text-secondary);
        line-height: 1.5;
        margin: 0;
    }
    .lex-detail {
        margin-top: var(--space-3);
        padding-top: var(--space-3);
        border-top: 1px solid var(--color-border-subtle);
        animation: xrefSlideIn 0.15s ease-out;
    }
    @keyframes xrefSlideIn {
        from { opacity: 0; transform: translateY(-4px); }
        to   { opacity: 1; transform: translateY(0); }
    }
    .lex-description {
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        color: var(--color-text-secondary);
        line-height: 1.7;
        white-space: pre-line;
        margin: 0;
    }

    .lex-occ-btn {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2);
        margin-top: var(--space-3);
        padding: var(--space-1) var(--space-3);
        background: var(--color-accent-subtle);
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        color: var(--color-text-primary);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 600;
        cursor: pointer;
        transition: all var(--transition-fast);
    }
    .lex-occ-btn:hover {
        background: color-mix(in srgb, var(--color-accent) 24%, transparent);
        color: var(--color-text-primary);
    }

    /* ── Lemma groups (issue #27) ── */
    .untagged-label {
        font-size: var(--font-size-sm);
        font-weight: 600;
        color: var(--color-text-muted);
    }
    .group-hits {
        margin-left: auto;
    }
    .group-surfaces {
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
        margin: var(--space-1) 0 0;
    }
    .group-results {
        display: flex;
        flex-direction: column;
        gap: var(--space-2);
        margin-top: var(--space-3);
        padding-top: var(--space-3);
        border-top: 1px solid var(--color-border-subtle);
        animation: xrefSlideIn 0.15s ease-out;
    }
    .group-results .lex-occ-btn {
        margin-top: 0;
        align-self: flex-start;
    }
    .extras-heading {
        margin: var(--space-4) 0 0;
        padding-top: var(--space-4);
        border-top: 1px solid var(--color-border);
    }

    /* ── Strong's concordance header ── */
    .strongs-entry-card {
        padding: var(--space-3) var(--space-4);
        background: var(--color-accent-subtle);
        border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
        border-radius: var(--radius-sm);
        margin-bottom: var(--space-1);
    }
    .strongs-entry-card .lex-strongs { color: var(--color-text-primary); }
    .strongs-note {
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
        margin: 0 0 var(--space-1);
    }
</style>
