// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import Toaster from './Toaster.svelte';
import { toast } from '$lib/stores/toast.svelte';

afterEach(() => { cleanup(); toast.items = []; });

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
