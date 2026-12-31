// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { SvelteURL } from 'svelte/reactivity';
import type { Annotation, VerseRecord } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';

// A theme is read chapter by chapter, so a long one can still be on its way
// when the reader has moved on to another.

const at = vi.hoisted(() => ({ url: undefined as unknown as URL }));
vi.mock('$app/state', () => ({ page: at }));
/** Chapters whose read a test holds back until it lets them go. */
const held = vi.hoisted(() => new Map<string, Promise<void>>());
const broken = vi.hoisted(() => ({ reads: false }));
vi.mock('@codex-scriptura/db', async (original) => {
    const real = await original<typeof import('@codex-scriptura/db')>();
    return { ...real, getChapter: async (...a: Parameters<typeof real.getChapter>) => { const answer = await real.getChapter(...a); await held.get(`${a[1]}.${a[2]}`); if (broken.reads) throw new Error('The connection was closed'); return answer; } };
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
afterEach(() => { cleanup(); held.clear(); broken.reads = false; vi.restoreAllMocks(); });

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

it('a theme that cannot be read says so under its own name, and can be tried again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(ThemesPage);
    await waitFor(() => expect(container.textContent).toContain('In the beginning'));
    broken.reads = true;
    at.url.search = '?t=rebirth';
    await waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('The connection was closed'));
    expect(container.querySelector('.loading-spinner')).toBeNull();
    expect(container.querySelector('h1')?.textContent).toMatch(/rebirth/i);
    expect(container.textContent).not.toContain('In the beginning');

    broken.reads = false;
    await fireEvent.click(container.querySelector('[role="alert"] button')!);
    await waitFor(() => expect(container.textContent).toContain('There was a man of the Pharisees'));
});
