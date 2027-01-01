<script lang="ts">
    import { onMount } from 'svelte';
    import * as builtInResources from 'virtual:resource-catalog';
    import { observeResources } from '@codex-scriptura/db';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import SettingsCard from './SettingsCard.svelte';
    import { creditGroups, sourceIdentity, type CreditGroup } from '$lib/credits';

    let groups = $state<CreditGroup[] | null>(null);
    let error = $state<string | null>(null);

    // Followed, not read once: on a start they are brought in line, or arrive for the first time, behind the open page
    onMount(() => {
        const following = observeResources(builtInResources).subscribe({
            next: (described) => { groups = creditGroups(described); },
            error: (err) => {
                console.error('[credits] Could not read the resource catalog:', err);
                error = err instanceof Error ? err.message : String(err);
            },
        });
        return () => following.unsubscribe();
    });
</script>

<SettingsCard id="credits" kicker="Credits">
    <p class="note">Every text and dataset in Codex Scriptura is open data. This is what each one is, where it came from and under which terms, as recorded when it was built.</p>
    {#if datasetStatus.resourceCatalogStale}
        <p class="note stale" role="status">This device could not store all of the catalog, so an entry may not be the latest.</p>
    {/if}

    {#if error}
        <p class="note failed" role="alert">The resource catalog could not be read: {error}</p>
    {:else if groups === null}
        <p class="muted">Loading…</p>
    {:else if groups.length === 0}
        <p class="muted">Nothing catalogued yet. Credits appear once the library data has loaded.</p>
    {:else}
        {#each groups as group (group.label)}
            <h3 class="group">{group.label}</h3>
            <ul class="items">
                {#each group.items as item (item.key)}
                    {@const r = item.resource}
                    <li class="item">
                        <div class="head">
                            <div class="title-block">
                                <span class="t">{r.title}</span>
                                {#if item.byline}<span class="by">{item.byline}</span>{/if}
                            </div>
                            <div class="facts">
                                <span class="type">{item.typeLabel}</span>
                                {#if r.license.url}
                                    <a class="license" href={r.license.url} target="_blank" rel="noopener">{r.license.name}</a>
                                {:else}
                                    <span class="license">{r.license.name}</span>
                                {/if}
                                {#if r.version && item.installed !== 'undescribed'}<span class="version" title="Version of the shipped content">{r.version}</span>{/if}
                                {#if item.installed !== 'none'}<span class="installed">{item.installed === 'part' ? 'Installed in part' : 'Installed'}</span>{/if}
                            </div>
                        </div>
                        {#if r.description}<p class="desc">{r.description}</p>{/if}
                        {#if item.installed === 'undescribed'}
                            <p class="copy">The copy on this device came without a description of its own. This one is about the current edition; the title, sources and terms of your copy may differ.</p>
                        {:else if item.installed === 'part'}
                            <p class="copy">Part of what is installed is this version, and the rest is another one.</p>
                        {/if}
                        <ul class="sources">
                            {#each r.provenance as s (s.sourceId)}
                                {@const fixed = item.installed === 'undescribed' ? '' : sourceIdentity(s)}
                                <li class="source">
                                    <span class="src-line">
                                        <a href={s.url} target="_blank" rel="noopener">{s.name}</a>
                                        <span class="spdx">{s.license}</span>
                                        {#if fixed}<span class="fixed">{fixed}</span>{/if}
                                    </span>
                                    {#if s.attribution}<q class="attribution">{s.attribution}</q>{/if}
                                    {#if s.licenseNotice}
                                        <details class="notice">
                                            <summary>License notice</summary>
                                            <pre>{s.licenseNotice}</pre>
                                        </details>
                                    {/if}
                                </li>
                            {/each}
                        </ul>
                    </li>
                {/each}
            </ul>
        {/each}
        <h3 class="group">Maps</h3>
        <p class="muted">Place maps use OpenStreetMap tiles; the map credits <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> in its corner.</p>
    {/if}
</SettingsCard>

<style>
    .note {
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
        padding: var(--space-3) 0 var(--space-1);
        max-width: 64ch;
    }
    .stale { color: var(--color-warning); }
    .failed { color: var(--color-danger); }
    .muted { font-size: var(--font-size-xs); color: var(--color-text-muted); }
    .group {
        font-size: var(--font-size-sm);
        font-weight: 600;
        color: var(--color-text-primary);
        padding: var(--space-5) 0 var(--space-2);
    }
    .items, .sources { list-style: none; margin: 0; padding: 0; }
    .item {
        padding: var(--space-3) 0;
        border-bottom: 1px solid var(--color-border-subtle);
    }
    .item:last-child { border-bottom: none; }
    .head {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        flex-wrap: wrap;
        gap: var(--space-1) var(--space-4);
    }
    .title-block { min-width: 0; display: flex; flex-wrap: wrap; gap: 0 var(--space-2); align-items: baseline; }
    .t { color: var(--color-text-primary); font-weight: 500; font-size: var(--font-size-sm); }
    .by { color: var(--color-text-muted); font-size: var(--font-size-xs); }
    .facts {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--space-3);
        font-size: var(--font-size-xs);
        color: var(--color-text-secondary);
    }
    .type { color: var(--color-text-muted); }
    .license { color: var(--color-text-secondary); }
    a.license:hover { color: var(--color-text-primary); }
    .version { font-family: var(--font-mono); font-size: var(--font-size-2xs); color: var(--color-text-muted); }
    .installed {
        color: var(--color-success);
        display: inline-flex;
        align-items: center;
        gap: 6px;
    }
    .installed::before {
        content: '';
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--color-success);
    }
    .desc {
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
        margin: 2px 0 0;
        max-width: 72ch;
    }
    .copy {
        font-size: var(--font-size-xs);
        color: var(--color-text-secondary);
        margin: 2px 0 0;
        max-width: 72ch;
    }
    .sources {
        margin-top: var(--space-2);
        padding-left: var(--space-3);
        border-left: 2px solid var(--color-border-subtle);
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }
    .source { font-size: var(--font-size-xs); }
    .src-line { display: inline-flex; flex-wrap: wrap; gap: var(--space-2); align-items: baseline; }
    .src-line a { color: var(--color-text-secondary); }
    .src-line a:hover { color: var(--color-text-primary); }
    .spdx, .fixed { font-family: var(--font-mono); font-size: var(--font-size-2xs); color: var(--color-text-muted); }
    .attribution {
        display: block;
        color: var(--color-text-secondary);
        font-style: italic;
        margin-top: 1px;
    }
    .attribution::before, .attribution::after { content: ''; }
    .notice { margin-top: 2px; }
    .notice summary {
        cursor: pointer;
        color: var(--color-text-muted);
        font-size: var(--font-size-xs);
        width: fit-content;
    }
    .notice summary:hover { color: var(--color-text-secondary); }
    .notice pre {
        margin: var(--space-2) 0 var(--space-1);
        padding: var(--space-3);
        white-space: pre-wrap;
        font-family: var(--font-mono);
        font-size: var(--font-size-2xs);
        line-height: 1.5;
        color: var(--color-text-secondary);
        background: var(--color-bg-surface);
        border-radius: var(--radius-sm);
        max-width: 80ch;
    }
</style>
