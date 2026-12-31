// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { SvelteURL } from 'svelte/reactivity';
import type { Annotation, VerseRecord } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';

// A theme is read chapter by chapter, so a long one can still be on its way
// when the reader has moved on to another.

const at = vi.hoisted(() => ({ url: undefined as unknown as URL }));
vi.mock('$app/state', () => ({ page: at }));
/** Chapters whose read a test holds back until it lets them go. */
const held = vi.hoisted(() => new Map<string, Promise<void>>());
vi.mock('@codex-scriptura/db', async (original) => {
    const real = await original<typeof import('@codex-scriptura/db')>();
    return { ...real, getChapter: async (...a: Parameters<typeof real.getChapter>) => { const answer = await real.getChapter(...a); await held.get(`${a[1]}.${a[2]}`); return answer; } };
});

import ThemesPage from './+page.svelte';

const verse = (book: string, chapter: number, text: string): VerseRecord => ({ id: `KJV.${book}.${chapter}.1`, translationId: 'KJV', book, chapter, verse: 1, osisId: `${book}.${chapter}.1`, text });
const tag = (id: string, theme: string, book: string, chapter: number): Annotation =>
    ({ id, type: 'theme', book, verseStart: `${book}.${chapter}.1`, verseEnd: `${book}.${chapter}.1`, data: theme, tags: [theme.toLowerCase()], created: 1, modified: 1, synced: false });

beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.verses.bulkPut([verse('Gen', 1, 'In the beginning'), verse('John', 3, 'There was a man of the Pharisees')]);
    await db.annotations.bulkPut([tag('1', 'Creation', 'Gen', 1), tag('2', 'Rebirth', 'John', 3)]);
    at.url = new SvelteURL('http://localhost/themes?t=creation');
});
afterEach(() => { cleanup(); held.clear(); });

it('a theme whose verses arrive after the reader went to another does not take its place', async () => {
    let letGo!: () => void;
    held.set('Gen.1', new Promise((r) => { letGo = r; }));
    const { container } = render(ThemesPage);
    await new Promise((r) => setTimeout(r, 30));
    at.url.search = '?t=rebirth';
    await waitFor(() => expect(container.textContent).toContain('There was a man of the Pharisees'));
    letGo();
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).toContain('There was a man of the Pharisees');
    expect(container.textContent).not.toContain('In the beginning');
    expect(container.querySelector('h1')?.textContent).toContain('Rebirth');
});
