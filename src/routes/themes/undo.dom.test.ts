// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import type { Annotation } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';
import { toast } from '$lib/stores/toast.svelte';

vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/themes?t=faith') } }));

import ThemesPage from './+page.svelte';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('a passage taken out of a theme, whose Undo fails, says so and is kept for another try', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const tag: Annotation = { id: 't', type: 'theme', book: 'Gen', verseStart: 'Gen.15.6', verseEnd: 'Gen.15.6', data: 'Faith', tags: ['faith'], created: 1, modified: 1, synced: false };
    await db.annotations.put(tag);
    const { container } = render(ThemesPage);
    await waitFor(() => expect(container.querySelector('.thread-card')).not.toBeNull());
    await fireEvent.click(container.querySelector('.thread-card button')!);
    await waitFor(() => expect(toast.items).toHaveLength(1));
    const refusing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('no room', 'QuotaExceededError'); });
    await toast.act(toast.items[0].id);
    refusing.mockRestore();
    expect(await db.annotations.count()).toBe(0);
    expect(toast.items.map((t) => [t.message, t.action?.label])).toEqual([['Removed Genesis 15:6 from this theme, and Undo failed', 'Try again']]);
    await toast.act(toast.items[0].id);
    expect((await db.annotations.toArray()).map((a) => a.verseStart)).toEqual(['Gen.15.6']);
    await waitFor(() => expect(container.querySelector('.thread-card')).not.toBeNull());
});
