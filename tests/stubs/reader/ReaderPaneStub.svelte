<!-- Stands in for ReaderPane in workspace tests: shows the pane's location,
     offers one passage link of each kind, and logs flashes and returns. -->
<script lang="ts">
    import type { PaneState } from '$lib/stores/splitPanes.svelte';
    import type { PassageTarget } from '$lib/reader/navigation';
    import { stubLog } from './log';

    let { pane, onNavigate, onOpenAnnotationSidebar }: {
        pane: PaneState;
        onNavigate?: (target: PassageTarget, inNewPane?: boolean) => void;
        onOpenAnnotationSidebar: () => void;
        [prop: string]: unknown;
    } = $props();

    export function flashVerse(verse: number | string) {
        stubLog.flashes.push(`${pane.translation}:${pane.book}.${pane.chapter}:${verse}`);
    }
    export function getScrollFraction() { return 0; }
    export function setScrollFraction(fraction: number) {
        stubLog.scrolls.push(`${pane.translation}:${pane.book}.${pane.chapter}:${fraction}`);
    }
    export function getScrollAnchor() { return null; }
    export function setScrollAnchor(_anchor: unknown) { return false; }
    export function readingVerse() { return stubLog.reading; }
    export function resumeAt(verse: number | undefined) {
        stubLog.resumes.push(`${pane.translation}:${pane.book}.${pane.chapter}:${verse ?? 'scroll place'}`);
    }
    export function returnToText() {}
</script>

<div class="reader-content" data-testid="pane" data-loc="{pane.translation}:{pane.book}.{pane.chapter}" data-loading={pane.loading} data-went-to={pane.wentTo && `${pane.wentTo.verse} ${pane.wentTo.asked ? 'asked' : 'in passing'} ${pane.wentTo.nth}`}>
    <button onclick={() => onNavigate?.({ book: 'Exod', chapter: 2, verse: 3 })}>xref</button>
    <button onclick={() => onNavigate?.({ book: 'Ps', chapter: 3 }, true)}>open in split</button>
    <button onclick={onOpenAnnotationSidebar}>notes</button>
</div>
