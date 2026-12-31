/**
 * Deleting annotations behind an Undo toast (issue #169). A .svelte.ts
 * module because the records are reactive proxies: $state.snapshot makes
 * the plain copies undo re-saves (structuredClone throws on a proxy).
 */
import type { Annotation } from '@codex-scriptura/core';
import { saveAnnotation, deleteAnnotation } from '@codex-scriptura/db';
import { toast } from '$lib/stores/toast.svelte';

const DELETED_NOUN: Partial<Record<Annotation['type'], string>> = {
    note: 'Note', highlight: 'Highlight', theme: 'Theme tag',
};

/**
 * The records are snapshotted before the delete so undo is a plain
 * re-save; ids the caller's pane doesn't know are deleted without undo.
 * `onUndone` is for the focus: the Undo button that had it is gone by then.
 */
export async function deleteWithUndo(ids: string[], known: Annotation[], onUndone?: () => void) {
    const records = $state.snapshot(known.filter((a) => ids.includes(a.id)));
    for (const id of ids) await deleteAnnotation(id);
    if (records.length === 0) return;
    const noun = DELETED_NOUN[records[0].type] ?? 'Annotation';
    const what = records.length === 1 ? noun : `${records.length} ${noun.toLowerCase()}s`;
    const undo = async () => {
        try {
            for (const r of records) await saveAnnotation(r);
        } catch (err) {
            console.error('[annotations] Undo failed:', err);
            // These records are the only copies left
            toast.show(`${what} could not be restored`, { action: { label: 'Try again', run: undo } });
            return;
        }
        onUndone?.();
        toast.show(`${what} restored`);
    };
    toast.show(`${what} deleted`, { action: { label: 'Undo', run: undo } });
}
