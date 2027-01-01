import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation, ScratchPadState, Tag, UserPreferences } from '@codex-scriptura/core';
import { PrivateFiles } from '../../tests/stubs/private-files';
import { webLocks } from '../../tests/stubs/web-locks';

// The automatic copy of the reader's own data (issue #633), against the real
// database module. A page is its own copy of every module, over one database
// and one private file system; a lost database is one that is deleted.

const AT = Date.UTC(2026, 11, 31, 21, 3);
const SECRET = 'What I would tell nobody';
let disk: PrivateFiles;
let printed: string;
let documentEvents: EventTarget & { visibilityState: string };

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'], now: AT });
    disk = new PrivateFiles();
    printed = '';
    documentEvents = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', documentEvents);
    vi.stubGlobal('navigator', { locks: globalThis.navigator?.locks ?? webLocks(), storage: { getDirectory: disk.getDirectory } });
    vi.stubGlobal('FileSystemFileHandle', class { createWritable() {} });
    for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => { printed += args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' ') + '\n'; });
});

const pages: { db: { close: () => void }; deaf: () => void }[] = [];
afterEach(async () => {
    for (const page of pages.splice(0)) {
        page.db.close();
        page.deaf();
    }
    await loseDatabase();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

async function openPage() {
    vi.resetModules();
    const [dbs, copy, backup, { toast }, { preferences }, { scratchPad, SCRATCH_PAD_KV_KEY }] = [await import('@codex-scriptura/db'), await import('./reader-copy'), await import('./utils/backup'), await import('./stores/toast.svelte'), await import('./stores/preferences.svelte'), await import('./stores/scratchPad.svelte')];
    const changes = Object.getPrototypeOf(dbs.CodexDB).on.storagemutated as { subscribers: unknown[]; unsubscribe: (listener: unknown) => void };
    const before = [...changes.subscribers];
    const page = {
        ...dbs, ...copy, ...backup, preferences, scratchPad, toast, PAD: SCRATCH_PAD_KV_KEY,
        /** Dexie is the same one for all pages here, and one that was closed would go on listening for the tests after it. */
        deaf: () => { for (const listener of changes.subscribers) if (!before.includes(listener)) changes.unsubscribe(listener); },
        said: () => toast.items.map((t) => t.message),
        notes: async () => (await dbs.db.annotations.toArray()).map((a) => a.data).sort(),
    };
    pages.push(page);
    return page;
}
type Page = Awaited<ReturnType<typeof openPage>>;

/** What the layout does, without the texts. */
async function start(): Promise<Page> {
    const page = await openPage();
    await running(page.restoreLostReader());
    await page.preferences.load();
    await running(page.keepReaderCopy());
    return page;
}

/** Let time pass until `work` has settled. */
async function running<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    void work.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) await vi.advanceTimersByTimeAsync(20);
    return work;
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Real turns of the event loop: the database does not run on the fake clock, and that stands still meanwhile. */
async function turns(n = 60) {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}
/** Every pending write of the copy. */
async function copied() {
    await pass(3_000);
    for (let i = 0; i < 40; i++) { await new Promise((r) => setImmediate(r)); await pass(1); }
}

async function loseDatabase() {
    await new Promise<void>((resolve, reject) => { const r = indexedDB.deleteDatabase('codex-scriptura'); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); });
}
/** Chrome stopped by force: the page is gone, and the database with it. */
async function stoppedAndLost(...open: Page[]) {
    for (const page of open) page.db.close();
    await loseDatabase();
}

const note = (id: string, data = id, more: Partial<Annotation> = {}): Annotation => ({ id, type: 'note', book: 'Gen', verseStart: 'Gen.1.1', verseEnd: 'Gen.1.1', data, tags: [], created: AT, modified: AT, synced: false, ...more });
const pad = (content: string): ScratchPadState => ({ content, droppedVerses: [], modified: Date.now() });
const copies = () => [...disk.files.keys()].filter((n) => /^[^.]+\.\d+\.json$/.test(n));
const onDisk = () => [...disk.files.values()].join('\n');
const newest = () => copies().map((n) => JSON.parse(disk.files.get(n)!)).sort((a, b) => b.exportedAt - a.exportedAt)[0];

async function writeEverything(page: Page) {
    await page.saveAnnotation(note('n1', SECRET, { tags: ['prayer'] }));
    await page.saveAnnotation(note('h1', 'yellow', { type: 'highlight' }));
    await page.saveAnnotation(note('t1', 'grace', { type: 'theme', tags: ['grace'] }));
    await page.saveTag({ id: 'tag1', name: 'prayer', color: '#3f3f46' });
    await page.saveSearch({ id: 's1', query: 'mercy', translationIds: ['KJV'], testamentFilter: 'all', created: AT });
    await page.setKv(page.PAD, pad('a thought'));
    await page.saveSettings({ ...(await page.getSettings()), theme: 'light', activeTranslation: 'WEB', lastBook: 'Ruth', lastChapter: 2 } as UserPreferences);
}
const everything = async (page: Page) => ({ annotations: await page.db.annotations.toArray(), tags: await page.db.tags.toArray(), searches: await page.db.savedSearches.toArray(), settings: await page.db.settings.toArray(), pad: await page.getKv(page.PAD) });

describe('a lost database', () => {
    it('gets back everything the reader made, before the settings are read, and the reader is told from when', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        const before = await everything(first);
        await stoppedAndLost(first);

        const page = await openPage();
        await running(page.restoreLostReader());
        await page.preferences.load();
        expect(page.preferences.value).toMatchObject({ theme: 'light', activeTranslation: 'WEB', lastBook: 'Ruth' });
        expect(await everything(page)).toEqual(before);
        await page.scratchPad.load();
        expect(page.scratchPad.content).toBe('a thought');
        expect(page.said()).toHaveLength(1);
        expect(page.said()[0]).toContain(`as of ${new Date(newest().exportedAt).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })} are back`);
        expect(page.said()[0]).toContain('The translation you read downloads again');
        // No time to go by: whoever looks away for a moment must not miss it
        expect(page.toast.items[0].lasts).toBeUndefined();
    });

    it('says nothing to a new reader, and nothing to one whose database is there', async () => {
        const first = await start();
        expect(first.said()).toEqual([]);
        await first.saveAnnotation(note('n1'));
        await copied();
        const second = await start();
        expect(second.said()).toEqual([]);
        expect(await second.notes()).toEqual(['n1']);
    });

    it('is put right at the next start when the browser is stopped before the copy is back', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);

        // The new database is there, and the page gets no further
        const cut = await openPage();
        await cut.db.open();
        await cut.setKv('whatsNewSeen', 'x');
        cut.db.close();

        const page = await start();
        expect(await page.notes()).toContain(SECRET);
    });

    it('keeps the old files until it has a copy of its own, so a second loss meanwhile costs nothing', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);

        const second = await openPage();
        await running(second.restoreLostReader());
        expect(await second.notes()).toContain(SECRET);
        await stoppedAndLost(second);

        const third = await start();
        expect(await third.notes()).toContain(SECRET);
        expect(copies()).toHaveLength(1);
    });

    it('is taken over once: what is deleted afterwards stays deleted, even while the old file cannot be removed', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);
        disk.fail = (op) => { if (op === 'remove') throw new DOMException('held', 'NoModificationAllowedError'); };

        const second = await start();
        await second.deleteAnnotation('n1');
        await copied();
        second.db.close();
        const third = await start();
        expect(copies().length).toBeGreaterThan(1);
        expect(await third.notes()).not.toContain(SECRET);
        expect(third.said()).toEqual([]);
    });

    it('brings back two lost databases, each with what only it had', async () => {
        const first = await start();
        await first.saveAnnotation(note('a', 'from the first'));
        await copied();
        await stoppedAndLost(first);
        disk.fail = (op) => { if (op === 'read') throw new DOMException('busy', 'NotReadableError'); };
        const second = await start();
        await second.saveAnnotation(note('b', 'from the second'));
        await copied();
        await stoppedAndLost(second);
        disk.fail = () => undefined;
        expect(await (await start()).notes()).toEqual(['from the first', 'from the second']);
    });

    it('takes the settings of the later of two, and says so when the other one is damaged', async () => {
        const themed = (id: string, theme: string, exportedAt: number, more = {}) => disk.files.set(`${id}.1.json`, JSON.stringify({ format: 'codex-scriptura-backup', version: 1, exportedAt, app: 'x', settings: { theme }, annotations: [], tags: [], savedSearches: [], ...more }));
        themed('b', 'light', AT - 1000);
        themed('a', 'system', AT - 2000);
        disk.files.set('c.1.json', '{"cut');
        const page = await start();
        expect((await page.getSettings()).theme).toBe('light');
        expect(page.said()).toEqual([expect.stringContaining('are back'), expect.stringMatching(/^Another automatic copy .* damaged/)]);
    });
});

describe('the scratch pad', () => {
    /** The pad as v0.4.3 stores it, without a time. */
    const oldPad = (content: string) => ({ content, droppedVerses: [] });
    async function rollback(lost: string, since: unknown) {
        const first = await start();
        await first.setKv(first.PAD, pad('first words'));
        await first.setKv(first.PAD, pad(lost));
        await copied();
        await stoppedAndLost(first);
        const old = await openPage();
        await pass(3_600_000);
        await old.setKv(old.PAD, since);
        old.db.close();
        const page = await start();
        await copied();
        const text = (await page.getKv<ScratchPadState>(page.PAD))?.content;
        expect(newest().scratchPad.content).toBe(text);
        return text;
    }
    it.each([
        ['the lost one had been cleared: what is here stays', '', oldPad('outline'), 'outline'],
        ['the one here was opened and cleared: the lost one comes back', 'my sermon', pad(''), 'my sermon'],
        ['the one here holds the lost text and more: it stays as it is', 'God so loved', oldPad('God so loved - outline'), 'God so loved - outline'],
        ['the same with an older time', 'God so loved', { ...oldPad('God so loved - outline'), modified: 5 }, 'God so loved - outline'],
        ['two different ones: both texts', 'my sermon', oldPad('outline'), 'outline\n\nmy sermon'],
        ['the same with an older time here', 'my sermon', { ...oldPad('outline'), modified: 5 }, 'outline\n\nmy sermon'],
    ])('%s', async (_, lost, since, expected) => {
        expect(await rollback(lost, since)).toBe(expected);
    });

    it('typed in and cleared after a refused return: the lost text comes back at the next start', async () => {
        const first = await start();
        await first.setKv(first.PAD, pad('my sermon'));
        await copied();
        await stoppedAndLost(first);
        const second = await openPage();
        const full = vi.spyOn(second.db.tags, 'bulkPut').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
        await running(second.restoreLostReader());
        await second.scratchPad.load();
        second.scratchPad.content = 'test';
        await copied();
        await second.scratchPad.clear();
        full.mockRestore();
        second.db.close();
        const third = await start();
        expect((await third.getKv<ScratchPadState>(third.PAD))?.content).toBe('my sermon');
    });

    it('keeps the verses of both, each once', async () => {
        const verse = (osisId: string) => ({ osisId, translationId: 'KJV', text: 'x', reference: osisId });
        const first = await start();
        await first.setKv(first.PAD, { ...pad('lost'), droppedVerses: [verse('Gen.1.1'), verse('Gen.1.2')] });
        await copied();
        await stoppedAndLost(first);
        const old = await openPage();
        await old.setKv(old.PAD, { ...oldPad('here'), droppedVerses: [verse('Gen.1.2'), verse('Gen.1.3')] });
        old.db.close();
        const page = await start();
        expect((await page.getKv<ScratchPadState>(page.PAD))?.droppedVerses.map((v) => v.osisId)).toEqual(['Gen.1.2', 'Gen.1.3', 'Gen.1.1']);
    });
});

describe('a return that comes late', () => {
    /** The browser's own turn-taking, held as another tab can hold it. */
    function holdTheTurn() {
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        void navigator.locks.request('codex-scriptura:reader-copy', () => gate);
        return letGo;
    }
    const presets = [{ id: 'mine', name: 'Mine', color: '#123456' }];
    async function lostWithOwnColours() {
        const first = await start();
        await writeEverything(first);
        await first.saveSettings({ ...(await first.getSettings()), highlightPresets: presets } as UserPreferences);
        await copied();
        await stoppedAndLost(first);
    }

    it('is waited for up to thirty seconds once there is something to bring back', async () => {
        await lostWithOwnColours();
        const letGo = holdTheTurn();
        const page = await openPage();
        const began = Date.now();
        setTimeout(letGo, 20_000);
        await running(page.restoreLostReader());
        expect(Date.now() - began).toBeGreaterThanOrEqual(20_000);
        expect(await page.notes()).toContain(SECRET);
        expect(page.said()[0]).toContain('The translation you read downloads again');
    });

    it('after that does not cost the settings, though a page turn has stored the defaults, and promises no download', async () => {
        await lostWithOwnColours();
        const letGo = holdTheTurn();
        const page = await openPage();
        const began = Date.now();
        await running(page.restoreLostReader());
        expect(Date.now() - began).toBeGreaterThanOrEqual(30_000);
        expect(Date.now() - began).toBeLessThan(33_000);
        await page.preferences.load();
        await page.scratchPad.load();
        page.preferences.update({ lastBook: 'John', lastChapter: 3 });
        await copied();
        const keep = page.keepReaderCopy();
        letGo();
        await running(keep);
        await copied();
        expect(await page.getSettings()).toMatchObject({ theme: 'light', highlightPresets: presets, lastBook: 'John', lastChapter: 3 });
        expect(page.said()).toEqual([expect.stringMatching(/are back.*missing can be downloaded again/)]);
        expect(page.said()[0]).not.toContain('downloads again');

        // What the page holds is what came back: the next change does not store the old state over it
        expect(page.preferences.value).toMatchObject({ theme: 'light', highlightPresets: presets });
        page.preferences.update({ lastChapter: 4 });
        page.scratchPad.content = `${page.scratchPad.content}, and another`;
        await copied();
        expect(await page.getSettings()).toMatchObject({ theme: 'light', lastChapter: 4 });
        expect((await page.getKv<ScratchPadState>(page.PAD))?.content).toBe('a thought, and another');
    });

    it('does not cost the settings in a second tab either, which had read the old ones after a refused return', async () => {
        await lostWithOwnColours();
        const old = await openPage();
        await old.saveSettings({ ...(await old.getSettings()), lastBook: 'Exod' } as UserPreferences);
        old.db.close();
        const [a, b] = [await openPage(), await openPage()];
        await running(Promise.all([a.restoreLostReader(), b.restoreLostReader()]));
        await Promise.all([a.preferences.load(), b.preferences.load()]);
        await running(Promise.all([a.keepReaderCopy(), b.keepReaderCopy()]));
        for (const page of [a, b]) page.preferences.update({ lastChapter: 7 });
        await pass(600);
        await copied();
        expect(await a.getSettings()).toMatchObject({ theme: 'light', activeTranslation: 'WEB', highlightPresets: presets });
    });

    it('does not cost the settings in a second tab either, which gave up too', async () => {
        await lostWithOwnColours();
        const letGo = holdTheTurn();
        const [a, b] = [await openPage(), await openPage()];
        await running(Promise.all([a.restoreLostReader(), b.restoreLostReader()]));
        await Promise.all([a.preferences.load(), b.preferences.load()]);
        const keep = Promise.all([a.keepReaderCopy(), b.keepReaderCopy()]);
        letGo();
        await running(keep);
        await copied();
        b.preferences.update({ lastBook: 'John', lastChapter: 3 });
        await copied();
        expect(await a.getSettings()).toMatchObject({ theme: 'light', highlightPresets: presets, lastBook: 'John' });
    });
});

describe('a copy that is not whole', () => {
    async function lostWithTwoCopies() {
        const first = await start();
        await first.saveAnnotation(note('n1', 'older'));
        await copied();
        const [older] = copies();
        const text = disk.files.get(older)!;
        await first.saveAnnotation(note('n2', SECRET));
        await copied();
        const [newer] = copies();
        disk.files.set(older, text);
        await stoppedAndLost(first);
        return { older, newer, whole: disk.files.get(newer)! };
    }

    it.each([0, 1, 0.5, 0.99])('is passed over for the one before it (cut at %d of its length)', async (share) => {
        const { newer, whole } = await lostWithTwoCopies();
        disk.files.set(newer, whole.slice(0, share === 1 ? whole.length - 1 : Math.floor(whole.length * share)));
        const page = await start();
        expect(await page.notes()).toEqual(['older']);
        expect(page.said()[0]).toContain('are back');
    });

    it('does not count against the newer one when both are whole, so a deletion between them holds', async () => {
        const first = await start();
        await first.saveAnnotation(note('n1', SECRET));
        await first.saveAnnotation(note('n2', 'kept'));
        await copied();
        const [older] = copies();
        const text = disk.files.get(older)!;
        await first.deleteAnnotation('n1');
        await copied();
        // Stopped after the new file was written and before the old one was removed
        disk.files.set(older, text);
        await stoppedAndLost(first);
        expect(await (await start()).notes()).toEqual(['kept']);
    });

    it('is nothing to go by when it is the only one: nothing is applied, and the reader is told once', async () => {
        const { older, newer, whole } = await lostWithTwoCopies();
        disk.files.delete(older);
        disk.files.set(newer, whole.slice(0, -1));
        const page = await start();
        expect(await page.notes()).toEqual([]);
        expect(page.said()).toEqual([expect.stringMatching(/^The browser lost this app's data, and the automatic copy .* damaged/)]);
        page.db.close();
        expect((await start()).said()).toEqual([]);
    });

    it('is not what one is that cannot be read for a moment: no older one in its place, nothing removed', async () => {
        const { newer } = await lostWithTwoCopies();
        disk.fail = (op, name) => { if (op === 'read' && name === newer) throw new DOMException('busy', 'NotReadableError'); };
        const second = await start();
        expect(await second.notes()).toEqual([]);
        expect(second.said()).toEqual([expect.stringContaining('still here')]);
        expect([...disk.files.keys()]).toContain(newer);
        second.db.close();
        disk.fail = () => undefined;
        expect(await (await start()).notes()).toEqual([SECRET, 'older']);
    });

    it('leaves what a stopped browser wrote beside a copy out of account, and clears it away', async () => {
        const first = await start();
        disk.files.set(`${copies()[0]}.crswap`, '{"half":');
        await first.saveAnnotation(note('n1'));
        await copied();
        expect([...disk.files.keys()]).toEqual(copies());
        expect(copies()).toHaveLength(1);
    });
});

describe('a copy that cannot be put back', () => {
    async function lost() {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);
        return { name: copies()[0], text: disk.files.get(copies()[0])! };
    }

    it('refused by the database: untouched, said, and tried again with what was written meanwhile kept', async () => {
        const { name, text } = await lost();
        const second = await openPage();
        const full = vi.spyOn(second.db.tags, 'bulkPut').mockRejectedValue(new DOMException(`${SECRET} does not fit`, 'QuotaExceededError'));
        await running(second.restoreLostReader());
        await second.preferences.load();
        await running(second.keepReaderCopy());
        expect(await second.notes()).toEqual([]);
        expect(disk.files.get(name)).toBe(text);
        expect(second.said()).toEqual([expect.stringMatching(/still here.*could not be put back.*free some space.*tries again/)]);

        await second.saveAnnotation(note('n2', 'written meanwhile'));
        await copied();
        expect(disk.files.get(name)).toBe(text);
        expect(newest().annotations.map((a: Annotation) => a.data)).toEqual(['written meanwhile']);
        full.mockRestore();
        second.db.close();

        const third = await start();
        expect(await third.notes()).toEqual([SECRET, 'grace', 'written meanwhile', 'yellow']);
        expect(copies()).toHaveLength(1);
        expect(onDisk()).toContain('written meanwhile');
    });

    it('when only the note that it was done is refused: none of it is there, so nothing can come back twice', async () => {
        await lost();
        const second = await openPage();
        const put = second.db.kv.put.bind(second.db.kv);
        vi.spyOn(second.db.kv, 'put').mockImplementation(((record: { id: string }) => (record.id === 'readerCopy' ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : put(record as never))) as never);
        await running(second.restoreLostReader());
        expect(await second.notes()).toEqual([]);
        expect(await second.db.settings.count()).toBe(0);
        expect(second.said()).toEqual([expect.stringContaining('still here')]);
    });

    it('on a disk so full that nothing at all can be stored: said all the same, and the copy can be saved as a file', async () => {
        const { name, text } = await lost();
        const page = await openPage();
        vi.spyOn(page.db.kv, 'put').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
        vi.spyOn(page.db.annotations, 'bulkPut').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
        await running(page.restoreLostReader());
        expect(page.said()).toEqual([expect.stringContaining('free some space')]);
        expect(disk.files.get(name)).toBe(text);

        const saved: Blob[] = [];
        vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } });
        vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { saved.push(blob as Blob); return 'blob:x'; });
        const [message] = page.toast.items;
        expect(message.action?.label).toBe('Save the copy');
        await message.action!.run();
        expect(await Promise.all(saved.map((b) => b.text()))).toEqual([text]);
    });

    it('in two files of which one cannot be read: the other can be saved all the same', async () => {
        const { name, text } = await lost();
        // Read first of the two, because it has the higher number
        const unreadable = name.replace(/\.\d+\.json$/, '.99.json');
        disk.files.set(unreadable, text);
        disk.files.delete(name);
        disk.files.set(name, text);
        disk.fail = (op, file) => { if (op === 'read' && file === unreadable) throw new DOMException('broken', 'NotReadableError'); };
        const page = await start();
        const saved: Blob[] = [];
        vi.stubGlobal('document', { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } });
        vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { saved.push(blob as Blob); return 'blob:x'; });
        await expect(page.toast.items[0].action!.run()).rejects.toThrow('broken');
        expect(await Promise.all(saved.map((b) => b.text()))).toEqual([text]);
    });

    it('made by a newer version: left alone beside new copies, until an app comes that reads it', async () => {
        const { name, text } = await lost();
        const later = text.replace('"version":1', '"version":2');
        disk.files.set(name, later);
        const older = await start();
        expect(older.said()).toEqual([expect.stringContaining('a newer version of this app made it')]);
        await older.saveAnnotation(note('n2', 'written meanwhile'));
        await copied();
        expect(disk.files.get(name)).toBe(later);
        older.db.close();

        disk.files.set(name, text);
        expect(await (await start()).notes()).toContain(SECRET);
    });

    it('with one record an import would refuse: all of it comes back, that record too', async () => {
        const first = await start();
        await first.saveAnnotation(note('n1', SECRET));
        await first.saveAnnotation(note('odd', 'odd', { book: 'Jubilees', verseStart: 'Jubilees 1' }));
        await first.saveTag({ id: 'x', name: 3 } as unknown as Tag);
        await copied();
        const { parseBackup } = await import('./utils/backup-format');
        expect(() => parseBackup(onDisk())).toThrow(/nothing was imported/);
        await stoppedAndLost(first);
        const page = await start();
        expect(await page.notes()).toEqual([SECRET, 'odd']);
        expect(await page.db.tags.count()).toBe(1);
    });

    it('never shows or logs a word of the reader, however it fails', async () => {
        const { name, text } = await lost();
        // JSON.parse quotes what it stumbles over
        for (const broken of [`{"format": ${SECRET}`, text.slice(0, -1), `"${SECRET}"`, JSON.stringify({ format: SECRET }), JSON.stringify({ format: 'codex-scriptura-backup', version: SECRET })]) {
            disk.files.clear();
            disk.files.set(name, broken);
            const page = await start();
            expect(page.said()).toHaveLength(1);
            expect(page.said()[0]).not.toContain(SECRET);
            await stoppedAndLost(page);
        }
        disk.files.clear();
        disk.files.set(name, text);
        const page = await openPage();
        vi.spyOn(page.db.annotations, 'bulkPut').mockRejectedValue(new Error(SECRET));
        await running(page.restoreLostReader());
        disk.fail = (op) => { if (op === 'write') throw new Error(SECRET); };
        await running(page.keepReaderCopy());
        expect(page.said().join()).not.toContain(SECRET);
        expect(printed).toContain('not put back');
        expect(printed).toContain('not done: Error');
        expect(printed).not.toContain(SECRET);
    });
});

describe('what the reader removes', () => {
    const removals: [string, (p: Page) => Promise<unknown>][] = [
        ['one annotation', (p) => p.deleteAnnotation('n1')],
        ['several annotations', (p) => p.deleteAnnotations(['n1', 'h1'])],
        ['every note (Settings)', (p) => p.deleteAnnotationsOfType('note')],
        ['a tag', (p) => p.deleteTag('prayer')],
        ['a tag by renaming it', (p) => p.renameTag('prayer', 'petition')],
        ['a tag by merging it', async (p) => { await p.createTag('petition'); await p.mergeTags('prayer', 'petition'); }],
        ['a theme by renaming it', (p) => p.renameTheme('grace', 'favour')],
        ['a theme by merging it', async (p) => { await p.saveAnnotation(note('t2', 'favour', { type: 'theme', tags: ['favour'] })); await p.mergeThemes('grace', 'favour'); }],
        ['a saved search', (p) => p.deleteSavedSearch('s1')],
        ['the scratch pad', async (p) => { await p.scratchPad.load(); await p.scratchPad.clear(); }],
        ['the settings (reset)', (p) => p.preferences.reset()],
        ['everything here, by an import that replaces', (p) => p.applyBackup({ format: 'codex-scriptura-backup', version: 1, exportedAt: AT, app: 'x', settings: { ...p.preferences.value! }, annotations: [note('new')], tags: [], savedSearches: [], scratchPad: pad('') }, 'replace')],
        ['older text, by an import that merges', (p) => p.applyBackup({ format: 'codex-scriptura-backup', version: 1, exportedAt: AT, app: 'x', settings: { ...p.preferences.value! }, annotations: [note('n1', 'rewritten', { modified: AT * 2 })], tags: [], savedSearches: [] }, 'merge')],
    ];
    it.each(removals)('%s: gone from the copy, and not back after a loss', async (_, remove) => {
        const first = await start();
        await writeEverything(first);
        await copied();
        const had = onDisk();
        await remove(first);
        const now = await everything(first);
        await copied();
        expect(onDisk()).not.toBe(had);
        expect(copies()).toHaveLength(1);
        expect([...disk.files.keys()]).toEqual(copies());
        expect(newest()).toMatchObject({ annotations: now.annotations, tags: now.tags, savedSearches: now.searches });
        await stoppedAndLost(first);
        expect(await everything(await start())).toEqual(now);
    });

    const hide = () => { documentEvents.visibilityState = 'hidden'; documentEvents.dispatchEvent(new Event('visibilitychange')); };

    it('is out of the copy before any time has passed, also right after a page turn and another note', async () => {
        const page = await start();
        await writeEverything(page);
        await copied();
        await page.saveSettings({ ...page.preferences.value!, lastChapter: 9 } as UserPreferences);
        await page.saveAnnotation(note('n2'));
        await page.deleteAnnotation('n1');
        await page.setKv(page.PAD, pad(''));
        await turns(200);
        expect(onDisk()).not.toContain(SECRET);
        expect(onDisk()).not.toContain('a thought');
        expect(copies()).toHaveLength(1);
    });

    it('is taken out when the page is hidden if the copy could not be written before', async () => {
        const page = await start();
        await writeEverything(page);
        await copied();
        disk.fail = (op) => { if (op === 'write') throw new DOMException('full', 'QuotaExceededError'); };
        await page.deleteAnnotation('n1');
        await copied();
        expect(onDisk()).toContain(SECRET);
        disk.fail = () => undefined;
        hide();
        await turns();
        expect(onDisk()).not.toContain(SECRET);
    });

    it('goes from every file that can be removed, and from the last one as soon as it can', async () => {
        const page = await start();
        await writeEverything(page);
        await copied();
        const [stuck] = copies();
        disk.fail = (op, name) => { if (op === 'remove' && name === stuck) throw new DOMException('held', 'NoModificationAllowedError'); };
        await page.saveAnnotation(note('n2', SECRET));
        await copied();
        await page.deleteAnnotations(['n1', 'n2']);
        await copied();
        expect(copies().filter((n) => disk.files.get(n)!.includes(SECRET))).toEqual([stuck]);
        disk.fail = () => undefined;
        hide();
        await turns();
        expect(onDisk()).not.toContain(SECRET);
    });
});

describe('writing', () => {
    it('a database that was lost under an open page writes no copy', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        const had = new Map(disk.files);
        await first.db.delete();
        await first.db.open();
        await first.saveAnnotation(note('n9', 'in the new database'));
        await copied();
        expect(disk.files).toEqual(had);
    });

    it('a database that is lost between two reads does not put its emptiness into the copy', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        const other = await openPage();
        await other.db.open();
        const get = first.db.kv.get.bind(first.db.kv);
        let gone: Promise<unknown> | undefined;
        vi.spyOn(first.db.kv, 'get').mockImplementation(((id: string) => get(id).then((record: unknown) => {
            // As soon as the id has been read, and before anything else can be
            if (id === 'readerCopy') gone ??= other.db.transaction('rw', other.READER_TABLES, () => Promise.all(other.READER_TABLES.map((t) => t.clear())));
            return record;
        })) as never);
        await first.saveAnnotation(note('n2'));
        await copied();
        await gone;
        await copied();
        expect(await first.notes()).toEqual([]);
        expect(onDisk()).toContain(SECRET);
    });

    it('takes what is stored when its turn comes, not when it asked', async () => {
        const page = await start();
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        void navigator.locks.request('codex-scriptura:reader-copy', () => gate);
        await page.saveAnnotation(note('n1'));
        await turns();
        page.deaf();
        await page.saveAnnotation(note('n2'));
        letGo();
        await copied();
        expect(newest().annotations).toHaveLength(2);
    });

    it('is waited for at the start, so that the installs come after it', async () => {
        const page = await openPage();
        await running(page.restoreLostReader());
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        disk.fail = (op) => (op === 'write' ? gate : undefined);
        let settled = false;
        const keep = page.keepReaderCopy().then(() => { settled = true; });
        for (let i = 0; i < 20; i++) { await turns(5); await pass(100); }
        expect(settled).toBe(false);
        letGo();
        await running(keep);
        expect(newest().annotations).toEqual([]);
    });

    it('the first one failing is made up for when the page is hidden, though nothing has changed', async () => {
        disk.fail = (op) => { if (op === 'write') throw new DOMException('full', 'QuotaExceededError'); };
        const old = await openPage();
        await writeEverything(old);
        old.db.close();
        const page = await start();
        expect(onDisk()).not.toContain(SECRET);
        disk.fail = () => undefined;
        documentEvents.visibilityState = 'hidden';
        documentEvents.dispatchEvent(new Event('visibilitychange'));
        await turns();
        expect(onDisk()).toContain(SECRET);
        expect(page.said()).toEqual([]);
    });

    it('failing leaves the copy before it in place', async () => {
        const page = await start();
        await writeEverything(page);
        await copied();
        const [name] = copies();
        const text = disk.files.get(name);
        disk.fail = (op) => { if (op === 'write') throw new DOMException('full', 'QuotaExceededError'); };
        await page.saveAnnotation(note('n2'));
        await copied();
        expect(disk.files.get(name)).toBe(text);
        disk.fail = () => undefined;
        await page.saveAnnotation(note('n3'));
        await copied();
        expect(newest().annotations).toHaveLength(5);
        expect(copies()).toHaveLength(1);
    });

    /** The next write waits until it is let go. */
    function held() {
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        let first = true;
        disk.fail = (op) => (op === 'write' && first ? (first = false, gate) : undefined);
        return letGo;
    }

    it('a change made while a copy is being written gets into the next one', async () => {
        const page = await start();
        const letGo = held();
        await page.saveAnnotation(note('n1'));
        await copied();
        await page.saveAnnotation(note('n2'));
        await copied();
        letGo();
        await copied();
        await copied();
        expect(newest().annotations).toHaveLength(2);
    });

    it('a slow write in one tab does not end up over the newer state from another', async () => {
        const a = await start();
        await a.saveAnnotation(note('a'));
        const letGo = held();
        await copied();
        // That tab is closed next, so it does not put things right with a later copy
        a.deaf();
        const b = await openPage();
        await b.saveAnnotation(note('b'));
        const second = running(b.keepReaderCopy());
        await copied();
        letGo();
        await second;
        await copied();
        expect(copies()).toHaveLength(1);
        expect(newest().annotations).toHaveLength(2);
    });

    it('a note given while a page turn is being copied follows at once, though another page turn comes after it', async () => {
        const page = await start();
        const letGo = held();
        await page.saveSettings({ ...page.preferences.value!, lastChapter: 5 } as UserPreferences);
        await copied();
        await page.saveAnnotation(note('n1'));
        await page.saveSettings({ ...page.preferences.value!, lastChapter: 6 } as UserPreferences);
        await turns();
        letGo();
        await turns(120);
        expect(newest().annotations).toHaveLength(1);
    });

    it('a page turn or the scroll place alone is one copy in three seconds, and records that are not the reader\'s are none', async () => {
        const page = await start();
        let written = 0;
        disk.fail = (op) => { if (op === 'write') written++; };
        for (let i = 0; i < 10; i++) { await page.saveSettings({ ...page.preferences.value!, lastChapter: i } as UserPreferences); await pass(100); }
        await copied();
        expect(written).toBe(1);
        await page.setKv('navHistory', { entries: [] });
        await copied();
        expect(written).toBe(1);
    });
});

describe('two tabs', () => {
    it('after a loss: one brings the notes back and says so, the other one just has them', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);
        const [a, b] = [await openPage(), await openPage()];
        await running(Promise.all([a.restoreLostReader(), b.restoreLostReader()]));
        await Promise.all([a.preferences.load(), b.preferences.load()]);
        await running(Promise.all([a.keepReaderCopy(), b.keepReaderCopy()]));
        expect([...a.said(), ...b.said()]).toHaveLength(1);
        expect(await b.notes()).toContain(SECRET);
        expect(b.preferences.value?.activeTranslation).toBe('WEB');
        expect(copies()).toHaveLength(1);
    });

    it('writing at the same time leave one whole copy of the last state', async () => {
        const a = await start();
        const b = await start();
        await Promise.all([a.saveAnnotation(note('a')), b.saveAnnotation(note('b'))]);
        await copied();
        expect(copies()).toHaveLength(1);
        expect(newest().annotations.map((n: Annotation) => n.id).sort()).toEqual(['a', 'b']);
    });
});

describe('versions', () => {
    it('a return after a rollback: what the old version wrote without a copy is copied at the start', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await first.saveAnnotation(note('old', 'by the old version'));
        await first.deleteAnnotation('n1');
        first.db.close();
        const page = await start();
        expect(page.said()).toEqual([]);
        expect(onDisk()).toContain('by the old version');
        expect(onDisk()).not.toContain(SECRET);
    });

    it('a loss during the rollback: the lost notes come back beside those made since, and a setting changed since stays', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);
        const old = await openPage();
        await old.saveAnnotation(note('old', 'by the old version'));
        await old.saveSettings({ ...(await old.getSettings()), activeTranslation: 'ASV' });
        await old.setKv(old.PAD, pad('since then'));
        old.db.close();
        const page = await start();
        expect(await page.notes()).toEqual([SECRET, 'by the old version', 'grace', 'yellow']);
        expect((await page.getSettings()).activeTranslation).toBe('ASV');
        expect((await page.getKv<ScratchPadState>(page.PAD))?.content).toBe('since then\n\na thought');
        expect(page.said()).toEqual([expect.stringMatching(/are back.*missing can be downloaded again/)]);
        expect((await page.getSettings()).theme).toBe('light');
    });

    it('a scratch pad without its list of verses does not stop the return', async () => {
        const first = await start();
        await first.saveAnnotation(note('n1', SECRET));
        await first.setKv(first.PAD, { content: 'a thought' });
        await copied();
        await stoppedAndLost(first);
        const old = await openPage();
        await old.setKv(old.PAD, { content: 'since then' });
        old.db.close();
        const page = await start();
        expect(await page.notes()).toEqual([SECRET]);
        expect(await page.getKv(page.PAD)).toMatchObject({ content: 'since then\n\na thought', droppedVerses: [] });
    });

    it('a place reached since then is kept whole, not the book of one database with the chapter of the other', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        await stoppedAndLost(first);
        const old = await openPage();
        // The book is the default one, so by itself it looks unchanged
        await old.saveSettings({ ...(await old.getSettings()), lastBook: 'Gen', lastChapter: 3 } as UserPreferences);
        old.db.close();
        expect(await (await start()).getSettings()).toMatchObject({ theme: 'light', lastBook: 'Gen', lastChapter: 3 });
    });

    it('a device from before the copies: nothing said, and its data is copied before the installs', async () => {
        const old = await openPage();
        await writeEverything(old);
        old.db.close();
        const page = await start();
        expect(page.said()).toEqual([]);
        expect(onDisk()).toContain(SECRET);
    });
});

describe('the start', () => {
    it('does not ask for the files before the first chapter when there are settings', async () => {
        const first = await start();
        await writeEverything(first);
        await copied();
        first.db.close();
        const page = await openPage();
        let asked = false;
        disk.fail = () => { asked = true; };
        await running(page.restoreLostReader());
        expect(asked).toBe(false);
    });

    it('does not take its own files for lost ones: a reader without settings waits five seconds for another tab, not thirty', async () => {
        const first = await start();
        await first.saveAnnotation(note('n1'));
        await copied();
        first.db.close();
        expect(copies()).toHaveLength(1);
        let letGo!: () => void;
        const gate = new Promise<void>((r) => { letGo = r; });
        void navigator.locks.request('codex-scriptura:reader-copy', () => gate);
        const page = await openPage();
        const began = Date.now();
        await running(page.restoreLostReader());
        expect(Date.now() - began).toBeGreaterThanOrEqual(5_000);
        expect(Date.now() - began).toBeLessThan(8_000);
        letGo();
        await turns();
        expect(page.said()).toEqual([]);
    });

    it('waits five seconds in all for files that do not answer, when nothing is known to be lost', async () => {
        disk.fail = (op) => (op === 'folder' ? new Promise(() => {}) : undefined);
        const page = await openPage();
        const began = Date.now();
        await running(page.restoreLostReader());
        await running(page.keepReaderCopy());
        expect(Date.now() - began).toBeGreaterThanOrEqual(5_000);
        // The clock here also runs while the real database answers. Five seconds twice would be 10,000
        expect(Date.now() - began).toBeLessThan(7_500);
    });

    it.each([
        ['no private file system', () => vi.stubGlobal('navigator', { locks: navigator.locks, storage: {} })],
        ['a private window that refuses it', () => { disk.fail = (op) => { if (op === 'folder') throw new DOMException('no', 'SecurityError'); }; }],
        ['no way to write from a page', () => vi.stubGlobal('FileSystemFileHandle', class {})],
        ['no locks', () => vi.stubGlobal('navigator', { storage: navigator.storage })],
    ])('goes on without a word where there is %s', async (_, without) => {
        without();
        const page = await start();
        await page.saveAnnotation(note('n1'));
        await copied();
        expect(page.said()).toEqual([]);
        expect(printed).toBe('');
        expect(disk.files.size).toBe(0);
    });
});
