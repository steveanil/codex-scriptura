/**
 * Resource descriptors (issue #51, decision D2).
 *
 * One `resources` row per resource the deploy catalogues: what it is,
 * where it came from, under which license, at which version. Content
 * lives in the per-type tables; whether a resource is installed is read
 * from the `datasets` receipts that carry its id.
 */

import { liveQuery, type Observable } from 'dexie';
import type { DatasetManifest, ResourceDescriptor } from '@codex-scriptura/core';
import { db } from './database.js';
import { compareDataset } from './datasets.js';

/**
 * Bring the catalog in line with the deploy's manifest: every descriptor
 * it ships is written, and a descriptor it no longer ships is dropped
 * unless a receipt still names it (the content is still on the device, so
 * its license and provenance must stay readable). Receipts written before
 * descriptors existed, or under a dataset that moved between resources,
 * are stamped with the resource the manifest now assigns them, so
 * installed-ness can be answered offline from the receipts alone.
 *
 * Resolves to whether a descriptor changed, was added or went.
 */
export async function syncResourceCatalog(manifest: DatasetManifest): Promise<boolean> {
    return db.transaction('rw', [db.resources, db.datasets], async () => {
        const receipts = await db.datasets.toArray();
        const receiptOf = new Map(receipts.map((r) => [r.id, r]));
        for (const entry of manifest.datasets) {
            const receipt = receiptOf.get(entry.id);
            if (receipt && receipt.resourceId !== entry.resourceId) {
                await db.datasets.update(entry.id, { resourceId: entry.resourceId });
                receipt.resourceId = entry.resourceId;
            }
        }

        const shipped = new Set(manifest.resources.map((r) => r.id));
        const stillInstalled = new Set(receipts.flatMap((r) => (r.resourceId ? [r.resourceId] : [])));
        const held = new Map((await db.resources.toArray()).map((r) => [r.id, r]));
        const stale = [...held.keys()].filter((id) => !shipped.has(id) && !stillInstalled.has(id));
        const changed = manifest.resources.filter((r) => JSON.stringify(r) !== JSON.stringify(held.get(r.id)));
        if (stale.length > 0) await db.resources.bulkDelete(stale);
        if (changed.length > 0) await db.resources.bulkPut(changed);
        return stale.length > 0 || changed.length > 0;
    });
}

/**
 * Store what the manifest says of one dataset that was installed on its own,
 * by a retry or a download, once the device holds it in that manifest's copy.
 * The manifest is not the whole device's then: a resource held in another
 * copy keeps its descriptor. One that has none, as on a device from before
 * they were stored, gets it if everything held of it is this manifest's copy;
 * otherwise it has to wait for a full run, which brings the copy as well.
 */
export async function describeInstalled(manifest: DatasetManifest, datasetId: string): Promise<void> {
    await db.transaction('rw', [db.resources, db.datasets], async () => {
        const receipts = new Map((await db.datasets.toArray()).map((r) => [r.id, r]));
        const described = new Map((await db.resources.toArray()).map((r) => [r.id, r]));
        const held = manifest.datasets.filter((d) => receipts.has(d.id));
        const same = held.filter((d) => compareDataset(receipts.get(d.id), d) === 'current');
        for (const d of same) {
            if (receipts.get(d.id)!.resourceId !== d.resourceId) await db.datasets.update(d.id, { resourceId: d.resourceId });
        }
        const due = manifest.resources.filter(({ id }) => same.some((d) => d.id === datasetId && d.resourceId === id)
            || (!described.has(id) && held.some((d) => d.resourceId === id) && held.every((d) => d.resourceId !== id || same.includes(d))));
        const changed = due.filter((r) => JSON.stringify(r) !== JSON.stringify(described.get(r.id)));
        if (changed.length > 0) await db.resources.bulkPut(changed);
    });
}

export async function getResources(): Promise<ResourceDescriptor[]> {
    return db.resources.toArray();
}

export async function getResource(id: string): Promise<ResourceDescriptor | undefined> {
    return db.resources.get(id);
}

/** Every descriptor with the ids of the installed ones, and again whenever that changes: a start brings them in line behind the open page (issue #596). */
export function observeResources(): Observable<{ resources: ResourceDescriptor[]; installed: Set<string> }> {
    return liveQuery(async () => ({ resources: await getResources(), installed: await getInstalledResourceIds() }));
}

/** Resources with at least one installed dataset, read from the receipts so it works offline. */
export async function getInstalledResourceIds(): Promise<Set<string>> {
    const receipts = await db.datasets.toArray();
    return new Set(receipts.flatMap((r) => (r.resourceId ? [r.resourceId] : [])));
}
