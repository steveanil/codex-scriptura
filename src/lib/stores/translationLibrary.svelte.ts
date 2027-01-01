// ─── Translation Library Store (issue #238) ────────────────
// Runtime install/remove state for the translation catalog. Fresh profiles
// seed only the default translation at boot; everything else downloads on
// demand from the Settings Translation Manager. This store is the single
// source of truth for "what is installed" and for per-translation
// download/remove progress.

import * as builtInResources from 'virtual:resource-catalog';
import { getInstalledTranslationIds, getBookList, getResources, observeInstalledDatasets } from '@codex-scriptura/db';
import type { ResourceDescriptor, Translation } from '@codex-scriptura/core';
import { installTranslation, removeTranslation } from '../seed';
import { readCatalog } from '../translation-capabilities';
import { datasetStatus } from './datasetStatus.svelte';

export type LibraryEntryState = {
    downloading?: boolean;
    /** 0-1 insert progress while downloading. */
    progress?: number;
    removing?: boolean;
    /** Last install/remove error for this translation, cleared on retry. */
    error?: string;
};

function createTranslationLibrary() {
    let catalog = $state<Translation[]>([]);
    let installedIds = $state<Set<string>>(new Set());
    let resources = $state<Map<string, ResourceDescriptor>>(new Map());
    let entryState = $state<Record<string, LibraryEntryState>>({});
    let loaded = $state(false);

    // Translations also land, change and go without this store: the
    // background update after boot, or another tab. Followed from the first
    // refresh on, so the flags on offer are those of the verses on the device.
    // What is said of the other data comes with it in the same way (issue #634).
    let following = false;
    function follow(): void {
        if (following) return;
        following = true;
        let known: string | null = null;
        let knownWords: string | null = null;
        observeInstalledDatasets().subscribe({
            next: (rows) => {
                const now = rows.filter((r) => r.id.startsWith('translation:')).map((r) => `${r.id}@${r.version}:${r.contentHash}`).sort().join();
                const words = JSON.stringify(rows.map((r) => r.resource));
                const failed = (err: unknown) => console.warn('[library] Could not re-read the catalog:', err);
                if (known !== null && known !== now) refresh().catch(failed);
                else if (knownWords !== null && knownWords !== words) readDescriptors().catch(failed);
                known = now;
                knownWords = words;
            },
            error: (err) => console.error('[library] live query failed:', err),
        });
    }

    async function readDescriptors(): Promise<void> {
        const described = await getResources(builtInResources);
        // After a failed sync what is stored of a resource that is not installed may be older than its catalog record; the Library then falls back to that
        const sound = described.filter((d) => !(datasetStatus.resourceCatalogStale && d.installed === 'none'));
        // A resource held in parts of two versions is described twice, and a record of either part may name any of its sources
        const byId = new Map<string, ResourceDescriptor>();
        for (const { resource } of sound) byId.set(resource.id, { ...resource, provenance: [...(byId.get(resource.id)?.provenance ?? []), ...resource.provenance] });
        resources = byId;
    }

    async function refresh(): Promise<void> {
        follow();
        const [translations, installed] = await Promise.all([readCatalog(), getInstalledTranslationIds(), readDescriptors()]);
        catalog = translations;
        installedIds = new Set(installed);
        loaded = true;
    }

    function setEntry(id: string, next: LibraryEntryState): void {
        entryState = { ...entryState, [id]: next };
    }

    return {
        /** Full catalog (installed and downloadable), from the translations table. */
        get catalog() {
            return catalog;
        },
        get installedIds() {
            return installedIds;
        },
        /** Resource descriptors by id (issue #51): license and provenance for every catalogued resource, an installed one as the copy it is. */
        get resources() {
            return resources;
        },
        get loaded() {
            return loaded;
        },
        state(id: string): LibraryEntryState {
            return entryState[id] ?? {};
        },
        isInstalled(id: string): boolean {
            return installedIds.has(id);
        },
        /**
         * What each installed translation can render: its book list on this
         * device, in catalog order (issue #404). The input to every
         * automatic translation pick - see utils/translationSelection.
         */
        async installedCoverage(): Promise<Array<Translation & { books: string[] }>> {
            const installed = catalog.filter((t) => installedIds.has(t.id));
            return Promise.all(installed.map(async (t) => ({ ...t, books: await getBookList(t.id) })));
        },
        refresh,

        /**
         * Make sure a translation is installed, downloading it if needed.
         * Returns true when it is available (already installed, or the
         * download succeeded); false on failure (error kept in state()).
         * Concurrent calls for the same id share the in-flight download.
         */
        async ensureInstalled(id: string): Promise<boolean> {
            if (installedIds.has(id)) return true;
            if (entryState[id]?.downloading) {
                // Poll the in-flight download rather than starting another.
                while (this.state(id).downloading) {
                    await new Promise((r) => setTimeout(r, 200));
                }
                return installedIds.has(id);
            }

            setEntry(id, { downloading: true, progress: 0 });
            try {
                await installTranslation(id, (fraction) => {
                    setEntry(id, { downloading: true, progress: fraction });
                });
                await refresh();
                setEntry(id, {});
                return true;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                console.error(`[library] Download of ${id} failed:`, err);
                setEntry(id, { error: message });
                return false;
            }
        },

        /**
         * Remove an installed translation's data. UX guards (last installed,
         * active in the reader) are enforced by the caller, which has the
         * context to explain them.
         */
        async remove(id: string): Promise<boolean> {
            if (entryState[id]?.removing) return false;
            setEntry(id, { removing: true });
            try {
                await removeTranslation(id);
                await refresh();
                setEntry(id, {});
                return true;
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                console.error(`[library] Removing ${id} failed:`, err);
                setEntry(id, { error: message });
                return false;
            }
        },
    };
}

export const translationLibrary = createTranslationLibrary();

const latestPaneRequest = new WeakMap<object, string>();

/**
 * Switch a reader pane to a translation. Shared by the solo picker and the
 * split-pane headers, which list installed translations only; the download
 * branch stays as a guard for any other caller handing in a catalog id.
 * No-op on download failure - the reader's status line shows the error
 * from state(). The pane decides whether the id on screen is a no-op (it
 * is not while another move is pending), and the last choice wins: a
 * download that finishes after a newer request switches nothing.
 */
export async function requestPaneTranslation(
    pane: { switchTranslation(id: string): Promise<void> },
    id: string,
): Promise<void> {
    latestPaneRequest.set(pane, id);
    if (!translationLibrary.isInstalled(id)) {
        const ok = await translationLibrary.ensureInstalled(id);
        if (!ok) return;
        if (latestPaneRequest.get(pane) !== id) return;
    }
    await pane.switchTranslation(id);
}
