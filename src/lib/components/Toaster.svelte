<script lang="ts">
    import { toast } from '$lib/stores/toast.svelte';

    let region: HTMLElement;
    // An Undo stays until it is used, so there can be more than fit: the newest is the one in view
    $effect(() => {
        void toast.items.length;
        region.scrollTop = region.scrollHeight;
    });
</script>

<!-- A status is read out whole on every change, so without aria-atomic="false" a
     second toast would have the one still up beside it said again -->
<div class="toaster" class:many={toast.items.length > 3} role="status" aria-live="polite" aria-atomic="false" bind:this={region}>
    {#each toast.items as t (t.id)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
            class="toast"
            onpointerenter={() => toast.hold(t.id)}
            onfocusin={() => toast.hold(t.id)}
            onpointerleave={(e) => { if (!e.currentTarget.contains(document.activeElement)) toast.release(t.id); }}
            onfocusout={(e) => { if (!e.currentTarget.matches(':hover')) toast.release(t.id); }}
        >
            <span class="toast-message">{t.message}</span>
            {#if t.action}
                <button class="toast-action" onclick={() => toast.act(t.id)}>{t.action.label}</button>
            {/if}
            <button class="toast-close" onclick={() => toast.dismiss(t.id)} aria-label="Dismiss" title="Dismiss">×</button>
        </div>
    {/each}
</div>

<style>
    .toaster {
        position: fixed;
        left: 50%;
        /* Clears the reader's fixed selection toolbar (bottom 24px, ~48px tall) */
        bottom: 5.5rem;
        transform: translateX(-50%);
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--space-2);
        /* Above every overlay in the app (highest is 501) */
        z-index: 600;
        pointer-events: none;
        max-width: min(420px, calc(100vw - 2 * var(--space-4)));
    }
    .toaster.many {
        display: block;
        max-height: 40vh;
        overflow-y: auto;
    }
    .toaster.many .toast + .toast {
        margin-top: var(--space-2);
    }
    .toast {
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: var(--space-3);
        padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
        background: var(--color-bg-elevated);
        color: var(--color-text-primary);
        border: 1px solid var(--color-border);
        border-radius: var(--radius-md);
        box-shadow: var(--shadow-lg);
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        animation: toast-in 160ms ease-out;
    }
    .toast-message {
        flex: 1;
    }
    .toast-action {
        padding: var(--space-1) var(--space-3);
        background: var(--color-accent-subtle);
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        color: var(--color-accent);
        font-family: var(--font-ui);
        font-size: var(--font-size-sm);
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
    }
    .toast-action:hover {
        background: color-mix(in srgb, var(--color-accent) 24%, transparent);
    }
    .toast-close {
        width: 28px;
        height: 28px;
        border: none;
        background: none;
        color: var(--color-text-muted);
        font-size: var(--font-size-lg);
        line-height: 1;
        border-radius: var(--radius-sm);
        cursor: pointer;
    }
    .toast-close:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
    }
    @keyframes toast-in {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: none; }
    }
    @media (max-width: 768px) {
        .toaster {
            bottom: calc(var(--mobile-nav-height) + 5rem + env(safe-area-inset-bottom));
        }
    }
</style>
