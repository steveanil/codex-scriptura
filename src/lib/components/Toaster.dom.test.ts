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

it('a toast stays while the focus or the pointer is on it, and goes some time after both have left', async () => {
    vi.useFakeTimers();
    render(Toaster);
    toast.show('Note saved');
    await tick();
    const box = document.querySelector<HTMLElement>('.toast')!;
    const later = async (ms: number) => { vi.advanceTimersByTime(ms); await tick(); return !!document.querySelector('.toast'); };
    await fireEvent.pointerEnter(box);
    expect(await later(60_000)).toBe(true);
    screen.getByRole('button', { name: 'Dismiss' }).focus();
    await fireEvent.pointerLeave(box);
    expect(await later(60_000)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    expect(await later(3999)).toBe(true);
    expect(await later(1)).toBe(false);
});
