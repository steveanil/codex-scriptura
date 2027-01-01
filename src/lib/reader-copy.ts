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
import type { ScratchPadState, UserPreferences } from '@codex-scriptura/core';
import { db, defaultPreferences, getKv, onReaderDataChanged, READER_TABLES, setKv } from '@codex-scriptura/db';
import { preferences } from './stores/preferences.svelte';
import { SCRATCH_PAD_KV_KEY, scratchPad } from './stores/scratchPad.svelte';
import { toast, type ToastAction } from './stores/toast.svelte';
import { applyBackup, saveBackupFile, snapshotBackup } from './utils/backup';
import { NewerBackupError, parseBackupEnvelope, type Backup } from './utils/backup-format';

const FOLDER = 'reader-copy';
const LOCK = 'codex-scriptura:reader-copy';
const KV_KEY = 'readerCopy';
/** Between two copies when only the settings change, as they do with every page turn. */
const DELAY_MS = 3_000;
/** What a start waits for the files, all in all, if they do not answer. */
const PATIENCE_MS = 5_000;
/** The same once it is known that they hold what a lost database left. */
const PATIENCE_FOR_LOST_MS = 30_000;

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

/** What lost databases left and this one has not dealt with. */
const leftByLost = (names: string[], me: Identity | undefined) => copiesAmong(names).filter((c) => c.id !== me?.id && !me?.taken.includes(c.id));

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
        // The new one is whole. What was deleted since is in the older ones, so they go at once, and while one stays this copy is not done
        let stuck: unknown;
        for (const name of before) {
            const id = name.split('.')[0];
            if (id === me.id || me.taken.includes(id)) await folder.removeEntry(name).catch((err) => { stuck = err; });
        }
        if (stuck) throw stuck;
    });
}

const report = (what: string) => (err: unknown) => console.warn(`[reader copy] ${what}: ${err instanceof Error ? err.name : 'unknown error'}`);

/**
 * Copies now, and again after every change. At once, because what was
 * deleted is in the file until then, and a tab that closes has no time
 * left. Resolves with the first copy. One that failed stays due until the
 * next change or until the page is hidden; trying by itself would never
 * end on a full disk.
 */
function keepWriting(folder: FileSystemDirectoryHandle): Promise<void> {
    let due = true;
    let atOnce = false;
    let writing = false;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = async () => {
        clearTimeout(timer);
        timer = undefined;
        if (!due || writing) return;
        due = atOnce = false;
        writing = true;
        const failed = await writeCopy(folder).then(() => false, (err) => { report('not done')(err); return true; });
        writing = false;
        last = performance.now();
        if (due) next();
        due ||= failed;
    };
    const next = () => {
        if (atOnce) void write();
        else timer ??= setTimeout(write, Math.max(0, last + DELAY_MS - performance.now()));
    };
    onReaderDataChanged([SCRATCH_PAD_KV_KEY], (onlySettings) => {
        due = true;
        atOnce ||= !onlySettings;
        next();
    });
    // A phone ends an app in the background without a word
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void write(); });
    return write();
}

// ─── Coming back ──────────────────────────────────────────

/** The newest copy that is whole, or null when every one is cut short. One that cannot be read now may be good, so that is an error. */
async function newestWhole(folder: FileSystemDirectoryHandle, copies: CopyFile[]): Promise<Backup | null> {
    for (const { name } of copies.sort((a, b) => b.number - a.number)) {
        const text = await readCopy(folder, name);
        try {
            return parseBackupEnvelope(text);
        } catch (err) {
            if (err instanceof NewerBackupError) throw err;
        }
    }
    return null;
}

const readPad = () => getKv<ScratchPadState>(SCRATCH_PAD_KV_KEY);

/**
 * The merge of an import keeps one of two scratch pads, and goes by a time
 * that the pads of v0.4.3 do not have. Here the other one would be gone for
 * good, so both texts stay unless one is empty or this one holds the other.
 * Nothing checked these records, so no field is taken for granted.
 */
async function joinPads(here: ScratchPadState | undefined, lost: ScratchPadState | undefined): Promise<void> {
    if (!here || !lost) return;
    const [ours, theirs] = [here.content ?? '', lost.content ?? ''];
    const verses = here.droppedVerses ?? [];
    const known = new Set(verses.map((v) => v.osisId));
    await setKv(SCRATCH_PAD_KV_KEY, {
        content: !ours.trim() ? theirs : !theirs.trim() || ours.includes(theirs) ? ours : `${ours}\n\n${theirs}`,
        droppedVerses: [...verses, ...(lost.droppedVerses ?? []).filter((v) => !known.has(v.osisId))],
        modified: Date.now(),
    } satisfies ScratchPadState);
}

/**
 * A setting that was changed in this database stays; one that still has its
 * default comes from the lost one. A page turn stores all of them, so that
 * there is a record here says nothing.
 */
function joinSettings(here: UserPreferences | undefined, lost: UserPreferences): UserPreferences {
    if (!here) return { ...lost, id: 'default' };
    const defaults = defaultPreferences();
    const same = (key: keyof UserPreferences) => JSON.stringify(here[key]) === JSON.stringify(defaults[key]);
    const changed = (Object.keys(here) as (keyof UserPreferences)[]).filter((key) => !same(key));
    // The place is one thing: not the book of one with the chapter of the other
    if (!same('lastBook') || !same('lastChapter')) changed.push('lastBook', 'lastChapter');
    return { ...lost, ...Object.fromEntries(changed.map((key) => [key, here[key]])), id: 'default' };
}

/** Give this database its id, and bring in what lost ones have left. */
async function takeOver(folder: FileSystemDirectoryHandle): Promise<void> {
    const known = await getKv<Identity>(KV_KEY);
    const me = known ?? { id: crypto.randomUUID(), taken: [] };
    const left = leftByLost(await namesIn(folder), me);
    if (left.length === 0) {
        if (!known) await setKv(KV_KEY, me);
        return;
    }

    const found: Backup[] = [];
    const dealtWith: string[] = [];
    let damaged = false;
    let refused = false;
    let failure: unknown;
    for (const id of new Set(left.map((c) => c.id))) {
        try {
            const copy = await newestWhole(folder, left.filter((c) => c.id === id));
            if (copy) found.push(copy);
            else damaged = true;
            dealtWith.push(id);
        } catch (err) {
            failure = err;
        }
    }
    found.sort((a, b) => b.exportedAt - a.exportedAt);
    try {
        // All of it or nothing, and with it that it was done: else a note deleted from now on would come back at the next start
        await db.transaction('rw', READER_TABLES, async () => {
            for (const copy of found) {
                const here = await readPad();
                await applyBackup(copy, 'merge');
                await joinPads(here, copy.scratchPad);
            }
            if (found.length > 0) await db.settings.put(joinSettings(await db.settings.get('default'), found[0].settings));
            await setKv(KV_KEY, { id: me.id, taken: [...me.taken, ...dealtWith] } satisfies Identity);
        });
    } catch (err) {
        failure = err;
        refused = true;
    }
    if (found.length > 0 && !refused) say(restoredMessage(found[0].exportedAt));
    if (damaged && !refused) {
        const what = found.length > 0 ? 'Another automatic copy of your notes' : "The browser lost this app's data, and the automatic copy of your notes";
        say(`${what} is damaged and could not be put back. If you have a backup file, import it in Settings.`);
    }
    if (failure) {
        report('not put back')(failure);
        const waiting = left.filter((c) => refused || !dealtWith.includes(c.id));
        const why = failure instanceof NewerBackupError
            ? 'a newer version of this app made it, and only that one can put it back'
            : 'it could not be put back. If the disk is full, free some space';
        say(`The browser lost this app's data. A copy of your notes is still here, but ${why}; the app tries again each time it opens.`, {
            label: 'Save the copy',
            run: async () => {
                let unread: unknown;
                for (const { name } of waiting) await readCopy(folder, name).then(saveBackupFile, (err) => { unread = err; });
                if (unread) throw unread;
            },
        });
        // With an id, what is written from now on is copied beside the file that waits
        if (refused && !known) await setKv(KV_KEY, me);
    }
}

const say = (message: string, action?: ToastAction) => toast.show(message, { stays: true, action });

function restoredMessage(at: number): string {
    const time = new Date(at).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
    // Once the app is open, what it downloads has been settled without these settings
    const texts = opened ? 'Translations that are missing can be downloaded again in Settings.' : 'The translation you read downloads again; any others are in Settings.';
    return `The browser lost this app's data. Your notes, highlights and settings as of ${time} are back, from an automatic copy. ${texts}`;
}

// ─── At the start ─────────────────────────────────────────

let patience = PATIENCE_MS;
/** Wait for `work`, but not past the patience of this start. It goes on by itself then, and this says false. */
async function waitFor(work: Promise<unknown>): Promise<boolean> {
    let settled = false;
    const end = work.catch(report('stopped')).then(() => { settled = true; });
    const began = performance.now();
    // In short turns, because the patience can grow meanwhile
    while (!settled && performance.now() - began < patience) await Promise.race([end, new Promise((resolve) => setTimeout(resolve, 100))]);
    patience -= performance.now() - began;
    return settled;
}

/** The start has gone on: the settings are read, and the texts they name are on their way or not. */
let opened = false;
/** It went on without what was being looked for. */
let gaveUp = false;

/** Once a page: the folder after the look, or null where there is none. */
let looked: Promise<FileSystemDirectoryHandle | null> | undefined;
const look = () => looked ??= (async () => {
    const folder = await openFolder();
    if (!folder) return null;
    // Before the turn: another tab may have it, bringing them back itself
    const somethingLost = leftByLost(await namesIn(folder), await getKv<Identity>(KV_KEY)).length > 0;
    if (somethingLost) patience += PATIENCE_FOR_LOST_MS - PATIENCE_MS;
    await navigator.locks.request(LOCK, () => takeOver(folder));
    // What the page holds is from before, and would be written over what came back, here or in the tab whose turn it was
    if (somethingLost || gaveUp) {
        await preferences.load();
        await scratchPad.reload();
    }
    return folder;
})();

/**
 * Before the settings are read. Only a database without settings is looked
 * at here: it is new, for a new reader or because the old one is lost. With
 * any other the reader gets the first chapter first.
 */
export async function restoreLostReader(): Promise<void> {
    if (!(await db.settings.get('default'))) gaveUp = !(await waitFor(look()));
    opened = true;
}

/** When the first chapter is on the page, and before the installs write beside the reader. */
export async function keepReaderCopy(): Promise<void> {
    await waitFor(look().then((folder) => folder && keepWriting(folder)));
}
