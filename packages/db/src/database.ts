import Dexie, { type EntityTable, type Table } from 'dexie';
import type { VerseRecord, Translation, Annotation, Tag, UserPreferences, SavedSearch, Person, Place, BibleEvent, DictionaryEntry, CrossReference, LexiconEntry, Topic, SearchIndexCache, Relationship, InstalledDataset, AggregateRecord, StrongsPostingRecord, ResourceDescriptor, CommentaryEntry } from '@codex-scriptura/core';
import { defineSchema } from './schema.js';

// ─── Database Definition ───────────────────────────────────

/**
 * Generic key-value record for app-level state that is not part of
 * `UserPreferences` (nav history, split-pane layout, …). Kept separate so
 * the typed `settings` table holds exactly one record shape and a future
 * "export all user data" pass can enumerate both tables cleanly.
 */
export type KvRecord = { id: string; value: unknown };

export class CodexDB extends Dexie {
    verses!: EntityTable<VerseRecord, 'id'>;
    translations!: EntityTable<Translation, 'id'>;
    annotations!: EntityTable<Annotation, 'id'>;
    tags!: EntityTable<Tag, 'id'>;
    settings!: EntityTable<UserPreferences, 'id'>;
    savedSearches!: EntityTable<SavedSearch, 'id'>;
    persons!: EntityTable<Person, 'id'>;
    places!: EntityTable<Place, 'id'>;
    events!: EntityTable<BibleEvent, 'id'>;
    dictionary!: EntityTable<DictionaryEntry, 'id'>;
    crossReferences!: EntityTable<CrossReference, 'id'>;
    searchIndexes!: EntityTable<SearchIndexCache, 'id'>;
    relationships!: EntityTable<Relationship, 'id'>;
    lexicon!: EntityTable<LexiconEntry, 'id'>;
    topics!: EntityTable<Topic, 'id'>;
    kv!: EntityTable<KvRecord, 'id'>;
    datasets!: EntityTable<InstalledDataset, 'id'>;
    aggregates!: EntityTable<AggregateRecord, 'id'>;
    strongsPostings!: Table<StrongsPostingRecord, [string, string]>;
    resources!: EntityTable<ResourceDescriptor, 'id'>;
    commentaryEntries!: Table<CommentaryEntry, [string, string]>;

    constructor() {
        super('codex-scriptura');
        defineSchema(this);
    }
}

/** The one authoritative instance. Domain modules import this; nothing else constructs a CodexDB. */
export const db = new CodexDB();

let ending = false;
db.use({
    stack: 'dbcore',
    name: 'endWithTheWrite',
    // Below Dexie's own, so that they hear of a refusal and take the record off the page again
    level: -2,
    create: (core) => ({
        ...core,
        table: (name) => {
            const table = core.table(name);
            return {
                ...table,
                mutate: (req) => {
                    // Only the first write is ours. Before our call returns Dexie also runs what else is due, and
                    // that can be the first step of a dataset's transaction, which must not end here
                    const ours = ending;
                    ending = false;
                    const done = table.mutate(req);
                    const tx = req.trans as unknown as IDBTransaction;
                    if (!ours || !tx.commit) return done;
                    tx.commit();
                    // On a full disk Chrome refuses such a transaction while it still waits for its turn. It then
                    // tells only the transaction, never the write, and the save would neither succeed nor fail
                    return new Dexie.Promise((resolve, reject) => {
                        done.then(resolve, reject);
                        tx.addEventListener('abort', () => reject(tx.error ?? new DOMException('The save was refused', 'AbortError')));
                    });
                },
            };
        },
    }),
});

/**
 * One write of the reader's own, whose transaction is told to end together
 * with it. Without that the browser first answers the page and then waits
 * for the page to end the transaction, and while a dataset is being written
 * that answer and that end each queue for up to a second or more. Two
 * unfinished writes at the moment Chrome is killed cost the whole database,
 * so the time in between is worth closing. It stays a write without a
 * transaction of ours around it: only for those does Dexie tell the live
 * queries at once, and a highlight is drawn when it is given. Inside a
 * transaction of the caller's it is an ordinary write: only the caller knows
 * when that ends.
 */
export async function writeAndEnd<T>(write: () => PromiseLike<T>): Promise<T> {
    // Not open yet: Dexie makes the write later, as an ordinary one
    if (Dexie.currentTransaction || !db.isOpen()) return write();
    ending = true;
    try {
        // Not awaited in here: the write is issued before this returns
        return write();
    } finally {
        ending = false;
    }
}
