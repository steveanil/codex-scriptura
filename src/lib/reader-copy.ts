/**
 * The automatic copy of what the reader made (issue #633).
 *
 * Chrome can throw the whole database away when it is stopped by force in
 * the middle of two writes, and the app then opens like new. So the
 * reader's own data is kept a second time, outside the database, in the
 * origin private file system: a deploy, a rollback and the service worker
 * do not touch it, and clearing the site's data removes it together with
 * the database. The content of a file is the backup document
 * (docs/backup-format.md).
 *
 * Every database has an id of its own, and a file is named after it:
 * `<id>.<number>.json`. A database removes only files of its own, so a new
 * and empty one cannot write over the copy of one that was lost. Files of
 * another id are what a lost database left behind. They are merged into
 * this one, and only go when this one has a copy of its own.
 *
 * No text of the reader's goes to the console. An error's message can quote
 * the file it came from, so only its name does.
 */
import type { ScratchPadState } from '@codex-scriptura/core';
import { db, getKv, onReaderDataChanged, READER_TABLES, setKv } from '@codex-scriptura/db';
import { preferences } from './stores/preferences.svelte';
import { SCRATCH_PAD_KV_KEY, scratchPad } from './stores/scratchPad.svelte';
import { toast, type ToastAction } from './stores/toast.svelte';
import { applyBackup, saveBackupFile, snapshotBackup } from './utils/backup';
import { NewerBackupError, parseBackupEnvelope, type Backup } from './utils/backup-format';

const FOLDER = 'reader-copy';
const LOCK = 'codex-scriptura:reader-copy';
const KV_KEY = 'readerCopy';
/** A change is in the copy this long after it. Changes meanwhile go along. */
const DELAY_MS = 3_000;
/** What a start waits for the copy, all in all, if the files do not answer. */
const PATIENCE_MS = 5_000;

/** This database, and the lost ones whose files it has dealt with. */
type Identity = { id: string; taken: string[] };
type CopyFile = { name: string; id: string; number: number };

/** Firefox and Safari refuse the folder in private windows; older Safari has no way to write to it from a page. */
async function openFolder(): Promise<FileSystemDirectoryHandle | null> {
    if (!globalThis.navigator?.locks || !navigator.storage?.getDirectory || !globalThis.FileSystemFileHandle?.prototype.createWritable) return null;
    const root = await navigator.storage.getDirectory().catch(() => null);
    return root && root.getDirectoryHandle(FOLDER, { create: true });
}

async function namesIn(folder: FileSystemDirectoryHandle): Promise<string[]> {
    const names: string[] = [];
    for await (const name of folder.keys()) names.push(name);
    return names;
}

/** What is not a copy is what a browser stopped in the middle of writing one leaves beside it. */
function copiesAmong(names: string[]): CopyFile[] {
    return names.flatMap((name) => {
        const [, id, number] = /^([^.]+)\.(\d+)\.json$/.exec(name) ?? [];
        return id ? [{ name, id, number: Number(number) }] : [];
    });
}

const readCopy = async (folder: FileSystemDirectoryHandle, name: string) => (await (await folder.getFileHandle(name)).getFile()).text();

// ─── Writing ──────────────────────────────────────────────

/** One tab at a time. What is written is read after the turn has come, so the later file is never the older state. */
async function writeCopy(folder: FileSystemDirectoryHandle): Promise<void> {
    await navigator.locks.request(LOCK, async () => {
        // Out of one transaction: a database that has no id by now was lost under this page, and nobody has looked for its copy
        const [me, backup] = await db.transaction('r', READER_TABLES, async () => [await getKv<Identity>(KV_KEY), await snapshotBackup()] as const);
        if (!me) return;
        const before = await namesIn(folder);
        const number = 1 + Math.max(0, ...copiesAmong(before).filter((c) => c.id === me.id).map((c) => c.number));
        const file = await (await folder.getFileHandle(`${me.id}.${number}.json`, { create: true })).createWritable();
        await file.write(JSON.stringify(backup));
        await file.close();
        // The new one is whole. What was deleted since is in the older ones, so they go at once
        for (const name of before) {
            const id = name.split('.')[0];
            if (id === me.id || me.taken.includes(id)) await folder.removeEntry(name);
        }
    });
}

const report = (what: string) => (err: unknown) => console.warn(`[reader copy] ${what}: ${err instanceof Error ? err.name : 'unknown error'}`);

function keepWriting(folder: FileSystemDirectoryHandle): void {
    let changed = false;
    let writing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = async () => {
        clearTimeout(timer);
        timer = undefined;
        if (!changed || writing) return;
        changed = false;
        writing = true;
        await writeCopy(folder).catch(report('not written'));
        writing = false;
        if (changed) timer ??= setTimeout(write, DELAY_MS);
    };
    onReaderDataChanged([SCRATCH_PAD_KV_KEY], () => {
        changed = true;
        timer ??= setTimeout(write, DELAY_MS);
    });
    // A phone ends an app in the background without a word
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void write(); });
}

// ─── Coming back ──────────────────────────────────────────

/** The newest copy that is whole. Null when every one is cut short; throws when one may still be good but cannot be read now. */
async function newestWhole(folder: FileSystemDirectoryHandle, copies: CopyFile[]): Promise<Backup | null> {
    let unread: unknown;
    for (const { name } of copies.sort((a, b) => b.number - a.number)) {
        let text: string;
        try {
            text = await readCopy(folder, name);
        } catch (err) {
            unread = err;
            continue;
        }
        try {
            return parseBackupEnvelope(text);
        } catch (err) {
            if (err instanceof NewerBackupError) throw err;
        }
    }
    if (unread) throw unread;
    return null;
}

const readPad = () => getKv<ScratchPadState>(SCRATCH_PAD_KV_KEY);

/** The merge of an import keeps the newer of two scratch pads. Here the other one would be gone for good, so its text goes below. */
async function joinPads(here: ScratchPadState | undefined, lost: ScratchPadState | undefined): Promise<void> {
    if (!here?.content?.trim() || !lost?.content?.trim() || here.content.includes(lost.content)) return;
    // Nothing checked these records, so no field is taken for granted
    const verses = here.droppedVerses ?? [];
    const known = new Set(verses.map((v) => v.osisId));
    await setKv(SCRATCH_PAD_KV_KEY, {
        content: `${here.content}\n\n${lost.content}`,
        droppedVerses: [...verses, ...(lost.droppedVerses ?? []).filter((v) => !known.has(v.osisId))],
        modified: Date.now(),
    } satisfies ScratchPadState);
}

/** Give this database its id, and bring in what lost ones have left. */
async function takeOver(folder: FileSystemDirectoryHandle): Promise<void> {
    const known = await getKv<Identity>(KV_KEY);
    const me = known ?? { id: crypto.randomUUID(), taken: [] };
    const left = copiesAmong(await namesIn(folder)).filter((c) => c.id !== me.id && !me.taken.includes(c.id));
    if (left.length === 0) {
        if (!known) await setKv(KV_KEY, me);
        return;
    }

    const found: Backup[] = [];
    const dealtWith: string[] = [];
    let failure: unknown;
    for (const id of new Set(left.map((c) => c.id))) {
        try {
            const copy = await newestWhole(folder, left.filter((c) => c.id === id));
            if (copy) found.push(copy);
            dealtWith.push(id);
        } catch (err) {
            failure = err;
        }
    }
    found.sort((a, b) => b.exportedAt - a.exportedAt);
    let wasNew = false;
    let refused = false;
    try {
        // All of it or nothing, and with it that it was done: else a note deleted from now on would come back at the next start
        await db.transaction('rw', READER_TABLES, async () => {
            for (const copy of found) {
                const here = await readPad();
                await applyBackup(copy, 'merge');
                await joinPads(here, copy.scratchPad);
            }
            wasNew = found.length > 0 && !(await db.settings.get('default'));
            if (wasNew) await db.settings.put({ ...found[0].settings, id: 'default' });
            await setKv(KV_KEY, { id: me.id, taken: [...me.taken, ...dealtWith] } satisfies Identity);
        });
    } catch (err) {
        failure = err;
        refused = true;
        found.length = 0;
    }
    if (found.length > 0) {
        if (wasNew) await preferences.load();
        await scratchPad.reload();
        say(restoredMessage(found[0].exportedAt, wasNew));
    }
    if (failure) {
        report('not put back')(failure);
        const waiting = left.filter((c) => refused || !dealtWith.includes(c.id));
        const why = failure instanceof NewerBackupError
            ? 'it was made by a newer version of this app. Reload the page to update'
            : 'it could not be put back. If the disk is full, free some space';
        say(`The browser lost this app's data. A copy of your notes is still here, but ${why}; the app tries again each time it opens.`, {
            label: 'Save the copy',
            run: async () => { for (const { name } of waiting) saveBackupFile(await readCopy(folder, name)); },
        });
        // With an id, what is written from now on is copied beside the file that waits
        if (refused && !known) await setKv(KV_KEY, me);
    } else if (found.length === 0) {
        say("The browser lost this app's data, and the automatic copy of your notes is damaged. If you have a backup file, import it in Settings.");
    }
}

const say = (message: string, action?: ToastAction) => toast.show(message, { stays: true, action });

function restoredMessage(at: number, wasNew: boolean): string {
    const when = new Date(at);
    const today = when.toDateString() === new Date().toDateString();
    const time = when.toLocaleString(undefined, { ...(today ? {} : { dateStyle: 'long' as const }), timeStyle: 'short' });
    return wasNew
        ? `The browser lost this app's data. Your notes, highlights and settings are back, from the automatic copy of ${time}. The translation you read downloads again; any others are in Settings.`
        : `The browser had lost some of this app's data. Your notes and highlights from then are back, from the automatic copy of ${time}.`;
}

// ─── At the start ─────────────────────────────────────────

let patience = PATIENCE_MS;
/** Wait for `work`, but not past the patience of this start. It goes on by itself then. */
async function waitFor(work: Promise<unknown>): Promise<void> {
    const began = performance.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work.catch(report('stopped')), new Promise((resolve) => { timer = setTimeout(resolve, patience); })]);
    clearTimeout(timer);
    patience = Math.max(0, patience - (performance.now() - began));
}

/** Once a page: the folder after the look, or null where there is none. */
let looked: Promise<FileSystemDirectoryHandle | null> | undefined;
const look = () => looked ??= (async () => {
    const folder = await openFolder();
    if (folder) await navigator.locks.request(LOCK, () => takeOver(folder));
    return folder;
})();

/**
 * Before the settings are read. Only a database without settings is looked
 * at here: it is new, for a new reader or because the old one is lost. With
 * any other the reader gets the first chapter first.
 */
export async function restoreLostReader(): Promise<void> {
    if (await db.settings.get('default')) return;
    await waitFor(look());
}

/** When the first chapter is on the page, and before the installs write beside the reader. */
export async function keepReaderCopy(): Promise<void> {
    await waitFor(look().then(async (folder) => {
        if (!folder) return;
        keepWriting(folder);
        await writeCopy(folder);
    }));
}
