import { observeInstalledDatasets } from '@codex-scriptura/db';

// ─── Dataset status store (issues #168, #244) ──────────────
// One reactive view of every dataset the app knows: what the profile holds
// (a live query on the datasets table, so an install flips a dataset to
// installed the moment its identity row lands), what is downloading right
// now and how far along, and what failed. Features that need an
// enhancement dataset read `state(id)` and light up without a reload.

export type DatasetPhase = 'idle' | 'critical' | 'enhancing' | 'done';
export type DatasetUiState = 'installed' | 'loading' | 'failed' | 'absent';

export type DatasetProgress = {
    id: string;
    label: string;
    bytes?: number;
    /** 0-1 while downloading and inserting; null while queued. */
    fraction: number | null;
};

function createDatasetStatusStore() {
    let installed = $state<Set<string>>(new Set());
    /** Which copy of each installed dataset the device holds, so a view can tell when the text it shows was replaced. */
    let copies = $state.raw<ReadonlyMap<string, string>>(new Map());
    let phase = $state<DatasetPhase>('idle');
    /** Datasets this boot intends to install, in order, whether or not they have started. */
    let queue = $state<DatasetProgress[]>([]);
    /** Whether a manifest drew up the queue. Until one has, a dataset that is not on it may still be in the library. */
    let complete = $state(true);
    let failed = $state<Record<string, string>>({});
    /** True when this boot could not sync the resource descriptors from the manifest, so the stored ones may lag the catalog. */
    let resourceCatalogStale = $state(false);
    let subscribed = false;

    function watch() {
        if (subscribed) return;
        subscribed = true;
        observeInstalledDatasets().subscribe({
            next: (rows) => {
                installed = new Set(rows.map((r) => r.id));
                copies = new Map(rows.map((r) => [r.id, `${r.version}:${r.contentHash ?? ''}:${r.installedAt}`]));
            },
            error: (err) => console.error('[datasets] live query failed:', err),
        });
    }

    function entry(id: string): DatasetProgress | undefined {
        return queue.find((q) => q.id === id);
    }

    /** Being replaced while its installed copy stays in use: `state` says installed, the progress displays say how far along. */
    function isUpdating(q: DatasetProgress): boolean {
        return installed.has(q.id) && q.fraction !== null && q.fraction < 1 && !(q.id in failed);
    }

    return {
        get installed() { return installed; },
        get resourceCatalogStale() { return resourceCatalogStale; },
        get phase() { return phase; },
        get queue() { return queue; },
        get failed() { return failed; },
        /** The dataset currently downloading, if any. */
        get active(): DatasetProgress | undefined {
            return queue.find((q) => isUpdating(q) || (q.fraction !== null && q.fraction < 1 && !installed.has(q.id)));
        },
        /** True once the boot-critical datasets are in and the reader may open. */
        get criticalDone() { return phase === 'enhancing' || phase === 'done'; },
        /** Datasets still to come this boot (queued or in flight). */
        get remaining(): DatasetProgress[] {
            return queue.filter((q) => isUpdating(q) || (!installed.has(q.id) && !(q.id in failed)));
        },
        isUpdating(id: string): boolean {
            const q = entry(id);
            return q !== undefined && isUpdating(q);
        },

        watch,
        isInstalled(id: string): boolean { return installed.has(id); },
        /** The installed copy's identity: another value once the dataset was replaced, by the same version too, undefined while none is installed. */
        copyOf(id: string): string | undefined { return copies.get(id); },
        /** Every installed translation and which copy of it, as one string that changes only when one lands, is replaced or goes. */
        get translationCopies(): string {
            return [...copies].filter(([id]) => id.startsWith('translation:')).map(([id, copy]) => `${id}@${copy}`).sort().join();
        },
        state(id: string): DatasetUiState {
            if (installed.has(id)) return 'installed';
            if (id in failed) return 'failed';
            const q = entry(id);
            if (!q) return complete ? 'absent' : phase === 'done' ? 'failed' : 'loading';
            // In flight (a retry after boot included), or still queued while boot is working through the plan
            if (q.fraction !== null && q.fraction < 1) return 'loading';
            if (phase === 'critical' || phase === 'enhancing') return 'loading';
            return 'absent';
        },

        setPhase(next: DatasetPhase) { phase = next; },
        setResourceCatalogStale(stale: boolean) { resourceCatalogStale = stale; },
        /** Declare this boot's plan; datasets already installed are listed too so the screen can show them done. Not `whole` when it was made without a manifest. */
        plan(items: Array<Pick<DatasetProgress, 'id' | 'label' | 'bytes'>>, whole = true) {
            queue = items.map((i) => ({ ...i, fraction: null }));
            complete = whole;
            failed = {};
        },
        progress(id: string, fraction: number) {
            const q = entry(id);
            if (q) q.fraction = Math.max(0, Math.min(1, fraction));
        },
        /** A dataset is starting (again): make sure it is on the plan and no longer marked failed. */
        begin(id: string, label: string, bytes?: number) {
            const q = entry(id);
            if (!q) queue = [...queue, { id, label, bytes, fraction: 0 }];
            else q.fraction = 0;
            if (id in failed) {
                const { [id]: _dropped, ...rest } = failed;
                failed = rest;
            }
        },
        fail(id: string, message: string) {
            failed = { ...failed, [id]: message };
        },
        /** Take a dataset off this boot's plan (a translation removed before the loop reached it). */
        drop(id: string) {
            queue = queue.filter((q) => q.id !== id);
        },
    };
}

export const datasetStatus = createDatasetStatusStore();
