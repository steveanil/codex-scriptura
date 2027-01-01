import Dexie, { RangeSet, rangesOverlap } from 'dexie';
import { db } from './database.js';

// ─── What the reader made ─────────────────────────────────

/** The tables that hold it. Of `kv` only single records are the reader's. */
export const READER_TABLES = [db.annotations, db.tags, db.savedSearches, db.settings, db.kv];

/** Calls back after every stored change of it, made in this tab or another one. `kvIds` are the reader's records in `kv`. */
export function onReaderDataChanged(kvIds: string[], changed: () => void): () => void {
    const part = (table: string) => `idb://${db.name}/${table}/`;
    const whole = READER_TABLES.filter((t) => t !== (db.kv as unknown)).map((t) => part(t.name));
    const ids = new RangeSet().addKeys(kvIds);
    const listen = (parts: Record<string, Parameters<typeof rangesOverlap>[0]>) => {
        // `all`: this page was away in the browser's back and forward cache and heard nothing meanwhile
        if ('all' in parts || whole.some((p) => p in parts) || (part('kv') in parts && rangesOverlap(parts[part('kv')], ids))) changed();
    };
    Dexie.on.storagemutated.subscribe(listen);
    return () => Dexie.on.storagemutated.unsubscribe(listen);
}
