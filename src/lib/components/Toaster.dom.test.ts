// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import Toaster from './Toaster.svelte';
import { toast } from '$lib/stores/toast.svelte';

afterEach(() => { cleanup(); toast.items = []; vi.useRealTimers(); });

it('a second toast is an addition of its own, and the region does not have the first one read again', async () => {
    render(Toaster);
    toast.show('Highlight deleted', { action: { label: 'Undo', run: () => {} } });
    await tick();
    const first = document.querySelector('.toast');
    toast.show('Copied 1 verse');
    await tick();
    const region = screen.getByRole('status');
    expect([...region.children].map((t) => t.querySelector('.toast-message')!.textContent)).toEqual(['Highlight deleted', 'Copied 1 verse']);
    expect(region.firstElementChild).toBe(first);
    // A status is atomic unless it says otherwise (WAI-ARIA 1.2)
    expect(region.getAttribute('aria-atomic')).toBe('false');
});

it.each([
    ['Note saved', undefined, 4000],
    ['Note deleted', { label: 'Undo', run: () => {} }, 8000],
])('"%s" stays while the focus or the pointer is on it, and has its time again once both have left', async (message, action, lasts) => {
    vi.useFakeTimers();
    render(Toaster);
    toast.show(message, { action });
    await tick();
    const box = document.querySelector<HTMLElement>('.toast')!;
    const later = async (ms: number) => { vi.advanceTimersByTime(ms); await tick(); return !!document.querySelector('.toast'); };
    await fireEvent.pointerEnter(box);
    expect(await later(60_000)).toBe(true);
    screen.getByRole('button', { name: 'Dismiss' }).focus();
    await fireEvent.pointerLeave(box);
    expect(await later(60_000)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    expect(await later(lasts - 1)).toBe(true);
    expect(await later(1)).toBe(false);
});
