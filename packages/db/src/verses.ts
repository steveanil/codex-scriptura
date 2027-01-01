import Dexie from 'dexie';
import type { VerseRecord } from '@codex-scriptura/core';
import { BOOKS, parseOsisId } from '@codex-scriptura/core';
import { db } from './database.js';

// ─── Repository Helpers ───────────────────────────────────

/** Get all verses for a chapter in a given translation. */
export async function getChapter(
    translationId: string,
    book: string,
    chapter: number
): Promise<VerseRecord[]> {
    return db.verses
        .where({ translationId, book, chapter })
        .sortBy('verse');
}

/**
 * Get a single verse by translation and OSIS ID (e.g. "Gen.1.1").
 *
 * Falls back to bridged records: when a source bridges verses
 * (e.g. "Neh.7.15–16" stored as verse 15 with `verseEnd: 16`), a lookup
 * for the second verse of the bridge ("Neh.7.16") resolves to the bridge
 * record instead of returning undefined - cross-references and hover
 * previews targeting bridged verses keep working.
 */
export async function getVerse(
    translationId: string,
    osisId: string
): Promise<VerseRecord | undefined> {
    const direct = await db.verses
        .where({ translationId, osisId })
        .first();
    if (direct) return direct;

    const parsed = parseOsisId(osisId);
    if (!parsed) return undefined;
    const { book, chapter, verse } = parsed;

    const chapterVerses = await getChapter(translationId, book, chapter);
    return chapterVerses.find(
        (v) => v.verseEnd !== undefined && v.verse < verse && verse <= v.verseEnd
    );
}

/**
 * A fresh maximum-key value per call site. `Dexie.maxKey` is a single shared
 * `[[]]` array instance - putting it twice into one compound bound makes the
 * key contain the same object reference twice, which fake-indexeddb's
 * circular-reference detection rejects (real browsers accept it).
 */
function freshMaxKey(): unknown {
    return Array.isArray(Dexie.maxKey) ? [[]] : Dexie.maxKey;
}

/**
 * Get all books that have verses for a translation, in canonical order.
 * Books outside the canonical BOOKS list are never returned.
 *
 * One single-key probe per canonical book on the
 * [translationId+book+chapter] index, all in one read transaction. Asking
 * "does this book have any key" costs about 84 index reads, where walking
 * every chapter key of the translation took about 1.3K cursor steps and
 * was some 35x slower in the browser (issue #525). This runs on every book
 * change, per pane, and once per installed translation in the library.
 */
export async function getBookList(translationId: string): Promise<string[]> {
    const hits = await db.transaction('r', db.verses, () =>
        Promise.all(BOOKS.map((b) =>
            db.verses
                .where('[translationId+book+chapter]')
                .between([translationId, b.osisId, Dexie.minKey], [translationId, b.osisId, freshMaxKey()])
                .limit(1)
                .keys(),
        )),
    );
    return BOOKS.filter((_, i) => hits[i].length > 0).map((b) => b.osisId);
}

/**
 * Last verse number of each chapter of a book in a translation, keyed by
 * chapter. A bridged record counts up to its verseEnd.
 */
export async function getLastVerses(
    translationId: string,
    book: string
): Promise<Record<number, number>> {
    const last: Record<number, number> = {};
    await db.verses
        .where('[translationId+book+chapter]')
        .between([translationId, book, Dexie.minKey], [translationId, book, freshMaxKey()])
        .each((v) => {
            const end = v.verseEnd ?? v.verse;
            if (end > (last[v.chapter] ?? 0)) last[v.chapter] = end;
        });
    return last;
}

/**
 * Get all chapters for a book in a translation, read out of the verse ids:
 * one question, where a walk over the index keys asks again for every
 * chapter. While a dataset is being written each question waits its turn,
 * and the reader opens its text only after the last.
 */
export async function getChapterList(
    translationId: string,
    book: string
): Promise<number[]> {
    const ids = await db.verses
        .where('[translationId+book+chapter]')
        .between(
            [translationId, book, Dexie.minKey],
            [translationId, book, freshMaxKey()],
        )
        .primaryKeys();

    // "KJV.John.3.16"
    return [...new Set(ids.map((id) => Number(id.split('.')[2])))].sort((a, b) => a - b);
}
