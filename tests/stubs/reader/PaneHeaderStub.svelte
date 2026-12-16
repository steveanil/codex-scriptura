<!-- Stands in for PaneHeader in workspace tests: raises the picker's verse
     callback and the close button, nothing else. -->
<script lang="ts">
    import type { Translation } from '@codex-scriptura/core';
    import type { PaneState } from '$lib/stores/splitPanes.svelte';

    let { pane, onClose, onVerse }: {
        pane: PaneState;
        translations: Translation[];
        canClose?: boolean;
        onClose?: () => void;
        onVerse?: (verse: number) => void;
    } = $props();
</script>

<div data-testid="pane-header" data-loc="{pane.translation}:{pane.book}.{pane.chapter}">
    <button onclick={() => onVerse?.(3)}>picker verse</button>
    <button onclick={() => onClose?.()}>close pane</button>
</div>
