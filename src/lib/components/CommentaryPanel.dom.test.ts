// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { commentaryBlockKeys, toCommentaryEntry, type DatasetManifest, type RawCommentaryEntry } from '@codex-scriptura/core';
import { db, type getCommentaryForChapter as GetChapter } from '@codex-scriptura/db';
import { datasetStatus } from '$lib/stores/datasetStatus.svelte';
import { retryDataset } from '$lib/seed';
import type { CommentaryPlace } from '$lib/commentary-reading';
import CommentaryPanel from './CommentaryPanel.svelte';

vi.mock('$lib/seed', () => ({ retryDataset: vi.fn() }));
// A promise here holds the list back until the test settles it
let manifest: DatasetManifest | null | Promise<DatasetManifest | null> = null;
vi.mock('$lib/data-manifest', async (original) => ({ ...(await original<typeof import('$lib/data-manifest')>()), getDataManifest: async () => manifest, refreshDataManifest: async () => manifest }));
// A test can stand in for the chapter query to hold it pending or make it fail; otherwise the real one runs
let chapterQuery: typeof GetChapter | null = null;
vi.mock('@codex-scriptura/db', async (original) => {
    const real = await original<typeof import('@codex-scriptura/db')>();
    return { ...real, getCommentaryForChapter: (...a: Parameters<typeof GetChapter>) => (chapterQuery ?? real.getCommentaryForChapter)(...a) };
});

const DATASET = 'commentary:catena-aurea', RESOURCE = 'catena-aurea';
const resource = (id: string, title: string) => ({
    id, type: 'commentary', title, author: 'Thomas Aquinas', publisher: 'J. H. Parker, Oxford, 1841', language: 'en',
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: 'catena-1841-john-1', name: 'Catena Aurea, Oxford 1841', url: 'https://archive.org/details/catenaaureacomme04thomuoft', license: 'public-domain' }],
    version: 'v1',
});
const dataset = (id: string, resourceId: string) => ({ id, version: 'v1', contentHash: 'a'.repeat(64), recordCount: 2, files: [`${id}.json`], resourceId, contentFormat: 'codex-commentary-markdown/1' });
const asManifest = (pairs: [string, string, string][]) => ({ datasets: pairs.map(([d, r]) => dataset(d, r)), resources: pairs.map(([, r, t]) => resource(r, t)) }) as unknown as DatasetManifest;

const first = '> In the beginning was the Word.\n\n**Chrysostom.** (*Chrys. Hom. iv.*) Because it is an especial attribute of God.\n\n**Bede.** As if to say.';
const second = '> In him was life.\n\n**Origen.** (*Orig. t. ii. c. 12.*) Life here is not the life common to all.';
const raw: RawCommentaryEntry[] = [
    { id: 'catena-john-1-1', startRef: 'John.1.1', endRef: 'John.1.2', content: first, source: { item: 'catenaaureacomme04thomuoft', leafStart: 14, leafEnd: 15, pageStart: '5' },
        excerpts: [{ key: commentaryBlockKeys(first)[1], leaf: 14, citation: 'checked', reviewed: '2026-11-14', reviewer: 'ai' }, { key: commentaryBlockKeys(first)[2], leaf: 15 }] },
    { id: 'catena-john-1-4', startRef: 'John.1.4', endRef: 'John.1.4', content: second, source: { item: 'catenaaureacomme04thomuoft', leafStart: 22, leafEnd: 27 },
        excerpts: [{ key: commentaryBlockKeys(second)[1], leaf: 26, citation: 'unverified' }] },
];
const receipt = (id: string) => db.datasets.put({ id, version: 'v1', contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 2, resourceId: RESOURCE });
const mount = (props: Record<string, unknown> = {}) => render(CommentaryPanel, { bookId: 'John', chapter: 1, ...props });
const refs = (c: HTMLElement) => [...c.querySelectorAll('.entry')].map((e) => e.getAttribute('data-entry'));
const rows = (c: HTMLElement) => [...c.querySelectorAll('.outline-row')].map((e) => e.getAttribute('data-entry'));
const q = (c: HTMLElement, sel: string) => c.querySelector<HTMLElement>(sel)!;
const barText = (c: HTMLElement) => q(c, '.passage-ref').textContent!.replace(/\s+/g, ' ').trim();
const openOutline = async (c: HTMLElement) => {
    if (q(c, '.passage-ref').getAttribute('aria-expanded') !== 'true') await fireEvent.click(q(c, '.passage-ref'));
    await vi.waitFor(() => expect(c.querySelector('.passage-outline')).not.toBeNull());
};
const addEntry = (id: string, startRef: string, endRef: string, content: string) => db.commentaryEntries.put(toCommentaryEntry({ id, startRef, endRef, content }, RESOURCE));

beforeEach(async () => {
    manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea']]);
    datasetStatus.watch();
    datasetStatus.setPhase('done');
    await db.commentaryEntries.clear();
    await db.datasets.clear();
    await db.resources.clear();
    await db.commentaryEntries.bulkPut(raw.map((e) => toCommentaryEntry(e, RESOURCE)));
});
afterEach(() => { cleanup(); chapterQuery = null; vi.mocked(retryDataset).mockClear(); });

describe('CommentaryPanel (issues #366, #537)', () => {
    it('shows one passage under a passage bar, and the outline holds every passage with the work\'s author, source and licence', async () => {
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        // Only the passage being read is in the DOM: its lemma, then its excerpts
        expect(container.querySelectorAll('.commentary')).toHaveLength(1);
        expect(container.textContent).not.toContain('Life here is not the life common to all.');
        expect(barText(container)).toBe('John 1:1-2 1/2, passage 1 of 2');
        expect(q(container, '.ref-place').getAttribute('aria-hidden')).toBe('true');
        expect(q(container, '.passage-ref').hasAttribute('aria-controls')).toBe(false);
        expect(q(container, 'nav.passage-bar').getAttribute('aria-label')).toBe('Commentary passage');
        expect(q(container, '.lemma-text').tagName).toBe('BLOCKQUOTE');
        expect(q(container, '.lemma-text').textContent).toBe('In the beginning was the Word.');
        expect(container.querySelector('.entry .commentary blockquote')).toBeNull();
        expect(container.querySelector('.entry strong')?.textContent).toBe('Chrysostom.');
        await openOutline(container);
        expect(refs(container)).toEqual([]);
        expect(q(container, '.passage-ref').getAttribute('aria-controls')).toBe(q(container, '.passage-outline').id);
        expect(rows(container)).toEqual(['catena-john-1-1', 'catena-john-1-4']);
        expect(container.querySelector('.resource h3')?.textContent).toBe('Catena Aurea');
        expect([...container.querySelectorAll('.resource .byline')].map((p) => p.textContent!.trim())).toEqual(['Thomas Aquinas, J. H. Parker, Oxford, 1841', 'Public domain · source: Catena Aurea, Oxford 1841']);
        expect(container.querySelector('.resource a')?.getAttribute('href')).toBe('https://archive.org/details/catenaaureacomme04thomuoft');
        expect([...container.querySelectorAll('.row-ref')].map((s) => s.textContent)).toEqual(['John 1:1-2', 'John 1:4']);
        expect([...container.querySelectorAll('.row-count')].map((s) => s.textContent)).toEqual(['2 excerpts', '1 excerpt']);
        expect([...container.querySelectorAll('.row-lemma')].map((s) => s.textContent)).toEqual(['In the beginning was the Word.', 'In him was life.']);
    });

    it('with no manifest to fetch, lists the commentaries installed on the device', async () => {
        manifest = null;
        await db.resources.put(resource(RESOURCE, 'Catena Aurea') as never);
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await openOutline(container);
        expect(container.querySelector('.resource h3')?.textContent).toBe('Catena Aurea');
        expect(container.textContent).not.toContain('carries no commentary');
    });

    it('shows an installed commentary while the manifest is still out, and keeps showing it when more are listed', async () => {
        await db.resources.put(resource(RESOURCE, 'Catena Aurea') as never);
        await receipt(DATASET);
        let arrives!: (m: DatasetManifest) => void;
        manifest = new Promise((r) => { arrives = r; });
        const onResource = vi.fn<(title: string | null) => void>();
        const { container } = mount({ onResource });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await fireEvent.click(q(container, '.passage-next'));
        await openOutline(container);
        expect(container.querySelector('.resource-pick')).toBeNull();

        const deploy = asManifest([['commentary:haydock', 'haydock', 'Haydock'], [DATASET, RESOURCE, 'Catena Aurea']]);
        deploy.resources[1].license.name = 'Public domain, as corrected';
        arrives(deploy);
        await vi.waitFor(() => expect([...container.querySelectorAll('.resource-pick option')].map((o) => o.textContent)).toEqual(['Catena Aurea', 'Haydock']));
        expect(container.querySelector('.resource h3')?.textContent).toBe('Catena Aurea');
        expect(container.querySelector('.resource .about')?.textContent).toContain('Public domain, as corrected');
        expect(barText(container)).toBe('John 1:4 2/2, passage 2 of 2');
        expect(onResource.mock.calls).toEqual([['Catena Aurea']]);
    });

    it('keeps an installed commentary that the deploy no longer lists', async () => {
        manifest = asManifest([]);
        await db.resources.put(resource(RESOURCE, 'Catena Aurea') as never);
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        expect(container.textContent).not.toContain('carries no commentary');
    });

    it('with nothing installed, does not say that there is none before the manifest has said so', async () => {
        let arrives!: (m: DatasetManifest) => void;
        manifest = new Promise((r) => { arrives = r; });
        const { container } = mount();
        await new Promise((r) => setTimeout(r, 30));
        expect(container.textContent).toContain('Loading the commentary list');
        arrives(asManifest([]));
        await vi.waitFor(() => expect(container.textContent).toContain('This build carries no commentary yet.'));
    });

    describe('with no manifest and nothing installed', () => {
        const retry = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('.panel-state [role="alert"] button')!;
        async function unreached() {
            manifest = null;
            const view = mount();
            await vi.waitFor(() => expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('The library data could not be reached.'));
            expect(view.container.textContent).not.toContain('carries no commentary');
            return view;
        }

        it('says that the library could not be reached, and a retry that reaches it lists and installs what it has', async () => {
            const { container } = await unreached();
            await fireEvent.click(retry(container));
            await vi.waitFor(() => expect(retry(container).textContent?.trim()).toBe('Retry'));
            expect(container.textContent).toContain('The library data could not be reached.');
            expect(retryDataset).not.toHaveBeenCalled();

            manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea']]);
            await fireEvent.click(retry(container));
            await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
            expect(vi.mocked(retryDataset).mock.calls.map(([id]) => id)).toEqual([DATASET]);
            await receipt(DATASET);
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        });

        it('and a manifest that lists none, says that the build carries none', async () => {
            const { container } = await unreached();
            manifest = asManifest([]);
            await fireEvent.click(retry(container));
            await vi.waitFor(() => expect(container.textContent).toContain('This build carries no commentary yet.'));
            expect(container.querySelector('[role="alert"]')).toBeNull();
        });

        it('lists by itself what a later run finds when the connection is back', async () => {
            const { container } = await unreached();
            manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea']]);
            datasetStatus.setPhase('enhancing');
            await vi.waitFor(() => expect(container.querySelector('.passage-bar')).not.toBeNull());
            expect(container.querySelector('.panel-state')).toBeNull();
            expect(retryDataset).not.toHaveBeenCalled();
        });
    });

    it('says once that citations are OCR readings unless marked, and marks each one', async () => {
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
        expect([...container.querySelectorAll('.excerpt-meta')].map((m) => m.getAttribute('data-citation'))).toEqual(['checked', 'none']);
        expect([...container.querySelectorAll('.page-link')].map((a) => a.getAttribute('href'))).toEqual([14, 15].map((n) => `https://archive.org/details/catenaaureacomme04thomuoft/page/n${n}`));
        // The passage's own link, at its foot, opens the first scanned page of the passage
        expect(container.querySelector('.passage-foot .scan-link')?.getAttribute('href')).toBe('https://archive.org/details/catenaaureacomme04thomuoft/page/n14');
        expect(container.querySelector('.passage-foot .scan-link')?.textContent).toBe('p. 5');
        await fireEvent.click(q(container, '.passage-next'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect([...container.querySelectorAll('.excerpt-meta')].map((m) => m.getAttribute('data-citation'))).toEqual(['unverified']);
        expect([...container.querySelectorAll('.page-link')].map((a) => a.getAttribute('href'))).toEqual(['https://archive.org/details/catenaaureacomme04thomuoft/page/n26']);
        expect(container.querySelector('.passage-foot .scan-link')?.textContent).toBe('Scan');
        await openOutline(container);
        expect(container.querySelectorAll('.provenance-note')).toHaveLength(1);
        expect(container.querySelector('.provenance-note')!.textContent).toContain('unless it is marked as checked against the page');
    });

    it('says under "About this text" what the resource says of itself, and nothing of its own about how the text was made', async () => {
        const said = 'Read from scans by OCR. The Greek words of the edition are not reproduced.';
        manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea']]);
        manifest.resources[0].description = said;
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
        await openOutline(container);
        expect([...container.querySelectorAll('.about .note')].map((p) => p.textContent!.trim())).toEqual([said, "A margin citation is the OCR's reading unless it is marked as checked against the page; each excerpt links to the page it was read from."]);
    });

    it('steps with previous and next, which stay focusable and do nothing at either end', async () => {
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        const prev = q(container, '.passage-prev'), next = q(container, '.passage-next');
        expect(prev.getAttribute('aria-disabled')).toBe('true');
        expect(prev.hasAttribute('disabled')).toBe(false);
        expect(next.getAttribute('aria-disabled')).toBeNull();
        await fireEvent.click(prev);
        expect(refs(container)).toEqual(['catena-john-1-1']);
        expect(container.querySelector('.passage-foot')!.textContent).toContain('Next: John 1:4');
        await fireEvent.click(next);
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(barText(container)).toBe('John 1:4 2/2, passage 2 of 2');
        expect(next.getAttribute('aria-disabled')).toBe('true');
        expect(container.querySelector('.passage-foot')!.textContent).not.toContain('Next:');
        expect(container.querySelector('[aria-live="polite"]')!.textContent).toBe('John 1:4, passage 2 of 2');
        await fireEvent.click(next);
        expect(refs(container)).toEqual(['catena-john-1-4']);
        await fireEvent.click(prev);
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
    });

    it('marks the passage being read and the passages selected in the Bible in the outline, and a row goes there', async () => {
        await receipt(DATASET);
        const { container } = mount({ selectedVerses: [4] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        await fireEvent.click(q(container, '.passage-prev'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        expect(container.querySelector('.passage-foot')!.textContent).toContain('Selected: John 1:4');
        // A link at the foot moves the panel and leaves focus on the reference
        const selectedLink = [...container.querySelectorAll<HTMLElement>('.passage-foot .foot-link')].find((b) => b.textContent!.startsWith('Selected:'))!;
        selectedLink.focus();
        await fireEvent.click(selectedLink);
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
        await fireEvent.click(q(container, '.passage-prev'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        const nextLink = [...container.querySelectorAll<HTMLElement>('.passage-foot .foot-link')].find((b) => b.textContent!.startsWith('Next:'))!;
        nextLink.focus();
        await fireEvent.click(nextLink);
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
        await fireEvent.click(q(container, '.passage-prev'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await openOutline(container);
        const current = [...container.querySelectorAll('.outline-row')].map((r) => [r.getAttribute('data-entry'), r.getAttribute('aria-current'), r.querySelector('.row-mark')?.textContent ?? null, r.querySelector('.visually-hidden')?.textContent ?? null]);
        expect(current).toEqual([['catena-john-1-1', 'true', null, null], ['catena-john-1-4', null, 'selected', ', selected in the Bible']]);
        const tag = q(container, '.row-mark');
        expect([tag.getAttribute('aria-hidden'), tag.getAttribute('title')]).toEqual(['true', 'Covers a verse selected in the Bible text']);
        expect(container.querySelector('.outline-list')?.tagName).toBe('OL');
        await fireEvent.click(q(container, '.outline-row[data-entry="catena-john-1-4"]'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(q(container, '.passage-ref').getAttribute('aria-expanded')).toBe('false');
        await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
    });

    it('follows a new verse, keeps its passage when the selection is cleared or narrowed, and says when no passage covers a verse', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount({ selectedVerses: [2] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('true');
        await rerender({ selectedVerses: [2, 4] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        // Clear: nothing changes
        await rerender({ selectedVerses: [] });
        await new Promise((r) => setTimeout(r, 20));
        expect(refs(container)).toEqual(['catena-john-1-4']);
        await rerender({ selectedVerses: [3] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent).toBe('Nothing in this commentary covers verse 3.'));
        expect(refs(container)).toEqual(['catena-john-1-4']);
        await rerender({ selectedVerses: [], chapter: 2 });
        await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on John 2.'));
        expect(refs(container)).toEqual([]);
        expect(container.querySelector('.reader-line')).toBeNull();
        // Back in the chapter: to the passage it was left at (issue #635)
        await rerender({ chapter: 1 });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
    });

    it('opened after the reader went to a verse, begins at the passage on it; on show, goes to one asked for and stays for one followed in passing', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount({ wentTo: { verse: 4, asked: true, nth: 1 } });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(container.querySelector('.row-mark')).toBeNull();
        await rerender({ wentTo: { verse: 1, asked: false, nth: 2 } });
        await new Promise((r) => setTimeout(r, 20));
        expect(refs(container)).toEqual(['catena-john-1-4']);
        await rerender({ wentTo: { verse: 1, asked: true, nth: 3 } });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        // A verse no passage covers is named, and the notice goes with the next verse gone to
        await rerender({ wentTo: { verse: 3, asked: true, nth: 4 } });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent).toBe('Nothing in this commentary covers verse 3.'));
        await rerender({ wentTo: { verse: 2, asked: true, nth: 5 } });
        await vi.waitFor(() => expect(container.querySelector('.reader-line')).toBeNull());
        expect(refs(container)).toEqual(['catena-john-1-1']);
    });

    describe('the outline, from the keyboard (issue #635)', () => {
        const ids = Array.from({ length: 12 }, (_, i) => `fx-mark-1-${i + 1}`);
        // jsdom lays nothing out: rows and paragraphs are 100px tall, in a view 250px high that starts at 0
        beforeEach(async () => {
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const view = this.closest('.passage-scroll');
                if (this === view) return { top: 0, bottom: 250, height: 250 } as DOMRect;
                const i = view ? [...view.querySelectorAll('.outline-row, .entry .commentary > p')].indexOf(this) : -1;
                const at = i < 0 ? 0 : i * 100 - view!.scrollTop;
                return { top: at, bottom: at + 100, height: 100 } as DOMRect;
            });
            await db.commentaryEntries.clear();
            for (const [i, id] of ids.entries()) await addEntry(id, `Mark.1.${i + 1}`, `Mark.1.${i + 1}`, `> Verse ${i + 1}.\n\n${Array.from({ length: 8 }, (_, n) => `**Fixture Father.** Paragraph ${n}.`).join('\n\n')}`);
            await receipt(DATASET);
        });
        afterEach(() => vi.restoreAllMocks());
        const focused = () => document.activeElement?.getAttribute('data-entry') ?? document.activeElement?.className;
        const openAt = async (verse: number) => {
            const view = mount({ bookId: 'Mark', selectedVerses: [verse] });
            await vi.waitFor(() => expect(refs(view.container)).toEqual([ids[verse - 1]]));
            q(view.container, '.passage-ref').focus();
            await openOutline(view.container);
            await vi.waitFor(() => expect(focused()).toBe(ids[verse - 1]));
            return view.container;
        };

        it('opens with the row of the passage being read in the middle of the view and focused, and from the top when it is there already', async () => {
            let c = await openAt(9);
            expect(q(c, '.passage-scroll').scrollTop).toBe(725);
            cleanup();
            c = await openAt(2);
            expect(q(c, '.passage-scroll').scrollTop).toBe(0);
        });

        it('is one Tab stop, and the arrows, Home and End go through its rows', async () => {
            const c = await openAt(9);
            const stops = () => [...c.querySelectorAll<HTMLElement>('.outline-row')].filter((r) => r.tabIndex === 0).map((r) => r.dataset.entry);
            expect(stops()).toEqual([ids[8]]);
            for (const [key, to] of [['ArrowDown', 9], ['ArrowUp', 8], ['ArrowUp', 7], ['End', 11], ['ArrowDown', 11], ['Home', 0], ['ArrowUp', 0]] as const) {
                await fireEvent.keyDown(document.activeElement!, { key });
                expect(focused()).toBe(ids[to]);
                expect(stops()).toEqual([ids[to]]);
            }
        });

        it('Escape, and the row of the passage being read, go back to where it was being read, with the focus on the reference', async () => {
            for (const leave of [() => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }), () => fireEvent.click(document.activeElement!)]) {
                const { container } = mount({ bookId: 'Mark', selectedVerses: [9] });
                await vi.waitFor(() => expect(refs(container)).toEqual([ids[8]]));
                q(container, '.passage-scroll').scrollTop = 330;
                await fireEvent.scroll(q(container, '.passage-scroll'));
                await openOutline(container);
                await vi.waitFor(() => expect(focused()).toBe(ids[8]));
                await leave();
                await vi.waitFor(() => expect(refs(container)).toEqual([ids[8]]));
                await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
                expect(q(container, '.passage-scroll').scrollTop).toBe(330);
                cleanup();
            }
        });

        it('Escape elsewhere on the page leaves it open', async () => {
            const c = await openAt(9);
            (document.activeElement as HTMLElement).blur();
            await fireEvent.keyDown(document.body, { key: 'Escape' });
            expect(c.querySelector('.passage-outline')).not.toBeNull();
        });

        it.each(['dialog', 'menu'])('one Escape closes the %s over it, and the next one closes the outline', async (role) => {
            const c = await openAt(9);
            const row = document.activeElement as HTMLElement;
            const layer = document.createElement('div');
            layer.setAttribute('role', role);
            document.body.append(layer);
            // Closed by a window listener of its own, with the focus left in the outline
            window.addEventListener('keydown', () => layer.remove(), { once: true });
            await fireEvent.keyDown(row, { key: 'Escape' });
            expect([layer.isConnected, !!c.querySelector('.passage-outline')]).toEqual([false, true]);
            await fireEvent.keyDown(row, { key: 'Escape' });
            await vi.waitFor(() => expect(c.querySelector('.passage-outline')).toBeNull());
        });

        it('Escape in a field elsewhere that hands the focus back to it leaves it open', async () => {
            const c = await openAt(9);
            const row = document.activeElement as HTMLElement;
            const field = document.createElement('input');
            field.addEventListener('keydown', () => { field.remove(); row.focus(); });
            document.body.append(field);
            field.focus();
            await fireEvent.keyDown(field, { key: 'Escape' });
            expect([!!c.querySelector('.passage-outline'), document.activeElement === row]).toEqual([true, true]);
        });

        it('another commentary chosen in it leaves it at the top, where its selector is, with one Tab stop among the other rows', async () => {
            manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea'], ['commentary:haydock', 'haydock', 'Haydock']]);
            await receipt('commentary:haydock');
            for (let v = 1; v <= 12; v++) await db.commentaryEntries.put(toCommentaryEntry({ id: `haydock-${v}`, startRef: `Mark.1.${v}`, endRef: `Mark.1.${v}`, content: `> Verse ${v}.\n\nA note.` }, 'haydock'));
            const c = await openAt(9);
            await fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
            q(c, '.passage-scroll').scrollTop = 0;
            const select = c.querySelector('select')!;
            select.focus();
            select.value = 'haydock';
            select.dispatchEvent(new Event('change', { bubbles: true }));
            await vi.waitFor(() => expect(rows(c)[8]).toBe('haydock-9'));
            await new Promise((r) => setTimeout(r, 20));
            expect(q(c, '.passage-scroll').scrollTop).toBe(0);
            expect([...c.querySelectorAll<HTMLElement>('.outline-row')].filter((r) => r.tabIndex === 0).map((r) => r.dataset.entry)).toEqual(['haydock-9']);
        });
    });

    describe('the notice for a verse no passage covers lasts until the reader\'s next change', () => {
        const noticeText = (c: HTMLElement) => c.querySelector('.reader-line')?.textContent ?? null;
        // John 1 here has 1:1-2 and 1:4, so verses 3 and 5 are covered by nothing
        async function withNotice(props: Record<string, unknown> = {}) {
            await receipt(DATASET);
            const view = mount({ selectedVerses: [1], ...props });
            await vi.waitFor(() => expect(refs(view.container)).toEqual(['catena-john-1-1']));
            await view.rerender({ selectedVerses: [1, 3] });
            await vi.waitFor(() => expect(noticeText(view.container)).toBe('Nothing in this commentary covers verse 3.'));
            return view;
        }
        const settle = () => new Promise((r) => setTimeout(r, 30));

        it('goes when the selection is emptied, or the verse deselected', async () => {
            const a = await withNotice();
            await a.rerender({ selectedVerses: [] });
            await settle();
            expect(noticeText(a.container)).toBeNull();
            expect(refs(a.container)).toEqual(['catena-john-1-1']);
            cleanup();
            const b = await withNotice();
            await b.rerender({ selectedVerses: [1] });
            await settle();
            expect(noticeText(b.container)).toBeNull();
        });

        it('goes when a covered verse of the passage being read is added, and the passage stays', async () => {
            const { container, rerender } = await withNotice();
            await rerender({ selectedVerses: [1, 2, 3] });
            await settle();
            expect(noticeText(container)).toBeNull();
            expect(refs(container)).toEqual(['catena-john-1-1']);
        });

        it('goes with Follow off and does not come back with Follow on', async () => {
            const { container } = await withNotice();
            await fireEvent.click(q(container, '.follow-toggle'));
            expect(noticeText(container)).toBeNull();
            await fireEvent.click(q(container, '.follow-toggle'));
            await settle();
            expect(noticeText(container)).toBeNull();
        });

        it('names another uncovered verse when one is added, and goes when the panel moves', async () => {
            const { container, rerender } = await withNotice();
            await rerender({ selectedVerses: [1, 3, 5] });
            await vi.waitFor(() => expect(noticeText(container)).toBe('Nothing in this commentary covers verse 5.'));
            await rerender({ selectedVerses: [1, 3, 4, 5] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            expect(noticeText(container)).toBeNull();
        });

        it('goes when a double-click puts the selection back', async () => {
            const { container, rerender } = await withNotice();
            await rerender({ selectedVerses: [1], selectionReverts: 1 });
            await settle();
            expect(noticeText(container)).toBeNull();
            expect(refs(container)).toEqual(['catena-john-1-1']);
        });
    });

    it('with Follow off stays put, names the selected passage, and goes there on request or when Follow is turned on', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        const follow = q(container, '.follow-toggle');
        expect([follow.textContent, follow.getAttribute('aria-label'), follow.querySelector('svg')]).toEqual(['Follow', "Follow the reader's selection", null]);
        await fireEvent.click(follow);
        expect(follow.getAttribute('aria-pressed')).toBe('false');
        expect(follow.textContent).toBe('Follow');
        await rerender({ selectedVerses: [4] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent!.replace(/\s+/g, ' ').trim()).toBe('Selected: John 1:4. Go there'));
        expect(refs(container)).toEqual(['catena-john-1-1']);
        q(container, '.go-there').focus();
        await fireEvent.click(q(container, '.go-there'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('false');
        expect(container.querySelector('.reader-line')).toBeNull();
        // The button went with its line; focus is on the reference, not lost to the page
        await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
        // Another chapter: the panel stays and says where the reader is
        await rerender({ selectedVerses: [], chapter: 2 });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent!.replace(/\s+/g, ' ').trim()).toBe('Reader is at John 2. Go there'));
        expect(refs(container)).toEqual(['catena-john-1-4']);
        await rerender({ selectedVerses: [2], chapter: 1 });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent).toContain('Selected: John 1:1-2.'));
        await fireEvent.click(q(container, '.follow-toggle'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('true');
    });

    it('with a selection whose lowest verse nothing covers, goes where the line says, and follows the covered verse', async () => {
        // John 1 here has 1:1-2 and 1:4, so verse 3 is covered by nothing
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await fireEvent.click(q(container, '.follow-toggle'));
        await rerender({ selectedVerses: [3, 4] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent!.replace(/\s+/g, ' ').trim()).toBe('Selected: John 1:4. Go there'));
        await fireEvent.click(q(container, '.go-there'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(container.querySelector('.reader-line')).toBeNull();
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('false');
        // Following: verses 3 and 4 added at once go to 1:4, with no notice about verse 3
        await rerender({ selectedVerses: [1] });
        await fireEvent.click(q(container, '.passage-prev'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await fireEvent.click(q(container, '.follow-toggle'));
        await rerender({ selectedVerses: [1, 3, 4] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(container.querySelector('.reader-line')).toBeNull();
    });

    it('drives a passage over a chapter end the same from both chapters (the shape #541 proposes)', async () => {
        await db.commentaryEntries.clear();
        await addEntry('fx-matt-15-32-38', 'Matt.15.32', 'Matt.15.38', '> I have compassion on the multitude.\n\n**Fixture Father.** On the loaves.');
        await addEntry('fx-matt-15-39-16-4', 'Matt.15.39', 'Matt.16.4', '> And he sent away the multitude.\n\n**Fixture Father.** On Magdala.\n\n**Second Father.** On the sign.');
        await addEntry('fx-matt-16-5-12', 'Matt.16.5', 'Matt.16.12', '> Beware of the leaven.\n\n**Fixture Father.** On the leaven.');
        await receipt(DATASET);
        const OVER = 'fx-matt-15-39-16-4';
        const { container, rerender } = mount({ bookId: 'Matt', chapter: 15 });
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-matt-15-32-38']));
        await fireEvent.click(q(container, '.passage-next'));
        await vi.waitFor(() => expect(refs(container)).toEqual([OVER]));
        expect(barText(container)).toBe('Matthew 15:39-16:4 2/2, passage 2 of 2');
        expect(q(container, '.passage-next').getAttribute('aria-disabled')).toBe('true');
        await openOutline(container);
        expect(rows(container)).toEqual(['fx-matt-15-32-38', OVER]);
        await fireEvent.click(q(container, '.outline-row[data-entry="fx-matt-15-32-38"]'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-matt-15-32-38']));
        // Following: verse 39 goes to it; then the reader's next chapter starts on it, once
        await rerender({ selectedVerses: [39] });
        await vi.waitFor(() => expect(refs(container)).toEqual([OVER]));
        await rerender({ chapter: 16, selectedVerses: [] });
        await vi.waitFor(() => expect(barText(container)).toBe('Matthew 15:39-16:4 1/2, passage 1 of 2'));
        expect(container.querySelectorAll('.entry .commentary > p')).toHaveLength(2);
        await rerender({ selectedVerses: [2] });
        await new Promise((r) => setTimeout(r, 20));
        expect(refs(container)).toEqual([OVER]);
        await openOutline(container);
        expect(rows(container)).toEqual([OVER, 'fx-matt-16-5-12']);
        expect(container.querySelector(`.outline-row[data-entry="${OVER}"] .row-mark`)).not.toBeNull();
        await fireEvent.click(q(container, '.passage-ref'));
        await rerender({ selectedVerses: [2, 6] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-matt-16-5-12']));
        await fireEvent.click(q(container, '.passage-prev'));
        await vi.waitFor(() => expect(refs(container)).toEqual([OVER]));
        // Not following: from chapter 16, a reader back in 15 at verse 39 is gone to and lands on the same entry
        await fireEvent.click(q(container, '.follow-toggle'));
        await rerender({ chapter: 15, selectedVerses: [33, 39] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent!.replace(/\s+/g, ' ').trim()).toBe('Reader is at Matthew 15. Go there'));
        await fireEvent.click(q(container, '.go-there'));
        // It covers verse 39, so it stays, though verse 33 is in the passage before it
        await vi.waitFor(() => expect(barText(container)).toBe('Matthew 15:39-16:4 2/2, passage 2 of 2'));
        await rerender({ selectedVerses: [33] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent).toContain('Selected: Matthew 15:32-38.'));
        await fireEvent.click(q(container, '.go-there'));
        await vi.waitFor(() => expect(barText(container)).toBe('Matthew 15:32-38 1/2, passage 1 of 2'));
        await rerender({ selectedVerses: [39] });
        await vi.waitFor(() => expect(q(container, '.reader-line').textContent!.replace(/\s+/g, ' ').trim()).toBe('Selected: Matthew 15:39-16:4. Go there'));
        await fireEvent.click(q(container, '.go-there'));
        await vi.waitFor(() => expect(refs(container)).toEqual([OVER]));
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('false');
    });

    describe('a passage over a chapter end, several paragraphs down, when the reader changes chapter', () => {
        const OVER = 'fx-matt-15-39-16-4', BEFORE = 'fx-matt-15-32-38', AFTER = 'fx-matt-16-5-12';
        const top = { block: 8, offset: 20 };
        const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `**Fixture Father.** Paragraph ${i}.`).join('\n\n');
        // jsdom lays nothing out: every paragraph is 100px tall, under a lemma of 100px, in a view that starts at 0
        const DOWN = 100 + top.block * 100 + top.offset;
        beforeEach(async () => {
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const view = this.closest('.passage-scroll');
                const i = view ? [...view.querySelectorAll('.entry .commentary > p')].indexOf(this) : -1;
                const at = i < 0 ? 0 : 100 + i * 100 - view!.scrollTop;
                return { top: at, bottom: at + 100 } as DOMRect;
            });
            await db.commentaryEntries.clear();
            await addEntry(BEFORE, 'Matt.15.32', 'Matt.15.38', `> I have compassion on the multitude.\n\n${paragraphs(12)}`);
            await addEntry(OVER, 'Matt.15.39', 'Matt.16.4', `> And he sent away the multitude.\n\n${paragraphs(12)}`);
            await addEntry(AFTER, 'Matt.16.5', 'Matt.16.12', `> Beware of the leaven.\n\n${paragraphs(12)}`);
            await receipt(DATASET);
        });
        afterEach(() => vi.restoreAllMocks());

        const scrollTo = async (c: HTMLElement, y: number) => { q(c, '.passage-scroll').scrollTop = y; await fireEvent.scroll(q(c, '.passage-scroll')); };
        const savedPlace = (chapter: number, verses: number[], more: Partial<CommentaryPlace> = {}): CommentaryPlace =>
            ({ resourceId: null, following: true, book: 'Matt', chapter, passageId: OVER, answered: { book: 'Matt', chapter, verses }, outline: false, top, ...more });
        /** The panel back on the passage at its scroll place, in the reader's chapter. */
        async function open(chapter: number, verses: number[], more: Partial<CommentaryPlace> = {}) {
            const onSave = vi.fn<(p: CommentaryPlace) => void>();
            const view = mount({ bookId: 'Matt', chapter, selectedVerses: verses, saved: savedPlace(chapter, verses, more), onSave });
            await vi.waitFor(() => expect(q(view.container, '.passage-scroll')?.scrollTop).toBe(DOWN));
            return { ...view, onSave };
        }
        const settled = (c: HTMLElement, chapter: number, id: string, y: number) => vi.waitFor(() => {
            expect(q(c, '.passage-ref').title).toBe(`Passages in Matthew ${chapter}`);
            expect(refs(c)).toEqual([id]);
            expect(q(c, '.passage-scroll').scrollTop).toBe(y);
        });

        it('following, it stays with its paragraph at the top, the last scroll included, and the saved place says so', async () => {
            const { container, rerender, onSave } = await open(15, [39]);
            // Not rested yet: the chapter changes within the 150ms the panel waits to keep a scroll
            await scrollTo(container, DOWN + 130);
            await rerender({ chapter: 16, selectedVerses: [] });
            await settled(container, 16, OVER, DOWN + 130);
            await vi.waitFor(() => expect(onSave.mock.lastCall?.[0]).toMatchObject({ chapter: 16, passageId: OVER, arriving: false, top: { block: 9, offset: 50 } }));
        });

        it('another chapter and back comes back to the passage and its paragraph, also when the panel was away in between (issue #635)', async () => {
            const { container, rerender, onSave, unmount } = await open(15, []);
            await scrollTo(container, DOWN + 130);
            await rerender({ chapter: 20 });
            await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on Matthew 20.'));
            await rerender({ chapter: 15 });
            await settled(container, 15, OVER, DOWN + 130);
            await rerender({ chapter: 20 });
            await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on Matthew 20.'));
            unmount();
            const again = mount({ bookId: 'Matt', chapter: 15, saved: onSave.mock.lastCall![0] });
            await settled(again.container, 15, OVER, DOWN + 130);
        });

        it('turning Follow on and Go there keep it too, from either chapter, a scroll made just before included', async () => {
            for (const control of ['.follow-toggle', '.go-there']) {
                for (const [from, to, verse] of [[15, 16, 1], [16, 15, 39]]) {
                    const { container, rerender, unmount } = await open(from, [], { following: false });
                    await rerender({ chapter: to, selectedVerses: [verse] });
                    await vi.waitFor(() => expect(q(container, '.reader-line').textContent).toContain(`Reader is at Matthew ${to}.`));
                    await scrollTo(container, DOWN + 130);
                    await fireEvent.click(q(container, control));
                    await settled(container, to, OVER, DOWN + 130);
                    expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe(String(control === '.follow-toggle'));
                    unmount();
                }
            }
        });

        it('it stays when the chapter changed while the panel was not mounted, or went away before the entries came', async () => {
            for (const [from, to, verse] of [[15, 16, 1], [16, 15, 39]]) {
                const first = await open(from, []);
                first.unmount();
                // Mounted again in the new chapter, and away once more before its entries are in
                chapterQuery = () => new Promise(() => {});
                const onSave = vi.fn<(p: CommentaryPlace) => void>();
                const second = mount({ bookId: 'Matt', chapter: to, selectedVerses: [verse], saved: savedPlace(from, []), onSave });
                await vi.waitFor(() => expect(barText(second.container)).toBe(`Matthew ${to}`));
                second.unmount();
                chapterQuery = null;
                const { container, unmount } = mount({ bookId: 'Matt', chapter: to, selectedVerses: [verse], saved: onSave.mock.lastCall![0], onSave });
                await settled(container, to, OVER, DOWN);
                unmount();
            }
        });

        it('a selection it does not cover goes to the passage that does, from its start, and nothing of it is shown or announced under the new chapter', async () => {
            const { container, rerender } = await open(15, [39]);
            const release: (() => void)[] = [];
            const rows16 = await db.commentaryEntries.where('chapters').equals('Matt.16').toArray();
            chapterQuery = () => new Promise((resolve) => { release.push(() => resolve(rows16)); });
            await rerender({ chapter: 16, selectedVerses: [5] });
            await vi.waitFor(() => expect(release).toHaveLength(1));
            expect(refs(container)).toEqual([]);
            expect(barText(container)).toBe('Matthew 16');
            expect(q(container, '[aria-live="polite"]').textContent).toBe('');
            expect(container.querySelector('.passage-foot')).toBeNull();
            const seen: string[] = [];
            const watch = new MutationObserver((changes) => {
                for (const m of changes) {
                    for (const n of m.addedNodes) seen.push(n instanceof Element ? n.outerHTML : n.textContent ?? '');
                    if (m.type === 'characterData') seen.push(m.oldValue ?? '');
                }
            });
            watch.observe(container, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
            release[0]();
            await settled(container, 16, AFTER, 0);
            watch.disconnect();
            expect(seen.some((t) => t.includes(AFTER))).toBe(true);
            expect(seen.filter((t) => t.includes(OVER) || t.includes('15:39'))).toEqual([]);
        });

        it('the chapter before arrives at its first passage, from its start, as it does with nothing selected', async () => {
            const { container, rerender } = await open(16, [2]);
            await rerender({ chapter: 15, selectedVerses: [] });
            await settled(container, 15, BEFORE, 0);
        });
    });

    describe('the same line when the paragraphs have another height on the return (issue #635)', () => {
        // jsdom lays nothing out: paragraphs as tall as the test says, under a lemma of 100px, in a view that starts at 0
        let tall = 100;
        beforeEach(async () => {
            tall = 100;
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const view = this.closest('.passage-scroll');
                const i = view ? [...view.querySelectorAll('.entry .commentary > p')].indexOf(this) : -1;
                const top = i < 0 ? 0 : 100 + i * tall - view!.scrollTop;
                return { top, bottom: top + tall, height: tall } as DOMRect;
            });
            await addEntry('catena-john-1-1', 'John.1.1', 'John.1.2', `> In the beginning.\n\n${Array.from({ length: 12 }, (_, i) => `**Fixture Father.** Paragraph ${i}.`).join('\n\n')}`);
            await receipt(DATASET);
        });
        afterEach(() => vi.restoreAllMocks());

        /** Scroll to `y`, go to another chapter, have every paragraph two and a half times as tall, and come back. */
        async function overAndBack(y: number) {
            const { container, rerender } = mount();
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            q(container, '.passage-scroll').scrollTop = y;
            await fireEvent.scroll(q(container, '.passage-scroll'));
            await rerender({ chapter: 2 });
            await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on John 2.'));
            tall = 250;
            await rerender({ chapter: 1 });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await new Promise((r) => setTimeout(r, 20));
            return q(container, '.passage-scroll').scrollTop;
        }

        it('another chapter and back: as far into the paragraph, not as many pixels', async () => {
            expect(await overAndBack(100 + 8 * 100 + 60)).toBe(100 + 8 * 250 + 150);
        });

        it('the gap above a paragraph is no part of it and stays what it was', async () => {
            expect(await overAndBack(60)).toBe(60);
        });

        it('hidden and shown: the same', async () => {
            const onSave = vi.fn<(p: CommentaryPlace) => void>();
            const first = mount({ onSave });
            await vi.waitFor(() => expect(refs(first.container)).toEqual(['catena-john-1-1']));
            q(first.container, '.passage-scroll').scrollTop = 960;
            await fireEvent.scroll(q(first.container, '.passage-scroll'));
            first.unmount();
            tall = 250;
            const { container } = mount({ saved: onSave.mock.lastCall![0] });
            await vi.waitFor(() => expect(q(container, '.passage-scroll')?.scrollTop).toBe(100 + 8 * 250 + 150));
        });
    });

    it('keeps its place in what it saves, and comes back to it from there', async () => {
        await receipt(DATASET);
        const onSave = vi.fn<(p: CommentaryPlace) => void>();
        const first = mount({ onSave });
        await vi.waitFor(() => expect(refs(first.container)).toEqual(['catena-john-1-1']));
        await fireEvent.click(q(first.container, '.passage-next'));
        await fireEvent.click(q(first.container, '.follow-toggle'));
        await vi.waitFor(() => expect(onSave.mock.lastCall?.[0]).toMatchObject({ passageId: 'catena-john-1-4', following: false, book: 'John', chapter: 1 }));
        // Saved only when something changed
        const calls = onSave.mock.calls.length;
        await first.rerender({ selectedVerses: [] });
        expect(onSave.mock.calls.length).toBe(calls);
        first.unmount();
        const saved = onSave.mock.lastCall![0];
        onSave.mockClear();
        // Meanwhile the reader moved on: not following, so the panel is where it was
        const { container } = mount({ saved, onSave, selectedVerses: [2] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(q(container, '.follow-toggle').getAttribute('aria-pressed')).toBe('false');
        await new Promise((r) => setTimeout(r, 20));
        expect(onSave).not.toHaveBeenCalled();
    });

    it('answers once, on its return, a selection made while it was not mounted', async () => {
        await receipt(DATASET);
        const onSave = vi.fn<(p: CommentaryPlace) => void>();
        const first = mount({ onSave, selectedVerses: [2] });
        await vi.waitFor(() => expect(onSave.mock.lastCall?.[0]).toMatchObject({ passageId: 'catena-john-1-1', answered: { verses: [2] } }));
        first.unmount();
        const { container } = mount({ saved: onSave.mock.lastCall![0], onSave, selectedVerses: [2, 4] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
    });

    it('ignores the reader while its move is in flight', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await rerender({ readerSettled: false, chapter: 2, selectedVerses: [] });
        await new Promise((r) => setTimeout(r, 30));
        expect(refs(container)).toEqual(['catena-john-1-1']);
        expect(barText(container)).toBe('John 1:1-2 1/2, passage 1 of 2');
        // The move failed and rolled back: the panel never left
        await rerender({ readerSettled: true, chapter: 1 });
        await new Promise((r) => setTimeout(r, 30));
        expect(refs(container)).toEqual(['catena-john-1-1']);
        await rerender({ readerSettled: false, selectedVerses: [4] });
        await new Promise((r) => setTimeout(r, 30));
        expect(refs(container)).toEqual(['catena-john-1-1']);
        await rerender({ readerSettled: true });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
    });

    it('says when a passage has no commentary under it, after its lemma', async () => {
        await addEntry('catena-john-1-5', 'John.1.5', 'John.1.5', '> And the light shineth in darkness.');
        await receipt(DATASET);
        const { container } = mount({ selectedVerses: [5] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-5']));
        expect(q(container, '.lemma-text').textContent).toBe('And the light shineth in darkness.');
        expect(q(container, '.no-excerpts').textContent).toBe('No commentary is recorded under this passage.');
        expect(container.querySelector('.entry .commentary')).toBeNull();
    });

    it('shows an entry with no lemma from its first block', async () => {
        await addEntry('fx-john-1-6', 'John.1.6', 'John.1.6', '**Fixture Father.** On the witness.');
        await receipt(DATASET);
        const { container } = mount({ selectedVerses: [6] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-john-1-6']));
        expect(container.querySelector('.lemma')).toBeNull();
        expect(q(container, '.entry .commentary > p').textContent).toBe('Fixture Father. On the witness.');
    });

    describe('About this text names the volume the passage being read came from', () => {
        const vol = (sourceId: string, name: string, item: string) => ({ sourceId, name, url: `https://archive.org/details/${item}`, license: 'public-domain' });
        const volumes = [
            // A url that is a prefix of another item's name must not match it
            vol('decoy', 'Decoy volume', 'catenaaureacomme0'),
            vol('matt', 'Volume on St. Matthew', 'catenaaureacomme00thomuoft'),
            vol('john', 'Volume on St. John', 'catenaaureacomme04thomuoft'),
        ];
        const sourceLine = (c: HTMLElement) => [...c.querySelectorAll('.resource .byline')][1].textContent!.replace(/\s+/g, ' ').trim();
        const links = (c: HTMLElement) => [...c.querySelectorAll('.resource .byline a')].map((a) => a.getAttribute('href'));
        beforeEach(() => {
            manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea']]);
            (manifest.resources[0] as { provenance: unknown }).provenance = volumes;
        });

        it('shows the one volume whose page the passage links to', async () => {
            await receipt(DATASET);
            const { container } = mount();
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await openOutline(container);
            expect(sourceLine(container)).toBe('Public domain · source: Volume on St. John');
            expect(links(container)).toEqual(['https://archive.org/details/catenaaureacomme04thomuoft']);
        });

        it('lists every volume when the chapter has no passage, or the passage has no source', async () => {
            await receipt(DATASET);
            const { container, rerender } = mount({ chapter: 2 });
            await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on John 2.'));
            expect(sourceLine(container)).toBe('Public domain · sources: Decoy volume, Volume on St. Matthew, Volume on St. John');
            expect(links(container)).toHaveLength(3);
            await addEntry('fx-john-3-1', 'John.3.1', 'John.3.1', '> There was a man.\n\n**Fixture Father.** No source here.');
            await rerender({ chapter: 3 });
            await vi.waitFor(() => expect(refs(container)).toEqual(['fx-john-3-1']));
            await openOutline(container);
            expect(sourceLine(container)).toBe('Public domain · sources: Decoy volume, Volume on St. Matthew, Volume on St. John');
        });
    });

    it('tells apart two passages that hold the same range, on the bar, in the outline and at the foot', async () => {
        await addEntry('catena-john-1-4_2', 'John.1.4', 'John.1.4', '> In him was life.\n\n**Fixture Father.** The second block on this verse.');
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        expect(container.querySelector('.passage-foot')!.textContent).toContain('Next: John 1:4 (1 of 2)');
        await fireEvent.click(q(container, '.passage-next'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(barText(container)).toBe('John 1:4 (1 of 2) 2/3, passage 2 of 3');
        expect(q(container, '.entry').getAttribute('aria-label')).toBe('John 1:4 (1 of 2)');
        expect(container.querySelector('.passage-foot')!.textContent).toContain('Next: John 1:4 (2 of 2)');
        await rerender({ selectedVerses: [4] });
        await new Promise((r) => setTimeout(r, 20));
        expect(container.querySelector('.passage-foot')!.textContent).toContain('Also selected: John 1:4 (2 of 2)');
        await openOutline(container);
        expect([...container.querySelectorAll('.row-ref')].map((s) => s.textContent)).toEqual(['John 1:1-2', 'John 1:4 (1 of 2)', 'John 1:4 (2 of 2)']);
        await fireEvent.click(q(container, '.outline-row[data-entry="catena-john-1-4_2"]'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4_2']));
        expect(barText(container)).toBe('John 1:4 (2 of 2) 3/3, passage 3 of 3');
        expect(q(container, '.passage-scroll').parentElement!.querySelector('[aria-live]')!.textContent).toBe('John 1:4 (2 of 2), passage 3 of 3');
    });

    it('lists a passage over a chapter end under both chapters', async () => {
        await addEntry('fx-john-1-51-2-2', 'John.1.51', 'John.2.2', '> Hereafter ye shall see heaven open.\n\n**Fixture Father.** Over the end of the chapter.');
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
        await openOutline(container);
        expect(rows(container)).toEqual(['catena-john-1-1', 'catena-john-1-4', 'fx-john-1-51-2-2']);
        expect(container.querySelector('.outline-row[data-entry="fx-john-1-51-2-2"] .row-ref')?.textContent).toBe('John 1:51-2:2');
        await rerender({ chapter: 2, selectedVerses: [1] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-john-1-51-2-2']));
        expect(barText(container)).toBe('John 1:51-2:2 1/1, passage 1 of 1');
    });

    it('counts only paragraphs as excerpts, not a heading or a second quote', async () => {
        await addEntry('fx-john-1-7', 'John.1.7', 'John.1.7', '> The same came for a witness.\n\n## Verse 7\n\n**Gloss.** One.\n\n> A second quote.\n\n**Bede.** Two.');
        await addEntry('fx-john-1-8', 'John.1.8', 'John.1.8', '> He was not that Light.\n\n## Verse 8\n\n> Only quoted.');
        await receipt(DATASET);
        const { container } = mount({ selectedVerses: [8] });
        await vi.waitFor(() => expect(refs(container)).toEqual(['fx-john-1-8']));
        // A heading and a quote with no paragraph is no commentary
        expect(q(container, '.no-excerpts').textContent).toBe('No commentary is recorded under this passage.');
        await openOutline(container);
        const count = (id: string) => q(container, `.outline-row[data-entry="${id}"] .row-count`).textContent;
        expect(count('fx-john-1-7')).toBe('2 excerpts');
        expect(count('fx-john-1-8')).toBe('0 excerpts');
    });

    it('cuts the lemma in an outline row on a word, so a row never carries a whole long lemma', async () => {
        const long = `${'And he went into all the country about Jordan, preaching the baptism of repentance '.repeat(6)}for the remission of sins.`;
        await addEntry('fx-john-1-9', 'John.1.9', 'John.1.9', `> ${long}\n\n**Gloss.** One.`);
        await receipt(DATASET);
        const { container } = mount();
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
        await openOutline(container);
        const row = q(container, '.outline-row[data-entry="fx-john-1-9"] .row-lemma').textContent!;
        expect(row.endsWith('…')).toBe(true);
        expect(row.length).toBeLessThanOrEqual(111);
        expect(long.startsWith(row.slice(0, -1))).toBe(true);
        expect(q(container, '.outline-row[data-entry="catena-john-1-1"] .row-lemma').textContent).toBe('In the beginning was the Word.');
    });

    describe('a lemma longer than two lines', () => {
        // jsdom lays nothing out: a lemma of more than 40 characters stands in for one that overflows two lines
        const full = (el: HTMLElement) => (el.classList.contains('lemma-text') ? ((el.textContent ?? '').length > 40 ? 120 : 40) : 0);
        beforeEach(() => {
            vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return full(this); });
            vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.closest('.lemma.open') ? full(this) : Math.min(full(this), 40); });
        });
        afterEach(() => vi.restoreAllMocks());

        it('has a toggle with a short name, laid over the text, and "Show less" when open; a short one has none', async () => {
            await addEntry('fx-john-1-10', 'John.1.10', 'John.1.10', '> He was in the world, and the world was made by him, and the world knew him not.\n\n**Gloss.** One.');
            await receipt(DATASET);
            const { container } = mount();
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            expect(container.querySelector('.lemma button')).toBeNull();
            await openOutline(container);
            await fireEvent.click(q(container, '.outline-row[data-entry="fx-john-1-10"]'));
            await vi.waitFor(() => expect(container.querySelector('.lemma-more')).not.toBeNull());
            const more = q(container, '.lemma-more');
            expect(more.getAttribute('aria-label')).toBe('Show all of the passage text');
            expect(more.textContent).toBe('');
            expect(more.getAttribute('aria-expanded')).toBe('false');
            expect(more.getAttribute('aria-controls')).toBe(q(container, '.lemma-text').id);
            more.focus();
            await fireEvent.click(more);
            await vi.waitFor(() => expect(container.querySelector('.lemma-less')).not.toBeNull());
            expect(container.querySelector('.lemma-more')).toBeNull();
            await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.lemma-less')));
            expect(q(container, '.lemma-less').getAttribute('aria-expanded')).toBe('true');
            expect(q(container, '.lemma').classList.contains('open')).toBe(true);
            await fireEvent.click(q(container, '.lemma-less'));
            await vi.waitFor(() => expect(container.querySelector('.lemma-more')).not.toBeNull());
            expect(q(container, '.lemma').classList.contains('open')).toBe(false);
            await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.lemma-more')));
        });
    });

    describe('the second click of a double-click puts the selection back, and the panel with it', () => {
        const top = { block: 2, offset: 15 };
        const savedAt = (passageId: string, verses: number[]): CommentaryPlace => ({ resourceId: null, following: true, book: 'John', chapter: 1, passageId, answered: { book: 'John', chapter: 1, verses }, outline: false, top });

        it('undoes a followed move, top included', async () => {
            await receipt(DATASET);
            const onSave = vi.fn<(p: CommentaryPlace) => void>();
            const { container, rerender } = mount({ saved: savedAt('catena-john-1-4', []), onSave });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            await rerender({ selectedVerses: [1] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await rerender({ selectedVerses: [], selectionReverts: 1 });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            await vi.waitFor(() => expect(onSave.mock.lastCall?.[0]).toMatchObject({ passageId: 'catena-john-1-4', top, answered: { verses: [] } }));
        });

        it('undoes a change that did not move the panel, so the verse selected again does not move it', async () => {
            await receipt(DATASET);
            const { container, rerender } = mount({ saved: savedAt('catena-john-1-1', [4]), selectedVerses: [4] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await rerender({ selectedVerses: [] });
            await new Promise((r) => setTimeout(r, 20));
            expect(refs(container)).toEqual(['catena-john-1-1']);
            await rerender({ selectedVerses: [4], selectionReverts: 1 });
            await new Promise((r) => setTimeout(r, 30));
            expect(refs(container)).toEqual(['catena-john-1-1']);
        });

        it('takes nothing back without a new count: Clear straight after a move keeps the passage, and a verse selected again is followed', async () => {
            await receipt(DATASET);
            const { container, rerender } = mount({ saved: savedAt('catena-john-1-4', []), selectionReverts: 3 });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            await rerender({ selectedVerses: [1] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await rerender({ selectedVerses: [] });
            await new Promise((r) => setTimeout(r, 30));
            expect(refs(container)).toEqual(['catena-john-1-1']);
            await rerender({ selectedVerses: [4] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        });

        it('answers as usual when the count comes with other verses, or something else came between', async () => {
            await receipt(DATASET);
            const { container, rerender } = mount({ saved: savedAt('catena-john-1-4', []) });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            await rerender({ selectedVerses: [1] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            // Two clicks in two verses are no revert
            await rerender({ selectedVerses: [1, 4], selectionReverts: 1 });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            await rerender({ selectedVerses: [] });
            await rerender({ selectedVerses: [1] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await fireEvent.click(q(container, '.passage-next'));
            await fireEvent.click(q(container, '.passage-prev'));
            await rerender({ selectedVerses: [], selectionReverts: 2 });
            await new Promise((r) => setTimeout(r, 30));
            expect(refs(container)).toEqual(['catena-john-1-1']);
        });
    });

    it('reads nothing until the dataset receipt is present, even with rows in the table', async () => {
        const { container } = mount();
        await vi.waitFor(() => expect(container.querySelector('.passage-bar')).not.toBeNull());
        await new Promise((r) => setTimeout(r, 30));
        expect(refs(container)).toEqual([]);
        expect(container.querySelector('.passage-outline')).toBeNull();
        await receipt(DATASET);
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
    });

    it('offers a choice when more than one commentary is in the catalogue, and keeps their entries apart', async () => {
        manifest = asManifest([[DATASET, RESOURCE, 'Catena Aurea'], ['commentary:haydock', 'haydock', 'Haydock']]);
        await db.commentaryEntries.put(toCommentaryEntry({ id: 'haydock-john-1-1', startRef: 'John.1.1', endRef: 'John.1.1', content: 'Ver. 1. In the beginning.' }, 'haydock'));
        await receipt(DATASET);
        await receipt('commentary:haydock');
        const onResource = vi.fn<(title: string | null) => void>();
        const { container } = mount({ selectedVerses: [4], onResource });
        await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
        expect(onResource.mock.calls).toEqual([['Catena Aurea']]);
        await openOutline(container);
        const select = container.querySelector('select')!;
        expect(container.querySelector('label.resource-pick')).not.toBeNull();
        expect([...select.options].map((o) => o.textContent)).toEqual(['Catena Aurea', 'Haydock']);
        select.focus();
        select.value = 'haydock';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        // The outline stays, with the same selector still focused, and lists the other commentary's passages
        await vi.waitFor(() => expect(rows(container)).toEqual(['haydock-john-1-1']));
        expect(container.querySelector('select')).toBe(select);
        expect(document.activeElement).toBe(select);
        expect(select.value).toBe('haydock');
        expect(q(container, '.resource h3').textContent).toBe('Haydock');
        expect(onResource.mock.calls).toEqual([['Catena Aurea'], ['Haydock']]);
        expect(container.querySelector('.provenance-note')).toBeNull();
        // It has nothing on verse 4, so it opens on its first passage
        await fireEvent.click(q(container, '.passage-ref'));
        await vi.waitFor(() => expect(refs(container)).toEqual(['haydock-john-1-1']));
        expect(container.textContent).not.toContain('Chrysostom');
    });

    it('says so plainly when the build carries no commentary, and tells the host there is none', async () => {
        manifest = asManifest([]);
        const onResource = vi.fn<(title: string | null) => void>();
        const { container } = mount({ onResource });
        await vi.waitFor(() => expect(container.textContent).toContain('This build carries no commentary yet.'));
        expect(onResource.mock.calls).toEqual([[null]]);
    });

    it('never shows one chapter\'s entries under another while the next chapter is still being read', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
        let release!: () => void;
        chapterQuery = () => new Promise((resolve) => { release = () => resolve([]); });
        await rerender({ chapter: 2 });
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        expect(refs(container)).toEqual([]);
        expect(container.querySelector('.passage-outline')).toBeNull();
        expect(container.textContent).not.toContain('This commentary has nothing on');
        release();
        await vi.waitFor(() => expect(container.textContent).toContain('This commentary has nothing on John 2.'));
    });

    it('says plainly when the chapter cannot be read, and shows nothing of the chapter before', async () => {
        await receipt(DATASET);
        const { container, rerender } = mount();
        await vi.waitFor(() => expect(refs(container)).toHaveLength(1));
        chapterQuery = () => Promise.reject(new Error('IndexedDB is closed'));
        await rerender({ chapter: 2 });
        await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('The commentary on John 2 could not be read.'));
        expect(refs(container)).toEqual([]);
    });

    describe('when an update replaces it under the reader', () => {
        const copy = (version: string) => db.datasets.put({ id: DATASET, version, contentHash: 'a'.repeat(64), installedAt: 1, recordCount: 2, resourceId: RESOURCE });
        const rowsOf = (words: string) => raw.map((e) => toCommentaryEntry({ ...e, content: `${e.content} ${words}`, excerpts: undefined }, RESOURCE));

        it.each<[string, (read: { finds: (rows: ReturnType<typeof rowsOf>) => void; fails: (why: Error) => void }) => void]>([
            ['finds the old copy', (read) => read.finds(rowsOf('As it was.'))],
            ['fails', (read) => read.fails(new Error('The connection was closed'))],
        ])('a read begun before it, that ends after the one for the new copy and %s, changes nothing', async (_what, end) => {
            const reads: { finds: (rows: ReturnType<typeof rowsOf>) => void; fails: (why: Error) => void }[] = [];
            chapterQuery = () => new Promise((finds, fails) => { reads.push({ finds, fails }); });
            await copy('v1');
            const { container } = mount();
            await vi.waitFor(() => expect(reads).toHaveLength(1));
            await copy('v2');
            await vi.waitFor(() => expect(reads).toHaveLength(2));
            reads[1].finds(rowsOf('As corrected.'));
            await vi.waitFor(() => expect(q(container, '.entry').textContent).toContain('As corrected.'));

            end(reads[0]);
            await new Promise((r) => setTimeout(r, 20));
            expect(container.querySelector('[role="alert"]')).toBeNull();
            expect(container.querySelector('.entry')?.textContent).toContain('As corrected.');
        });

        it('the passage, the scroll and the focus stay, and the text is the new one', async () => {
            await copy('v1');
            const { container } = mount({ selectedVerses: [1] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            await fireEvent.click(q(container, '.passage-next'));
            const [entry, scroller, link] = [q(container, '.entry'), q(container, '.passage-scroll'), q(container, '.passage-next')];
            scroller.scrollTop = 40;
            await fireEvent.scroll(scroller);
            link.focus();

            await db.commentaryEntries.bulkPut(rowsOf('As corrected.'));
            await copy('v2');
            await vi.waitFor(() => expect(q(container, '.entry').textContent).toContain('As corrected.'));
            expect(barText(container)).toBe('John 1:4 2/2, passage 2 of 2');
            expect(q(container, '.entry')).toBe(entry);
            expect(scroller.scrollTop).toBe(40);
            expect(document.activeElement).toBe(link);
        });
    });

    describe('the line being read stays where it is when an update', () => {
        const paragraphs = Array.from({ length: 12 }, (_, i) => `**Fixture Father.** Paragraph ${i}.`);
        const text = (list: string[]) => `> In him was life.\n\n${list.join('\n\n')}`;
        const LONG = '**Fixture Father.** Paragraph 2, now longer.', ADDED = '**Fixture Father.** An added one.';
        // jsdom lays nothing out: a paragraph is 100px tall, a long one 300px, under a lemma of 100px
        beforeEach(() => {
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
                const view = this.closest('.passage-scroll');
                const all = view ? [...view.querySelectorAll('.entry .commentary > p')] : [];
                const tall = (p: Element) => (p.textContent!.includes('longer') ? 300 : 100);
                const i = all.indexOf(this);
                const top = i < 0 ? 0 : 100 + all.slice(0, i).reduce((sum, p) => sum + tall(p), 0) - view!.scrollTop;
                const height = i < 0 ? 100 : tall(this);
                return { top, bottom: top + height, height } as DOMRect;
            });
        });
        afterEach(() => vi.restoreAllMocks());

        // Paragraph 7 is read, 20px of it scrolled past
        it.each<[string, string[], number]>([
            ['makes a paragraph above longer', paragraphs.with(2, LONG), 1020],
            ['adds a paragraph above', paragraphs.toSpliced(2, 0, ADDED), 920],
            ['takes a paragraph above away', paragraphs.toSpliced(2, 1), 720],
            ['corrects the paragraph itself', paragraphs.with(7, '**Fixture Father.** Paragraph 7, corrected.'), 820],
            ['adds to the paragraph itself', paragraphs.with(7, '**Fixture Father.** Paragraph 7, now longer.'), 820],
        ])('%s', async (_what, next, at) => {
            await addEntry('catena-john-1-4', 'John.1.4', 'John.1.4', text(paragraphs));
            await receipt(DATASET);
            const { container } = mount({ selectedVerses: [4] });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-4']));
            const scroller = q(container, '.passage-scroll');
            scroller.scrollTop = 820;
            await fireEvent.scroll(scroller);

            await addEntry('catena-john-1-4', 'John.1.4', 'John.1.4', text(next));
            await db.datasets.update(DATASET, { version: 'v2' });
            await vi.waitFor(() => expect([...container.querySelectorAll('.entry .commentary > p')].map((p) => p.textContent!.trim())).toEqual(next.map((p) => p.replaceAll('**', ''))));
            await vi.waitFor(() => expect(scroller.scrollTop).toBe(at));
        });
    });

    it('says plainly when the commentary list cannot be read, instead of loading for ever', async () => {
        manifest = null;
        const spy = vi.spyOn(db.resources, 'toArray').mockRejectedValueOnce(new Error('IndexedDB is closed'));
        const { container } = mount();
        await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain('The commentary list could not be read.'));
        expect(container.textContent).not.toContain('Loading the commentary list');
        spy.mockRestore();
    });

    // The host asks (issue #570); the panel answers when it knows whether there is a passage bar
    describe('asked for focus', () => {
        let list: { arrives: (m: DatasetManifest | null) => void; fails: (why: Error) => void };
        const hold = () => { manifest = new Promise((arrives, fails) => { list = { arrives, fails }; }); };
        const settle = () => new Promise((r) => setTimeout(r, 20));

        it('waits for the list, then gives it to the passage reference and says so once', async () => {
            await receipt(DATASET);
            hold();
            const onFocusSettled = vi.fn();
            const { container } = mount({ focusWanted: true, onFocusSettled });
            await settle();
            expect(container.textContent).toContain('Loading the commentary list');
            expect(onFocusSettled).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(document.body);
            list.arrives(asManifest([[DATASET, RESOURCE, 'Catena Aurea']]));
            await vi.waitFor(() => expect(document.activeElement).toBe(q(container, '.passage-ref')));
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            expect(onFocusSettled.mock.calls).toEqual([[true]]);
        });

        it('gives it at once when it is asked with the passage already on show', async () => {
            await receipt(DATASET);
            const onFocusSettled = vi.fn();
            const { container, rerender } = mount({ onFocusSettled });
            await vi.waitFor(() => expect(refs(container)).toEqual(['catena-john-1-1']));
            expect(document.activeElement).toBe(document.body);
            await rerender({ focusWanted: true });
            expect(document.activeElement).toBe(q(container, '.passage-ref'));
            expect(onFocusSettled.mock.calls).toEqual([[true]]);
        });

        it.each([
            ['could not be read', () => list.fails(new Error('IndexedDB is closed')), 'The commentary list could not be read.'],
            ['is empty', () => list.arrives(asManifest([])), 'This build carries no commentary yet.'],
        ])('says there is nothing to focus when the list %s', async (_, end, message) => {
            hold();
            const onFocusSettled = vi.fn();
            const { container } = mount({ focusWanted: true, onFocusSettled });
            await settle();
            expect(onFocusSettled).not.toHaveBeenCalled();
            end();
            await vi.waitFor(() => expect(container.textContent).toContain(message));
            await vi.waitFor(() => expect(onFocusSettled.mock.calls).toEqual([[false]]));
            expect(document.activeElement).toBe(document.body);
        });
    });
});
