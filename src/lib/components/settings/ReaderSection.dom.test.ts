// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import type { VerseRecord } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';
import { preferences } from '$lib/stores/preferences.svelte';

/** Holds the book list of one translation back. */
const books = vi.hoisted(() => ({ of: '', until: undefined as Promise<void> | undefined }));
vi.mock('@codex-scriptura/db', async (original) => {
    const real = await original<typeof import('@codex-scriptura/db')>();
    return { ...real, getBookList: async (id: string) => { const answer = await real.getBookList(id); if (id === books.of) await books.until; return answer; } };
});

import ReaderSection from './ReaderSection.svelte';

const verse = (translationId: string, book: string, text: string): VerseRecord => ({ id: `${translationId}.${book}.1.1`, translationId, book, chapter: 1, verse: 1, osisId: `${book}.1.1`, text });
afterEach(() => { cleanup(); books.of = ''; });

it('the specimen is of the translation chosen last, though the one before was read more slowly', async () => {
    await db.verses.bulkPut([verse('OEB', 'John', 'the open one'), verse('KJV', 'Gen', 'the king\'s one')]);
    await preferences.load();
    preferences.update({ activeTranslation: 'OEB' });
    let letGo!: () => void;
    // It has no Genesis, which takes the specimen one more read
    books.of = 'OEB';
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

it('the books to start on are those of the translation chosen last, though the list of the one before came later', async () => {
    await db.verses.bulkPut([verse('OEB', 'John', 'the open one'), verse('KJV', 'Gen', 'the king\'s one'), verse('KJV', 'Exod', 'the king\'s one')]);
    await preferences.load();
    preferences.update({ activeTranslation: 'KJV', startup: { mode: 'fixed', book: 'John', chapter: 1 } });
    let letGo!: () => void;
    books.of = 'KJV';
    books.until = new Promise((r) => { letGo = r; });
    const { container } = render(ReaderSection);
    const offered = () => [...container.querySelectorAll('option')].map((o) => o.textContent!.trim()).filter((t) => ['Genesis', 'Exodus', 'John'].includes(t));
    await new Promise((r) => setTimeout(r, 30));
    preferences.update({ activeTranslation: 'OEB' });
    await new Promise((r) => setTimeout(r, 60));
    expect(offered()).toEqual(['John']);
    letGo();
    await new Promise((r) => setTimeout(r, 30));
    expect(offered()).toEqual(['John']);
});
