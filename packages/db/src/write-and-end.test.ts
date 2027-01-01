import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Annotation } from '@codex-scriptura/core';
import { db } from './database';
import { deleteKv, getKv, setKv, saveSettings } from './preferences';
import { deleteAnnotation, deleteAnnotations, observeAnnotationsForBook, saveAnnotation, saveAnnotations } from './annotations';

const note = (id: string): Annotation => ({ id, type: 'note', book: 'John', verseStart: 'John.3.16', verseEnd: 'John.3.16', data: 'mine', tags: [], created: 1, modified: 1, synced: false });

// What the page tells the browser, and what it hears back
let log: string[] = [];
/** As Chrome does on a full disk when the write has not had its turn: the transaction is aborted, and the write is never answered. */
let refused = false;
const { transaction } = IDBDatabase.prototype;
IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args) {
    const tx = transaction.apply(this, args);
    if (tx.mode !== 'readwrite') return tx;
    const commit = tx.commit.bind(tx);
    // Dexie asks a second time after the answer, which is refused
    tx.commit = () => { if (refused) return void setTimeout(() => tx.abort(), 100); commit(); log.push('end'); };
    const objectStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
        const store = objectStore(name);
        for (const method of ['put', 'delete'] as const) {
            const was = store[method].bind(store) as (...args: unknown[]) => IDBRequest;
            store[method] = ((...args: unknown[]) => {
                log.push('write');
                const request = was(...args);
                if (refused) return { readyState: 'pending' } as IDBRequest;
                request.addEventListener('success', () => log.push('answer'));
                return request;
            }) as never;
        }
        return store;
    };
    return tx;
} as typeof transaction;

describe("the reader's own saves end together with their one write", () => {
    beforeEach(async () => { await db.open(); await db.annotations.clear(); await db.kv.clear(); log = []; });

    it.each([
        ['a highlight or note', () => saveAnnotation(note('a'))],
        ['its removal', () => deleteAnnotation('a')],
        ['a new note', () => saveAnnotations([note('a')])],
        ['a note deleted with Undo', () => deleteAnnotations(['a'])],
        ['the settings and the reading place', () => saveSettings({ id: 'default' } as never)],
        ['the scratch pad and the history', () => setKv('k', 1)],
        ['a removed key', () => deleteKv('k')],
    ])('%s', async (_, save) => {
        await save();
        expect(log).toEqual(['write', 'end', 'answer']);
    });

    it('is shown at once, also while it has to wait for its turn', async () => {
        let shown = false;
        const watching = observeAnnotationsForBook('John').subscribe((l) => { shown = l.length > 0; });
        await new Promise((r) => setTimeout(r, 50));
        // Another write holds the table, as a dataset holds the disk
        let held = true;
        const store = db.idbdb.transaction('annotations', 'readwrite').objectStore('annotations');
        const hold = () => { if (held) store.get('none').onsuccess = hold; };
        hold();
        let stored = false;
        const save = saveAnnotation(note('a')).then(() => { stored = true; });
        await new Promise((r) => setTimeout(r, 100));
        const meanwhile = [shown, stored];
        held = false;
        await save;
        watching.unsubscribe();
        expect(meanwhile).toEqual([true, false]);
    });

    it('stores what it was given', async () => {
        await saveAnnotation(note('a'));
        await setKv('k', { deep: [1] });
        expect(await db.annotations.get('a')).toMatchObject({ data: 'mine' });
        expect(await getKv('k')).toEqual({ deep: [1] });
    });

    it('does not end the transaction it is called in', async () => {
        await db.transaction('rw', db.kv, async () => {
            await setKv('one', 1);
            await setKv('two', 2);
        });
        expect(await getKv('two')).toBe(2);
    });

    // Dexie runs what else is due inside our call: here the first step of the other transaction
    it('does not end a transaction that was asked for in the same tick', async () => {
        await db.events.bulkPut([{ id: 'old-1' }, { id: 'old-2' }] as never[]);
        await db.datasets.put({ id: 'events' } as never);
        const clearing = db.transaction('rw', db.events, db.datasets, async () => {
            await db.events.clear();
            throw new Error('the update fails');
        });
        await Promise.all([setKv('k', 1), expect(clearing).rejects.toThrow('the update fails')]);
        expect([await db.events.count(), await db.datasets.count(), await getKv('k')]).toEqual([2, 1, 1]);
    });

    it('a write that is refused before its turn is an error too, and what was shown of it goes again', async () => {
        let shown = 0;
        const watching = observeAnnotationsForBook('John').subscribe((l) => { shown = l.length; });
        await new Promise((r) => setTimeout(r, 50));
        let held = true;
        const store = db.idbdb.transaction(['annotations', 'kv', 'settings'], 'readwrite').objectStore('annotations');
        const hold = () => { if (held) store.get('none').onsuccess = hold; };
        hold();
        refused = true;
        const saves = [saveAnnotation(note('a')), setKv('k', 1), saveSettings({ id: 'default' } as never)];
        const answers = Promise.all(saves.map((s) => Promise.race([s.then(() => 'stored', () => 'refused'), new Promise((r) => setTimeout(() => r('no answer'), 500))])));
        await new Promise((r) => setTimeout(r, 50));
        const before = shown;
        const said = await answers;
        refused = held = false;
        await new Promise((r) => setTimeout(r, 50));
        watching.unsubscribe();
        expect([said, before, shown]).toEqual([['refused', 'refused', 'refused'], 1, 0]);
    });

    it('a write that is refused is an error for the caller', async () => {
        await expect(setKv('bad', () => {})).rejects.toThrow();
        expect(await getKv('bad')).toBeUndefined();
    });
});
