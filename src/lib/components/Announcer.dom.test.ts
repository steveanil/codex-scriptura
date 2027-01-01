// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { announce, announcer } from '$lib/stores/announcer.svelte';
import Announcer from './Announcer.svelte';

// A screen reader hears what is added to a live region, so these tests record
// the additions rather than reading the region afterwards.
let added: string[];
let removed: number;
let observer: MutationObserver;

beforeEach(async () => {
    vi.useFakeTimers();
    announcer.items = [];
    added = [];
    removed = 0;
    render(Announcer);
    await tick();
    observer = new MutationObserver(record);
    observer.observe(screen.getByRole('log'), { childList: true, characterData: true, subtree: true });
});
afterEach(() => {
    observer.disconnect();
    cleanup();
    vi.useRealTimers();
});

function record(changes: MutationRecord[]) {
    for (const change of changes) {
        const said = (n: Node) => !!n.textContent?.trim();
        added.push(...[...change.addedNodes].filter(said).map((n) => n.textContent!.trim()));
        removed += [...change.removedNodes].filter(said).length;
        // Words changed inside a message already said would be read again, or not at all
        if (change.type === 'characterData' && change.target.textContent?.trim()) added.push(`rewritten: ${change.target.textContent.trim()}`);
    }
}
async function heard() {
    await tick();
    record(observer.takeRecords());
    return added;
}

describe('the announcer (issue #557)', () => {
    it('is one polite region, in the page before anything is said', () => {
        const region = screen.getByRole('log');
        expect(region.getAttribute('aria-live')).toBe('polite');
        expect(region.getAttribute('aria-atomic')).not.toBe('true');
        expect(region.textContent?.trim()).toBe('');
    });

    it('says a message once', async () => {
        announce('Genesis 2');
        expect(await heard()).toEqual(['Genesis 2']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await heard()).toEqual(['Genesis 2']);
    });

    it('says two messages sent together, in order', async () => {
        announce('Selection cleared');
        announce('Genesis 2');
        expect(await heard()).toEqual(['Selection cleared', 'Genesis 2']);
    });

    it('a second message leaves the first in place', async () => {
        announce('Selection cleared');
        await heard();
        await vi.advanceTimersByTimeAsync(50);
        announce('Genesis 2');
        expect(await heard()).toEqual(['Selection cleared', 'Genesis 2']);
        expect(removed).toBe(0);
    });

    it('says the same words again when they are sent again', async () => {
        announce('Genesis 2');
        await heard();
        announce('Genesis 2');
        expect(await heard()).toEqual(['Genesis 2', 'Genesis 2']);
    });

    it('drops each message in time, and says nothing by doing so', async () => {
        announce('Genesis 2');
        await heard();
        await vi.advanceTimersByTimeAsync(4000);
        announce('Genesis 3');
        await heard();
        await vi.advanceTimersByTimeAsync(4000);
        expect(await heard()).toEqual(['Genesis 2', 'Genesis 3']);
        expect(screen.getByRole('log').textContent?.trim()).toBe('Genesis 3');
        await vi.advanceTimersByTimeAsync(4000);
        expect(await heard()).toEqual(['Genesis 2', 'Genesis 3']);
        expect(screen.getByRole('log').textContent?.trim()).toBe('');
    });
});
