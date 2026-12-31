/**
 * Deleting annotations behind an Undo toast (issue #169). A .svelte.ts
 * module because the records are reactive proxies: $state.snapshot makes
 * the plain copies undo re-saves (structuredClone throws on a proxy).
 */
import type { Annotation } from '@codex-scriptura/core';
import { deleteAnnotations, restoreAnnotations } from '@codex-scriptura/db';
import { toast } from '$lib/stores/toast.svelte';

const DELETED_NOUN: Partial<Record<Annotation['type'], string>> = {
    note: 'Note', highlight: 'Highlight', theme: 'Theme tag',
};

/**
 * The records are snapshotted before the delete so undo can put them back
 * as they were. Both are all or nothing; ids the caller's pane doesn't know
 * are deleted without undo.
 * `onUndone` is for the focus: the Undo button that had it is gone by then.
 */
export async function deleteWithUndo(ids: string[], known: Annotation[], onUndone?: () => void) {
    const records = $state.snapshot(known.filter((a) => ids.includes(a.id)));
    await deleteAnnotations(ids);
    if (records.length === 0) return;
    const noun = DELETED_NOUN[records[0].type] ?? 'Annotation';
    const what = records.length === 1 ? noun : `${records.length} ${noun.toLowerCase()}s`;
    toast.show(`${what} deleted`, {
        action: {
            label: 'Undo',
            run: async () => {
                await restoreAnnotations(records);
                onUndone?.();
                toast.show(`${what} restored`);
            },
        },
    });
}
