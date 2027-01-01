import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@codex-scriptura/core';
import { db } from '@codex-scriptura/db';
import { deleteWithUndo } from './remove.svelte';
import { toast } from '$lib/stores/toast.svelte';

// Several records at once, with the database refusing one of them.

const RECORDS = ['a', 'b', 'c'].map((id, i): Annotation => ({
    id, type: 'highlight', book: 'Gen', verseStart: `Gen.1.${i + 1}`, verseEnd: `Gen.1.${i + 1}`, data: '', color: '#ff0', tags: [], created: 1, modified: 5, synced: false,
}));

/** Have the store refuse its nth put or delete from now on, once. */
function refuse(op: 'put' | 'delete', nth: number) {
    const real = IDBObjectStore.prototype[op] as (...args: unknown[]) => IDBRequest;
    let n = 0;
    vi.spyOn(IDBObjectStore.prototype, op).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
        if (this.name === 'annotations' && ++n === nth) throw new DOMException('no room', 'QuotaExceededError');
        return real.apply(this, args);
    } as never);
}
const stored = async () => (await db.annotations.toArray()).sort((a, b) => (a.id < b.id ? -1 : 1));

beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    toast.items = [];
    await db.annotations.clear();
    await db.annotations.bulkPut(RECORDS);
});
afterEach(() => vi.restoreAllMocks());

describe.each([1, 2, 3])('three records, and the database refuses number %i', (nth) => {
    it('deleting them: none is gone, and nothing says that one is', async () => {
        refuse('delete', nth);
        await expect(deleteWithUndo(['a', 'b', 'c'], RECORDS)).rejects.toThrow();
        vi.restoreAllMocks();
        expect(await stored()).toEqual(RECORDS);
        expect(toast.items).toEqual([]);
    });

    it('Undo: none is back, it says so, and the next try brings all of them back as they were', async () => {
        await deleteWithUndo(['a', 'b', 'c'], RECORDS);
        expect(await stored()).toEqual([]);
        refuse('put', nth);
        await toast.act(toast.items[0].id);
        vi.restoreAllMocks();
        expect(await stored()).toEqual([]);
        expect(toast.items.map((t) => [t.message, t.action?.label])).toEqual([['3 highlights deleted, and Undo failed', 'Try again']]);
        await toast.act(toast.items[0].id);
        expect(await stored()).toEqual(RECORDS);
        expect(toast.items.map((t) => t.message)).toEqual(['3 highlights restored']);
    });
});
