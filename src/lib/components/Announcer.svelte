<script lang="ts">
    import { announcer } from '$lib/stores/announcer.svelte';
</script>

<!-- A log, not a status: a status is read out whole on every change, and here
     only what was added is news. Always in the page: a region that arrives
     together with its first message is often not read. -->
<div class="visually-hidden announcer" role="log" aria-live="polite" aria-relevant="additions">
    {#each announcer.items as message (message.id)}
        <p>{message.text}</p>
    {/each}
</div>

<style>
    /* Fixed, so it cannot make the document scroll past its own end */
    .announcer {
        position: fixed;
        top: 0;
        left: 0;
    }
</style>
