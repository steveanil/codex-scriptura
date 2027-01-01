<script lang="ts">
    import { bookDisplayName, bookShortName } from '@codex-scriptura/core';

    /**
     * The book and chapter inside a passage trigger (the reader's bar and a
     * split pane's header). On a phone the trigger is as wide as the bar
     * leaves it, so the label shows the full name when it fits, else the
     * short one, else no name (issue #545). Both names stay laid out so
     * either can be measured; the one not shown is taken out of the flow.
     */
    let { book, chapter }: { book: string; chapter: number } = $props();

    let label: HTMLElement | undefined = $state();
    let fit = $state<'full' | 'short' | 'none'>('full');

    $effect(() => {
        const el = label;
        const trigger = el?.parentElement;
        if (!el || !trigger) return;
        const [full, short] = el.children;
        const measure = () => {
            const cs = getComputedStyle(trigger);
            const gap = parseFloat(cs.columnGap) || 0;
            let room = trigger.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            for (const child of trigger.children) {
                if (child !== el) room -= child.getBoundingClientRect().width + gap;
            }
            // Whole pixels, rounded against the name, so a fit is never cut by a fraction
            const fits = (name: Element) => Math.ceil(name.getBoundingClientRect().width) <= Math.floor(room);
            fit = fits(full) ? 'full' : fits(short) ? 'short' : 'none';
        };
        const ro = new ResizeObserver(measure);
        ro.observe(trigger);
        for (const child of [...trigger.children, full, short]) ro.observe(child);
        return () => ro.disconnect();
    });
</script>

<span class="book-label" data-fit={fit} bind:this={label}>
    <span class="book-name">{bookDisplayName(book)}</span>
    <span class="book-short" aria-hidden="true">{bookShortName(book)}</span>
</span>
<span class="chapter-badge">{chapter}</span>

<style>
    /* Desktop: the trigger sizes to the full name, as it always has */
    .book-label { display: contents; }
    .book-short { display: none; }

    .chapter-badge {
        background: var(--color-accent-subtle);
        color: var(--color-text-primary);
        padding: 0 var(--space-2);
        border-radius: var(--radius-sm);
        font-size: var(--font-size-xs);
        font-weight: 700;
    }

    @media (max-width: 768px) {
        .book-label {
            display: flex;
            position: relative;
            flex: 0 1 auto;
            min-width: 0;
            overflow: hidden;
        }
        .book-name,
        .book-short {
            display: block;
            white-space: nowrap;
        }
        [data-fit='full'] .book-short,
        [data-fit='short'] .book-name,
        [data-fit='none'] .book-name,
        [data-fit='none'] .book-short {
            position: absolute;
            top: 0;
            left: 0;
            visibility: hidden;
        }
        /* With no name the label is empty: take back the trigger's gap after it */
        .book-label[data-fit='none'] { margin-inline-end: calc(-1 * var(--space-1)); }
        .chapter-badge {
            flex: none;
            padding: 0 var(--space-1);
        }
    }
</style>
