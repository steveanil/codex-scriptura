<script lang="ts">
    import type { Person, Place, BibleEvent } from '@codex-scriptura/core';
    import { ENTITY_DATASETS, type ChapterEntities } from '$lib/reader/chapterEntities';
    import DatasetGate from './DatasetGate.svelte';
    import EmptyState from './ui/EmptyState.svelte';
    import InlineError from './ui/InlineError.svelte';
    import Skeleton from './ui/Skeleton.svelte';

    let {
        persons,
        places,
        events,
        entities,
        onRetry,
        onEntitySelected,
    }: {
        persons: Person[];
        places: Place[];
        events: BibleEvent[];
        /** What is known of the chapter: shown in place of the lists, or above them when a later read failed. */
        entities: ChapterEntities;
        /** Read them again. */
        onRetry: () => void;
        onEntitySelected: (payload: { id: string; type: 'person' | 'place' | 'event'; name: string }) => void;
    } = $props();

    function getInitials(name: string): string {
        return name.split(' ').slice(0, 2).map(w => w[0] ?? '').join('').toUpperCase();
    }

    function confidenceLabel(c: number | undefined): 'certain' | 'probable' | 'possible' | 'uncertain' {
        if (c === undefined) return 'uncertain';
        if (c >= 0.9) return 'certain';
        if (c >= 0.7) return 'probable';
        if (c >= 0.5) return 'possible';
        return 'uncertain';
    }

    let showPersons = $state(false);
    let showPlaces = $state(false);
    let showEvents = $state(false);

    let panel: HTMLElement;
    function retry() {
        // The button goes while they are read, and the focus would go with it
        panel.focus();
        onRetry();
    }
</script>

<div class="panel" bind:this={panel} tabindex="-1">
    <DatasetGate datasets={ENTITY_DATASETS} label="people, places and events" skeleton="row" lines={4}>
        {#if entities.failed}
            <InlineError message={`${entities.says}.`} onRetry={retry} />
        {:else if entities.count === null}
            <Skeleton variant="row" lines={4} label="Loading people, places and events" />
        {:else if entities.count === 0}
            <EmptyState message={`${entities.says}.`} />
        {/if}
        {#if persons.length > 0}
        <section class="entity-section">
            <button class="section-header" onclick={() => showPersons = !showPersons} aria-expanded={showPersons}>
                <span class="chevron" class:expanded={showPersons}>▶</span>
                <span class="section-dot" style="background: var(--cat-person);"></span>
                <span class="data-label section-label">People</span>
                <span class="section-count">{persons.length}</span>
            </button>
            {#if showPersons}
            <div class="section-content">
                {#each persons as person}
                <button
                    class="entity-row"
                    onclick={() => onEntitySelected({ id: person.id, type: 'person', name: person.name })}
                >
                    <span class="avatar">{getInitials(person.name)}</span>
                    <span class="entity-row-name">{person.name}</span>
                </button>
                {/each}
            </div>
            {/if}
        </section>
        {/if}

        {#if places.length > 0}
        <section class="entity-section">
            <button class="section-header" onclick={() => showPlaces = !showPlaces} aria-expanded={showPlaces}>
                <span class="chevron" class:expanded={showPlaces}>▶</span>
                <span class="section-dot" style="background: var(--cat-place);"></span>
                <span class="data-label section-label">Places</span>
                <span class="section-count">{places.length}</span>
            </button>
            {#if showPlaces}
            <div class="section-content">
                {#each places as place}
                <button
                    class="entity-row"
                    onclick={() => onEntitySelected({ id: place.id, type: 'place', name: place.name })}
                >
                    <span class="pin-icon">📍</span>
                    <span class="entity-row-name">{place.name}</span>
                    {#if place.confidence !== undefined && confidenceLabel(place.confidence) !== 'certain'}
                    <span class="conf-badge">{confidenceLabel(place.confidence)}</span>
                    {/if}
                </button>
                {/each}
            </div>
            {/if}
        </section>
        {/if}

        {#if events.length > 0}
        <section class="entity-section">
            <button class="section-header" onclick={() => showEvents = !showEvents} aria-expanded={showEvents}>
                <span class="chevron" class:expanded={showEvents}>▶</span>
                <span class="section-dot" style="background: var(--cat-event);"></span>
                <span class="data-label section-label">Events</span>
                <span class="section-count">{events.length}</span>
            </button>
            {#if showEvents}
            <div class="section-content">
                {#each events as event}
                <button
                    class="entity-row event-row"
                    onclick={() => onEntitySelected({ id: event.id, type: 'event', name: event.name })}
                >
                    <span class="event-bar"></span>
                    <span class="entity-row-name">{event.name}</span>
                </button>
                {/each}
            </div>
            {/if}
        </section>
        {/if}
    </DatasetGate>
</div>

<style>
    .panel {
        padding: var(--space-3) var(--space-4);
        height: 100%;
        overflow-y: auto;
        box-sizing: border-box;
    }

    .entity-section {
        margin-bottom: var(--space-5);
    }

    .section-header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        width: 100%;
        background: none;
        border: none;
        padding: var(--space-2) 0;
        cursor: pointer;
        transition: opacity var(--transition-fast);
    }
    .section-header:hover { opacity: 0.8; }
    
    .chevron {
        font-size: var(--font-size-2xs);
        color: var(--color-text-muted);
        transition: transform var(--transition-fast);
        display: inline-block;
    }
    .chevron.expanded { transform: rotate(90deg); }
    
    .section-content {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding-left: 20px; /* Indent underneath the header */
        margin-top: var(--space-1);
    }

    .section-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
    }
    .section-label {
        color: var(--color-text-secondary);
    }
    .section-count {
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
        margin-left: auto;
    }

    .entity-row {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        width: 100%;
        min-height: var(--row-h-md);
        padding: 0 var(--space-2);
        background: none;
        border: none;
        border-radius: var(--radius-sm);
        cursor: pointer;
        text-align: left;
        transition: background var(--transition-fast);
    }
    .entity-row:hover {
        background: var(--color-bg-hover);
    }

    .avatar {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        background: var(--color-bg-surface);
        color: var(--color-text-secondary);
        font-family: var(--font-ui);
        font-size: var(--font-size-2xs);
        font-weight: 600;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
    }

    .pin-icon {
        font-size: var(--font-size-sm);
        flex-shrink: 0;
        line-height: 1;
        width: 20px;
        text-align: center;
    }

    .entity-row-name {
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        color: var(--color-text-primary);
        flex: 1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        text-align: left;
    }

    .conf-badge {
        font-size: var(--font-size-2xs);
        color: var(--color-text-muted);
        background: var(--color-bg-surface);
        padding: 1px 6px;
        border-radius: var(--radius-pill);
        flex-shrink: 0;
    }

    .event-row {
        padding-left: 0;
        gap: var(--space-3);
    }
    .event-bar {
        width: 3px;
        height: 28px;
        background: var(--cat-event);
        border-radius: var(--radius-xs);
        flex-shrink: 0;
    }
</style>
