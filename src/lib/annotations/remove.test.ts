import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@codex-scriptura/core';

const db = vi.hoisted(() => ({
    restoreAnnotations: vi.fn(async () => {}),
    deleteAnnotations: vi.fn(async () => {}),
}));
vi.mock('@codex-scriptura/db', () => db);

import { deleteWithUndo } from './remove.svelte';
import { toast } from '$lib/stores/toast.svelte';

function ann(id: string, type: Annotation['type']): Annotation {
    return { id, type, book: 'Gen', verseStart: 'Gen.1.1', verseEnd: 'Gen.1.1', data: '', tags: [], created: 1, modified: 1, synced: false };
}

afterEach(() => {
    for (const t of toast.items) toast.dismiss(t.id);
    db.restoreAnnotations.mockClear();
    db.deleteAnnotations.mockClear();
});

describe('deleteWithUndo', () => {
    it('deletes every id and offers an Undo that puts the known records back', async () => {
        const known = [ann('a', 'highlight'), ann('b', 'highlight'), ann('c', 'note')];
        await deleteWithUndo(['a', 'b'], known);
        expect(db.deleteAnnotations.mock.calls).toEqual([[['a', 'b']]]);
        // An ordinary deletion: its Undo goes by itself
        expect(toast.items.map((t) => [t.message, t.lasts])).toEqual([['2 highlights deleted', 8000]]);

        await toast.act(toast.items[0].id);
        expect(db.restoreAnnotations.mock.calls).toEqual([[[known[0], known[1]]]]);
        expect(toast.items.map((t) => t.message)).toEqual(['2 highlights restored']);
    });

    it('Undo says what is back once it is saved, and then lets the caller take the focus', async () => {
        const order: string[] = [];
        db.restoreAnnotations.mockImplementation(async () => { order.push('saved'); });
        await deleteWithUndo(['a'], [ann('a', 'highlight')], () => order.push('undone'));
        expect(order).toEqual([]);
        await toast.act(toast.items[0].id);
        expect(order).toEqual(['saved', 'undone']);
        expect(toast.items.map((t) => t.message)).toEqual(['Highlight restored']);
    });

    it('an Undo that fails leaves the focus alone until a later try has worked', async () => {
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        const undone = vi.fn();
        await deleteWithUndo(['a'], [ann('a', 'note')], undone);
        db.restoreAnnotations.mockRejectedValueOnce(new Error('disk full'));
        await toast.act(toast.items[0].id);
        expect(undone).not.toHaveBeenCalled();
        await toast.act(toast.items[0].id);
        expect(undone).toHaveBeenCalledOnce();
    });

    it('names one record by its type', async () => {
        await deleteWithUndo(['t'], [ann('t', 'theme')]);
        expect(toast.items.map((t) => t.message)).toEqual(['Theme tag deleted']);
    });

    it('deletes ids the pane does not know without a toast', async () => {
        await deleteWithUndo(['x'], [ann('a', 'note')]);
        expect(db.deleteAnnotations).toHaveBeenCalledWith(['x']);
        expect(toast.items).toEqual([]);
    });
});
