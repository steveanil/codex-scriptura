// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import type { VerseRecord } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';
import { preferences } from '$lib/stores/preferences.svelte';

/** Holds the book list of a translation without Genesis back, which its specimen needs one more read for. */
const books = vi.hoisted(() => ({ until: undefined as Promise<void> | undefined }));
vi.mock('@codex-scriptura/db', async (original) => {
    const real = await original<typeof import('@codex-scriptura/db')>();
    return { ...real, getBookList: async (id: string) => { const answer = await real.getBookList(id); if (id === 'OEB') await books.until; return answer; } };
});

import ReaderSection from './ReaderSection.svelte';

const verse = (translationId: string, book: string, text: string): VerseRecord => ({ id: `${translationId}.${book}.1.1`, translationId, book, chapter: 1, verse: 1, osisId: `${book}.1.1`, text });
afterEach(cleanup);

it('the specimen is of the translation chosen last, though the one before was read more slowly', async () => {
    await db.verses.bulkPut([verse('OEB', 'John', 'the open one'), verse('KJV', 'Gen', 'the king\'s one')]);
    await preferences.load();
    preferences.update({ activeTranslation: 'OEB' });
    let letGo!: () => void;
    books.until = new Promise((r) => { letGo = r; });
    const { container } = render(ReaderSection);
    const specimen = () => container.querySelector('.specimen')?.textContent ?? '';
    await new Promise((r) => setTimeout(r, 30));
    preferences.update({ activeTranslation: 'KJV' });
    await waitFor(() => expect(specimen()).toContain('the king\'s one'));
    letGo();
    await new Promise((r) => setTimeout(r, 30));
    expect(specimen()).toContain('the king\'s one');
});
