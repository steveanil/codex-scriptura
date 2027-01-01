import Dexie, { RangeSet, rangesOverlap } from 'dexie';
import { db } from './database.js';

// ─── What the reader made ─────────────────────────────────

/** The tables that hold it. Of `kv` only single records are the reader's. */
export const READER_TABLES = [db.annotations, db.tags, db.savedSearches, db.settings, db.kv];

/**
 * Calls back after every stored change of it, made in this tab or another
 * one, and says whether only the settings changed: a page turn does that.
 * `kvIds` are the reader's records in `kv`.
 */
export function onReaderDataChanged(kvIds: string[], changed: (onlySettings: boolean) => void): () => void {
    const part = (table: { name: string }) => `idb://${db.name}/${table.name}/`;
    const made = [db.annotations, db.tags, db.savedSearches].map(part);
    const ids = new RangeSet().addKeys(kvIds);
    const listen = (parts: Record<string, Parameters<typeof rangesOverlap>[0]>) => {
        const kv = parts[part(db.kv)];
        // `all`: this page was away in the browser's back and forward cache and heard nothing meanwhile
        if ('all' in parts || made.some((p) => p in parts) || (kv && rangesOverlap(kv, ids))) changed(false);
        else if (part(db.settings) in parts) changed(true);
    };
    Dexie.on.storagemutated.subscribe(listen);
    return () => Dexie.on.storagemutated.unsubscribe(listen);
}
