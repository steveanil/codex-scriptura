<script lang="ts">
    import { goto } from '$app/navigation';
    import { onDestroy, onMount } from 'svelte';
    import { readerOpening } from '$lib/reader/opening';

    // The installed app starts here. The reader does not exist yet, so this page holds its turn until it does.
    const opened = readerOpening();
    onMount(() => {
        goto('/read', { replaceState: true })
            .catch((err) => console.error('[root] Could not open the reader:', err))
            .finally(opened);
    });
    onDestroy(opened);
</script>

<div class="welcome">
    <p>Redirecting to reader…</p>
</div>

<style>
    .welcome {
        display: flex;
        justify-content: center;
        align-items: center;
        height: 100vh;
        color: var(--color-text-muted);
    }
</style>
