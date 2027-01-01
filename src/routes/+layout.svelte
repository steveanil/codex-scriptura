<script lang="ts">
    import { onMount, tick } from 'svelte';
    import { page } from '$app/state';
    import { seedCritical, seedEnhancements, resumeEnhancements, CriticalSeedError } from '$lib/seed';
    import { db, deleteKv, getKv, setKv } from '@codex-scriptura/db';
    import { readerOpened } from '$lib/reader/opening';
    import { keepReaderCopy, restoreLostReader } from '$lib/reader-copy';
    import { preferences } from '$lib/stores/preferences.svelte';
    import { seedStatus } from '$lib/stores/seedStatus.svelte';
    import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
    import { translationLibrary } from '$lib/stores/translationLibrary.svelte';
    import { formatBytes } from '$lib/utils/format';
    import { ui } from '$lib/stores/ui.svelte';
    import { darken, lighten, readableOn, withAlpha } from '$lib/utils/color';
    import { resolveAccent } from '$lib/utils/contrast';
    import { LATEST_UPDATE_ID } from '$lib/whats-new';
    import CommandPalette from '$lib/components/CommandPalette.svelte';
    import Toaster from '$lib/components/Toaster.svelte';
    import Announcer from '$lib/components/Announcer.svelte';
    import GenealogyTreeModal from '$lib/components/GenealogyTreeModal.svelte';
    import WhatsNewModal from '$lib/components/WhatsNewModal.svelte';
    import { MOBILE_NAV, NAV_GROUPS, type NavItem } from '$lib/nav';
    import '../app.css';

    let { children } = $props();

    let ready = $state(false);
    let sidebarOpen = $state(true);
    let theme = $state<'light' | 'dark'>('dark');
    // Catastrophic boot failure (DB won't open, upgrade error) - shown in
    // place of the eternal spinner (known-issues #16).
    let bootError = $state<string | null>(null);
    let retry = $state(() => location.reload());
    /** The reader is open and their own data has been copied: from now on the installs may write. */
    let mayInstall = false;
    // Another tab holds an older DB connection and blocks our upgrade.
    let upgradeBlocked = $state(false);

    onMount(async () => {
        // Dark-first design: start dark; loaded preferences may switch to light
        theme = 'dark';
        document.documentElement.dataset.theme = theme;

        // Ask the browser to protect IndexedDB from eviction under storage
        // pressure - essential for an offline-first library. Best-effort and
        // not awaited: Firefox may show a prompt, and seeding shouldn't block
        // on it. Status is surfaced in Settings → Storage.
        navigator.storage?.persist?.().catch(() => {});

        // Surface a blocked schema upgrade instead of hanging silently
        db.on('blocked', () => {
            upgradeBlocked = true;
        });

        await boot();

        // Clear nav history on tab close (session-only data)
        window.addEventListener('beforeunload', () => {
            deleteKv('navHistory').catch(() => {});
        });

        // What a start without a connection left undone. Only in the tab in use: every open one hears this,
        // and a hidden one sees to it when it is shown
        // Before the installs have begun there is nothing to resume: they come right after the copy
        const resume = () => { if (mayInstall) installRest(resumeEnhancements); };
        window.addEventListener('online', () => {
            if (document.visibilityState === 'visible') resume();
            else document.addEventListener('visibilitychange', resume, { once: true });
        });
    });

    async function boot() {
        bootError = null;
        try {
            // Preferences first: the active translation decides what is
            // boot-critical. Then only the reader's own data blocks boot
            // (issue #244); everything else streams in behind the live app.
            // Before them, what a lost database has left of the reader's (issue #633).
            await restoreLostReader();
            await preferences.load();
            await seedCritical();

            // Update awareness (whats-new.ts): on the very first run there is
            // no "before" to compare against, so mark the current entry seen
            // silently. On later runs a changed id lights the sidebar badge
            // and opens the modal once.
            const seenUpdateId = await getKv<string>('whatsNewSeen');
            if (seenUpdateId === undefined) {
                await setKv('whatsNewSeen', LATEST_UPDATE_ID);
            } else if (seenUpdateId !== LATEST_UPDATE_ID) {
                ui.hasUnseenUpdates = true;
                ui.whatsNewOpen = true;
            }

            ready = true;
            // The tick mounts the page. A reader on it gets its first chapter before the installs start writing,
            // and the reader's own data is copied before them too
            tick().then(readerOpened).then(keepReaderCopy).then(() => {
                mayInstall = true;
                return installRest(seedEnhancements);
            });
        } catch (err) {
            // The app cannot function (DB won't open, preferences unreadable) -
            // show the error instead of spinning forever.
            console.error('[boot] Fatal boot error:', err);
            // A CriticalSeedError already reads as a sentence; anything else is a raw failure worth its name
            bootError = err instanceof CriticalSeedError ? err.message : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            // A failed download starts over in place: a reload would ask that same connection for the page
            retry = err instanceof CriticalSeedError ? boot : () => location.reload();
        }
    }

    async function installRest(install: typeof seedEnhancements) {
        try {
            // An open Library lists what the manifest that has just arrived says there is
            await install(async () => { if (translationLibrary.loaded) await translationLibrary.refresh(); });
        } catch (err) {
            console.error('[seed] Enhancement seeding failed:', err);
            seedStatus.fail('Library', err);
        }
    }

    // Sync preferences to CSS custom properties whenever they change
    $effect(() => {
        const prefs = preferences.value;
        if (!prefs) return;

        const root = document.documentElement;

        // Resolve theme (system → actual light/dark)
        const resolvedTheme =
            prefs.theme === 'system'
                ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
                : prefs.theme;
        root.dataset.theme = resolvedTheme;
        theme = resolvedTheme;

        // The accent is a family, not one variable: hover, subtle wash and
        // glow are all derived from it (the active nav tab chains off these
        // via app.css). Setting only --color-accent left the rest factory
        // sky blue. Search highlight and verse numbers are deliberately not
        // here: the accent means interaction, attention uses --color-mark.
        const dark = resolvedTheme === 'dark';
        // Most dark-theme accents fail AA as text on a light page, so the
        // light theme renders a darkened shade unless the user chose otherwise.
        const accent = resolveAccent(prefs, resolvedTheme);
        root.style.setProperty('--color-accent', accent);
        // Text on accent fills: white fails contrast on light accents (and on
        // the default slate blue), so derive the ink from the picked hue too.
        root.style.setProperty('--color-on-accent', readableOn(accent));
        root.style.setProperty(
            '--color-accent-hover',
            dark ? lighten(accent, 0.35) : darken(accent, 0.12),
        );
        root.style.setProperty('--color-accent-subtle', withAlpha(accent, dark ? 0.14 : 0.08));
        // --font-ui drives html { font-family } via app.css. Append a generic
        // fallback so an unavailable font degrades instead of hitting the UA
        // default. No quotes: they'd turn keywords like system-ui into
        // (nonexistent) family names, and unquoted multi-word names are valid.
        const uiStack = `${prefs.fonts.ui}, sans-serif`;
        const readerStack = `${prefs.fonts.reader}, serif`;
        root.style.setProperty('--font-ui', uiStack);
        root.style.setProperty('--font-scripture', readerStack);
        root.style.setProperty('--font-greek', prefs.fonts.greek);
        root.style.setProperty('--font-hebrew', prefs.fonts.hebrew);

        // The scripture triple (app.css): size, leading and measure are the
        // three values Settings edits; nothing in the UI scale moves.
        root.style.setProperty('--scripture-size', `${prefs.fonts.size}px`);
        root.style.setProperty('--scripture-leading', String(prefs.reader.lineHeight));
        const measureMap = { narrow: '560px', medium: '720px', wide: '900px' };
        root.style.setProperty('--scripture-measure', measureMap[prefs.reader.columnWidth] ?? '720px');

        // Density is a row-height shift (app.css [data-density]), not reader
        // padding: the scripture column keeps its own rhythm.
        root.dataset.density = prefs.reader.density;
    });

    function toggleTheme() {
        const next = theme === 'dark' ? 'light' : 'dark';
        theme = next;
        document.documentElement.dataset.theme = next;
        preferences.update({ theme: next });
    }

    function toggleSidebar() {
        sidebarOpen = !sidebarOpen;
    }

    function isActive(href: string): boolean {
        return page.url.pathname === href || page.url.pathname.startsWith(href + '/');
    }

    // Read and Annotations share /read: the annotation drawer decides which
    // of the two is lit.
    function itemActive(item: NavItem): boolean {
        if (item.id === 'read') return isActive('/read') && !ui.annotationSidebarOpen;
        if (item.action === 'annotate') return isActive('/read') && ui.annotationSidebarOpen;
        return item.href ? isActive(item.href) : false;
    }

    function runAction(item: NavItem) {
        if (item.action === 'annotate') ui.annotationSidebarOpen = true;
        if (item.action === 'whats-new') ui.whatsNewOpen = true;
    }

    const collapsed = $derived(!sidebarOpen || ui.splitRail);

    // Overall boot progress weighted by download size, so cross-references
    // (37 MB) move the strip in proportion to the wait they cause.
    function bootFraction(): number {
        const queue = datasetStatus.queue;
        const weight = (d: { bytes?: number }) => d.bytes ?? 1;
        const total = queue.reduce((n, d) => n + weight(d), 0);
        if (total === 0) return 0;
        const done = queue.reduce((n, d) => {
            if (datasetStatus.isInstalled(d.id) && !datasetStatus.isUpdating(d.id)) return n + weight(d);
            if (d.id in datasetStatus.failed) return n + weight(d);
            return n + weight(d) * (d.fraction ?? 0);
        }, 0);
        return done / total;
    }
</script>

<svelte:head>
    <title>Codex Scriptura</title>
    <meta name="description" content="A plugin-extensible, offline-first Bible study platform" />
</svelte:head>

{#if !ready}
    <div class="loading-screen">
        {#if bootError}
            <div class="boot-error">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10" /><path d="M12 8v4" /><path d="M12 16h.01" />
                </svg>
                <p class="boot-error-title">Something went wrong while starting up</p>
                <p class="boot-error-detail">{bootError}</p>
                <button class="boot-error-retry" onclick={() => retry()}>Try again</button>
            </div>
        {:else}
            <div class="loading-spinner"></div>
            <p class="loading-text">Preparing your library…</p>
            {#if upgradeBlocked}
                <p class="loading-step">Waiting for another Codex Scriptura tab to close (it is blocking a database upgrade)…</p>
            {:else if datasetStatus.queue.length > 0}
                <ul class="boot-datasets" aria-label="Library downloads">
                    {#each datasetStatus.queue as d (d.id)}
                        {@const state = datasetStatus.state(d.id)}
                        <li class="boot-dataset" class:is-active={state === 'loading' && d.fraction !== null}>
                            <span class="boot-dataset-name">{d.label}</span>
                            <span class="boot-dataset-size data-label">{d.bytes !== undefined ? formatBytes(d.bytes) : ""}</span>
                            <span class="boot-dataset-state">
                                {#if state === 'installed'}
                                    <span class="boot-ready">Ready</span>
                                {:else if state === 'failed'}
                                    <span class="boot-failed">Failed</span>
                                {:else if d.fraction !== null}
                                    {@const pct = Math.round(d.fraction * 100)}
                                    <span class="prog" role="progressbar" aria-label={d.label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}><i style:width="{pct}%"></i></span>
                                    <span class="pct">{pct}%</span>
                                {:else}
                                    <span class="boot-queued">Queued</span>
                                {/if}
                            </span>
                        </li>
                    {/each}
                </ul>
                <p class="loading-hint">Reading opens as soon as your translation is ready; the rest keeps loading in the background. More translations can be added anytime in Settings.</p>
            {:else if seedStatus.currentStep}
                <p class="loading-step">{seedStatus.currentStep}</p>
            {/if}
        {/if}
    </div>
{:else}
    <div class="app-shell" class:sidebar-collapsed={collapsed}>
        <!-- Sidebar -->
        <aside class="sidebar">
            <div class="sidebar-header">
                <div class="logo">
                    <span class="logo-icon">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" /><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
                        </svg>
                    </span>
                    <span class="logo-text">Codex Scriptura</span>
                </div>
                <button class="sidebar-toggle" onclick={toggleSidebar} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M15 18l-6-6 6-6" />
                    </svg>
                </button>
            </div>

            {#snippet navItem(item: NavItem, size: number)}
                {#if item.href}
                    <a
                        href={item.href}
                        class="nav-item"
                        id="nav-{item.id}"
                        class:active={itemActive(item)}
                        aria-label={item.label}
                        title={collapsed ? item.label : undefined}
                        aria-current={itemActive(item) ? 'page' : undefined}
                        onclick={() => runAction(item)}
                    >
                        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">{@html item.icon}</svg>
                        <span>{item.label}</span>
                    </a>
                {:else}
                    <button
                        class="nav-item"
                        id="nav-{item.id}"
                        aria-label={item.label}
                        title={collapsed ? item.label : undefined}
                        onclick={() => runAction(item)}
                    >
                        <span class="nav-icon">
                            <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">{@html item.icon}</svg>
                            {#if item.id === 'whats-new' && ui.hasUnseenUpdates}<span class="whats-new-dot"></span>{/if}
                        </span>
                        <span>{item.label}</span>
                    </button>
                {/if}
            {/snippet}

            <!-- Three groups (src/lib/nav.ts): Read, Study, System. The
                 last group sits at the foot of the rail. -->
            {#each NAV_GROUPS as group (group.id)}
                <nav class="sidebar-group" class:sidebar-footer={group.id === 'system'} aria-label={group.label}>
                    {#if group.id !== 'read'}
                        <span class="data-label nav-group-label">{group.label}</span>
                    {/if}
                    {#each group.items as item (item.id)}
                        {@render navItem(item, 18)}
                    {/each}
                </nav>
            {/each}
        </aside>

        <!-- Main Content -->
        <main class="main-content">
            {#if datasetStatus.phase === 'enhancing' && datasetStatus.remaining.length > 0}
                {@const active = datasetStatus.active}
                {@const pct = Math.round(bootFraction() * 100)}
                <div class="seed-progress-strip" role="status" aria-live="polite">
                    <span class="prog" aria-hidden="true"><i style:width="{pct}%"></i></span>
                    <span class="seed-progress-text">
                        Preparing your library
                        {#if active}· {active.label}{/if}
                        · {datasetStatus.remaining.length} to go
                    </span>
                    <span class="pct">{pct}%</span>
                </div>
            {/if}
            {#if seedStatus.failures.length > 0 && !seedStatus.dismissed}
                {@const lost = seedStatus.failures.filter((f) => !f.kept)}
                {@const kept = seedStatus.failures.filter((f) => f.kept)}
                <div class="seed-error-banner" role="alert">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><path d="M12 9v4" /><path d="M12 17h.01" />
                    </svg>
                    <div class="seed-error-text">
                        {#if lost.length > 0}
                            <strong>Some data failed to load:</strong>
                            {lost.map((f) => f.dataset).join(', ')}.
                            Affected features may be missing or incomplete.
                        {/if}
                        {#if kept.length > 0}
                            <strong>Could not be updated:</strong>
                            {kept.map((f) => f.dataset).join(', ')}.
                            The copy already on this device is still in use, and the next start tries again.
                        {/if}
                        <span class="seed-error-detail">{seedStatus.failures[0].message}{seedStatus.failures.length > 1 ? ` (+${seedStatus.failures.length - 1} more in console)` : ''}</span>
                    </div>
                    <button class="seed-error-btn" onclick={() => location.reload()}>Retry</button>
                    <button class="seed-error-btn seed-error-dismiss" onclick={() => seedStatus.dismiss()} aria-label="Dismiss" title="Dismiss">✕</button>
                </div>
            {/if}
            {@render children()}
        </main>

        <!-- Phone-width navigation: the sidebar is display:none below 768px
             (as a fixed overlay it left the grid and collapsed the content
             column to 0, known-issues "blank shell"). A bottom tab bar
             replaces it. -->
        <nav class="mobile-nav" aria-label="Main">
            {#each MOBILE_NAV as item (item.id)}
                <a href={item.href} class="mobile-nav-item" class:active={itemActive(item)} aria-label={item.label} aria-current={itemActive(item) ? 'page' : undefined}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">{@html item.icon}</svg>
                    <span>{item.label}</span>
                </a>
            {/each}
        </nav>
    </div>

    <CommandPalette />
    <WhatsNewModal />

    {#if ui.genealogyTree.isOpen}
        <GenealogyTreeModal
            rootId={ui.genealogyTree.rootId}
            onClose={() => ui.closeGenealogyTree()}
        />
    {/if}
{/if}

<Toaster />
<Announcer />

<style>
    /* ─── Loading Screen ────────────────────────────── */
    .loading-screen {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        height: 100vh;
        gap: var(--space-4);
    }
    .loading-spinner {
        width: 40px;
        height: 40px;
        border: 3px solid var(--color-border);
        border-top-color: var(--color-accent);
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }
    @keyframes spin {
        to { transform: rotate(360deg); }
    }
    .loading-text {
        color: var(--color-text-secondary);
        font-size: var(--font-size-sm);
    }
    .loading-step {
        color: var(--color-text-primary);
        font-size: var(--font-size-sm);
        font-weight: 500;
    }
    /* First-run dataset rows: the same progress bar the Library's
       Download button uses, one row per dataset this boot installs. */
    .boot-datasets {
        list-style: none;
        margin: 0;
        padding: 0;
        width: min(420px, 90vw);
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .boot-dataset {
        display: grid;
        grid-template-columns: 1fr auto minmax(140px, auto);
        align-items: center;
        gap: var(--space-3);
        padding: var(--space-1) var(--space-2);
        border-radius: var(--radius-sm);
        font-size: var(--font-size-xs);
        color: var(--color-text-secondary);
    }
    .boot-dataset.is-active {
        background: var(--color-bg-elevated);
        color: var(--color-text-primary);
    }
    .boot-dataset-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .boot-dataset-size { text-align: right; }
    .boot-dataset-state {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        gap: var(--space-2);
    }
    .boot-ready { color: var(--color-success); }
    .boot-ready::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--color-success); margin-right: 6px; vertical-align: middle; }
    .boot-failed { color: var(--color-danger); }
    .boot-queued { color: var(--color-text-muted); }
    .prog {
        width: 112px;
        height: 4px;
        border-radius: var(--radius-xs);
        background: var(--color-bg-surface);
        overflow: hidden;
        display: inline-block;
    }
    .prog i { display: block; height: 100%; background: var(--color-accent); transition: width var(--transition-fast); }
    .pct { font-family: var(--font-mono); font-size: var(--font-size-2xs); color: var(--color-text-muted); font-variant-numeric: tabular-nums; }

    /* Background seeding after the reader is live: neutral status, never
       the danger colour (design system: status treatments are neutral). */
    .seed-progress-strip {
        display: flex;
        align-items: center;
        gap: var(--space-3);
        padding: var(--space-1) var(--space-4);
        background: var(--color-bg-elevated);
        border-bottom: 1px solid var(--color-border);
        color: var(--color-text-muted);
        font-size: var(--font-size-xs);
    }
    .seed-progress-strip .prog { width: 96px; flex-shrink: 0; }
    .seed-progress-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .loading-hint {
        color: var(--color-text-muted);
        font-size: var(--font-size-xs);
        max-width: 340px;
        text-align: center;
    }

    /* ─── Boot error ────────────────────────────────── */
    .boot-error {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--space-3);
        max-width: 420px;
        text-align: center;
        color: var(--color-error, #ef4444);
    }
    .boot-error-title {
        color: var(--color-text-primary);
        font-size: var(--font-size-md);
        font-weight: 600;
    }
    .boot-error-detail {
        color: var(--color-text-secondary);
        font-size: var(--font-size-xs);
        font-family: var(--font-mono);
        word-break: break-word;
    }
    .boot-error-retry {
        padding: var(--space-2) var(--space-4);
        background: var(--color-bg-control);
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-primary);
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        font-weight: 600;
        cursor: pointer;
        transition: border-color var(--transition-fast);
    }
    .boot-error-retry:hover {
        background: var(--color-bg-control-hover);
    }

    /* ─── Seed error banner ─────────────────────────── */
    .seed-error-banner {
        display: flex;
        align-items: center;
        gap: var(--space-3);
        padding: var(--space-2) var(--space-4);
        background: color-mix(in srgb, var(--color-error, #ef4444) 12%, var(--color-bg-elevated));
        border-bottom: 1px solid color-mix(in srgb, var(--color-error, #ef4444) 40%, transparent);
        color: var(--color-text-primary);
        font-size: var(--font-size-xs);
    }
    .seed-error-banner svg {
        flex-shrink: 0;
        color: var(--color-error, #ef4444);
    }
    .seed-error-text {
        flex: 1;
        min-width: 0;
    }
    .seed-error-detail {
        display: block;
        color: var(--color-text-muted);
        font-family: var(--font-mono);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .seed-error-btn {
        flex-shrink: 0;
        padding: var(--space-1) var(--space-3);
        background: none;
        border: 1px solid var(--color-border-control);
        border-radius: var(--radius-sm);
        color: var(--color-text-primary);
        font-family: var(--font-ui);
        font-size: var(--font-size-xs);
        font-weight: 600;
        cursor: pointer;
        transition: border-color var(--transition-fast);
    }
    .seed-error-btn:hover {
        border-color: var(--color-error, #ef4444);
    }
    .seed-error-dismiss {
        border: none;
        color: var(--color-text-muted);
    }

    /* ─── App Shell ─────────────────────────────────── */
    .app-shell {
        display: grid;
        grid-template-columns: var(--sidebar-width) 1fr;
        min-height: 100vh;
        transition: grid-template-columns var(--transition-base);
    }
    /* Collapsed the rail is icons only, --sidebar-width-collapsed wide,
       and every item carries a title + aria-label (the label span is
       hidden). Group labels hide; a hairline keeps the groups apart. */
    .app-shell.sidebar-collapsed {
        grid-template-columns: var(--sidebar-width-collapsed) 1fr;
    }

    /* ─── Sidebar ───────────────────────────────────── */
    .sidebar {
        background: var(--color-bg-elevated);
        border-right: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        transition: all var(--transition-base);
    }

    /* When collapsed, hide text labels but keep icons visible */
    .sidebar-collapsed .sidebar .logo-text,
    .sidebar-collapsed .sidebar .nav-item > span:not(.nav-icon),
    .sidebar-collapsed .sidebar .nav-group-label {
        display: none;
    }
    .sidebar-collapsed .sidebar .sidebar-header {
        justify-content: center;
        padding: var(--space-4) var(--space-2) var(--space-3);
    }
    .sidebar-collapsed .sidebar .logo {
        display: none;
    }
    .sidebar-collapsed .sidebar .nav-item {
        justify-content: center;
        padding: 0;
        width: var(--row-h-md);
    }
    .sidebar-collapsed .sidebar .sidebar-group {
        align-items: center;
    }

    .sidebar-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--space-4) var(--space-4) var(--space-3);
        border-bottom: 1px solid var(--color-border-subtle);
    }

    .logo {
        display: flex;
        align-items: center;
        gap: 9px;
    }
    .logo-icon {
        width: 26px;
        height: 26px;
        flex: none;
        border-radius: var(--radius-sm);
        background: linear-gradient(150deg, #5e9ed6, #3f6fbf);
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: center;
    }
    .logo-text {
        font-weight: 600;
        font-size: var(--font-size-sm);
        letter-spacing: 0.02em;
        white-space: nowrap;
    }

    .sidebar-toggle {
        background: none;
        border: none;
        color: var(--color-text-muted);
        cursor: pointer;
        padding: var(--space-1);
        border-radius: var(--radius-sm);
        display: flex;
        transition: all var(--transition-fast);
    }
    .sidebar-toggle:hover {
        color: var(--color-text-primary);
        background: var(--color-bg-hover);
    }
    .sidebar-collapsed .sidebar-toggle {
        transform: rotate(180deg);
    }

    /* ─── Navigation ────────────────────────────────── */
    .sidebar-group {
        padding: var(--space-3) var(--space-3) var(--space-2);
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
    }
    .sidebar-group + .sidebar-group {
        border-top: 1px solid var(--color-border-subtle);
    }
    .nav-group-label {
        padding: var(--space-1) var(--space-3) var(--space-1);
    }

    .nav-item {
        display: flex;
        align-items: center;
        gap: var(--space-3);
        min-height: var(--row-h-md);
        padding: 0 var(--space-3);
        border-radius: var(--radius-sm);
        color: var(--color-text-secondary);
        font-size: var(--font-size-sm);
        font-weight: 500;
        transition: all var(--transition-fast);
        text-decoration: none;
        white-space: nowrap;
        /* Buttons (What's new) and links share the item style */
        background: none;
        border: none;
        cursor: pointer;
        font-family: var(--font-ui);
        width: 100%;
        text-align: left;
    }
    .nav-item:hover {
        color: var(--color-text-primary);
        background: var(--color-bg-hover);
    }
    .nav-item.active {
        background: color-mix(in srgb, var(--color-accent) 16%, transparent);
        color: var(--color-accent-hover);
        font-weight: 600;
    }

    /* ─── System group (foot of the rail) ───────────── */
    .sidebar-footer {
        margin-top: auto;
        border-top: 1px solid var(--color-border-subtle);
    }
    .nav-icon {
        position: relative;
        display: flex;
    }
    .whats-new-dot {
        position: absolute;
        top: -2px;
        right: -2px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--color-accent);
        border: 2px solid var(--color-bg-elevated);
    }

    /* ─── Main Content ──────────────────────────────── */
    .main-content {
        overflow-y: auto;
        height: 100vh;
        min-width: 0;
    }

    /* ─── Mobile bottom nav ─────────────────────────── */
    .mobile-nav {
        display: none;
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        height: var(--mobile-nav-height);
        z-index: 90;
        background: var(--color-bg-elevated);
        border-top: 1px solid var(--color-border);
        padding-bottom: env(safe-area-inset-bottom);
    }
    .mobile-nav-item {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 2px;
        color: var(--color-text-muted);
        font-size: 0.65rem;
        font-weight: 500;
        text-decoration: none;
        transition: color var(--transition-fast);
    }
    .mobile-nav-item.active {
        color: var(--color-accent-hover);
    }

    /* ─── Mobile ────────────────────────────────────── */
    @media (max-width: 768px) {
        /* A fixed-position sidebar leaves the grid flow, so the content
           auto-placed into the 0px sidebar column and rendered blank.
           Single column + bottom tab bar instead. */
        .app-shell,
        .app-shell.sidebar-collapsed {
            display: block;
        }
        .sidebar {
            display: none;
        }
        .mobile-nav {
            display: flex;
        }
        .main-content {
            height: calc(100dvh - var(--mobile-nav-height));
        }
    }
</style>
