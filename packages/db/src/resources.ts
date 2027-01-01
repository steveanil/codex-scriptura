/**
 * Resource descriptors (issue #51, decision D2): what a resource is, where
 * it came from, under which licence, at which version. Content lives in the
 * per-type tables.
 *
 * What is said of a copy on the device is on its receipt, written with it in
 * one transaction (issue #634), so it is true of that copy whatever becomes
 * of the next one. The `resources` table is the catalogue: what the last
 * manifest said of every resource, installed or not.
 */

import { liveQuery, type Observable } from 'dexie';
import type { DatasetManifest, DatasetManifestEntry, InstalledDataset, ResourceDescriptor } from '@codex-scriptura/core';
import { db } from './database.js';
import { compareDataset } from './datasets.js';

/**
 * Bring the catalogue in line with the deploy's manifest: every descriptor
 * it ships is written, and a descriptor it no longer ships is dropped
 * unless a receipt still names it. What is said of the copies on the device
 * is brought in line too, as far as the manifest speaks of them.
 *
 * Resolves to whether anything that is said changed, came or went.
 */
export async function syncResourceCatalog(manifest: DatasetManifest): Promise<boolean> {
    return db.transaction('rw', [db.resources, db.datasets], async () => {
        const held = new Map((await db.resources.toArray()).map((r) => [r.id, r]));
        const changed = manifest.resources.filter((r) => JSON.stringify(r) !== JSON.stringify(held.get(r.id)));
        if (changed.length > 0) await db.resources.bulkPut(changed);
        const restated = await describeInstalled(manifest, true);
        const shipped = new Set(manifest.resources.map((r) => r.id));
        const stillInstalled = new Set((await db.datasets.toArray()).flatMap((r) => (r.resourceId ? [r.resourceId] : [])));
        const stale = [...held.keys()].filter((id) => !shipped.has(id) && !stillInstalled.has(id));
        if (stale.length > 0) await db.resources.bulkDelete(stale);
        return restated || stale.length > 0 || changed.length > 0;
    });
}

/**
 * Write what the manifest says on the receipts of the copies it has, where
 * nothing is said yet: a receipt from before descriptions were stored gets
 * its own. With `anew`, for a run that brings the whole device in line, one
 * that has its words gets the manifest's too, so a corrected licence
 * arrives without a download; but not where the catalogue says something
 * else, because then a run from a newer manifest has been here, in another
 * tab. A copy the manifest has another version of keeps what it came with;
 * if that is nothing, it is only told which resource it belongs to, so the
 * catalogue can answer for it. What was computed from another dataset goes
 * with that one: an unchanged index beside the old verses is still the old
 * text's.
 *
 * Resolves to whether a receipt changed.
 */
export async function describeInstalled(manifest: DatasetManifest, anew = false): Promise<boolean> {
    return db.transaction('rw', [db.resources, db.datasets], async () => {
        const entries = new Map(manifest.datasets.map((d) => [d.id, d]));
        const resources = new Map(manifest.resources.map((r) => [r.id, r]));
        const catalogue = new Map((await db.resources.toArray()).map((r) => [r.id, JSON.stringify(r)]));
        const receipts = new Map((await db.datasets.toArray()).map((r) => [r.id, r]));
        const current = (entry: DatasetManifestEntry | undefined): boolean => !!entry && compareDataset(receipts.get(entry.id), entry) === 'current';
        let changed = false;
        for (const receipt of receipts.values()) {
            const entry = entries.get(receipt.id);
            if (!entry) continue;
            const same = current(entry) && (!entry.derivedFrom || current(entries.get(entry.derivedFrom.id)));
            if (receipt.resource && !(same && anew)) continue;
            const resource = same ? resources.get(entry.resourceId) : undefined;
            if (receipt.resource && catalogue.get(entry.resourceId) !== JSON.stringify(resource)) continue;
            if (receipt.resourceId === entry.resourceId && JSON.stringify(receipt.resource) === JSON.stringify(resource)) continue;
            await db.datasets.update(receipt.id, { resourceId: entry.resourceId, ...(resource ? { resource } : {}) });
            changed = true;
        }
        return changed;
    });
}

/** One description of a resource, and how it stands to what the device holds. */
export type DescribedResource = {
    resource: ResourceDescriptor;
    /**
     * - `none`: not installed; this is what the library offers.
     * - `whole`: this is what came with the copy on the device.
     * - `part`: the same, of some of its datasets; the others are of another version.
     * - `undescribed`: the copy came without a description, from a version
     *   of the app before they were stored, and this is the catalogue's.
     */
    installed: 'none' | 'whole' | 'part' | 'undescribed';
};

/** What a build of the app knows of its resources, and which of them each dataset belongs to. */
export type BuiltInResources = { resources: readonly ResourceDescriptor[]; resourceOf: Readonly<Record<string, string>> };

/**
 * What can be said of every resource: of an installed one what its receipts
 * say, otherwise what the catalogue says. A device that took its data from
 * v0.4.3 has neither until a manifest has arrived and could be stored; then
 * `builtIn` answers, so that what it holds is credited all the same.
 */
export async function getResources(builtIn?: BuiltInResources): Promise<DescribedResource[]> {
    const [catalogue, receipts] = await Promise.all([db.resources.toArray(), db.datasets.toArray()]);
    const listed = new Set(catalogue.map((r) => r.id));
    if (!receipts.some((r) => !r.resource && !listed.has(r.resourceId ?? ''))) return describe(catalogue, receipts);
    return describe(
        [...catalogue, ...(builtIn?.resources ?? []).filter((r) => !listed.has(r.id))],
        receipts.map((r) => ({ ...r, resourceId: r.resourceId ?? builtIn?.resourceOf[r.id] })),
    );
}

function describe(catalogue: ResourceDescriptor[], receipts: InstalledDataset[]): DescribedResource[] {
    const said = new Map<string, Map<string, ResourceDescriptor>>();
    const undescribed = new Set<string>();
    for (const { resourceId, resource } of receipts) {
        if (!resourceId) continue;
        if (!resource) undescribed.add(resourceId);
        else said.set(resourceId, (said.get(resourceId) ?? new Map()).set(JSON.stringify(resource), resource));
    }
    return [
        ...[...said].flatMap(([id, versions]) => [...versions.values()].map((resource): DescribedResource =>
            ({ resource, installed: versions.size > 1 || undescribed.has(id) ? 'part' : 'whole' }))),
        ...catalogue.filter((r) => !said.has(r.id)).map((resource): DescribedResource =>
            ({ resource, installed: undescribed.has(resource.id) ? 'undescribed' : 'none' })),
    ];
}

/** {@link getResources}, and again whenever it changes: a start brings them in line behind the open page (issue #596). */
export function observeResources(builtIn?: BuiltInResources): Observable<DescribedResource[]> {
    return liveQuery(() => getResources(builtIn));
}
