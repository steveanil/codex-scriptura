import type { LexiconEntry } from '@codex-scriptura/core';
import { db } from './database.js';

/** Look up a Strong's entry by its ID (e.g. "H430"). */
export async function getLexiconEntry(id: string): Promise<LexiconEntry | undefined> {
    return db.lexicon.get(id);
}

/** Lowercase and strip every combining mark: "agápē" → "agape", "אָהַב" → "אהב". */
function foldDiacritics(s: string): string {
    return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface LexiconSearchOptions {
    /**
     * Replaces the default whole-word gloss test; tested against the gloss as
     * stored. Word Study passes its verse-text pattern so the gloss accepts
     * the same word family the text search does.
     */
    gloss?: RegExp;
}

/**
 * Search the lexicon, Hebrew and Greek together. An entry matches, and is
 * ranked in this order, when the query is:
 *   1. its Strong's number (exact);
 *   2. a whole word or phrase of its gloss ("sin" does not match "sincerely"),
 *      or whatever `opts.gloss` accepts;
 *   3. the start of a word of its transliteration ("agap" finds agápē);
 *   4. the start of one of its lemma's forms ("αγαπ" finds ἀγάπη).
 * Query and fields are folded first: lower case, accents, breathings and
 * vowel points dropped.
 *
 * This is a full table scan (~14K rows) - suitable for interactive search with
 * debouncing but not for high-frequency programmatic use.
 */
export async function searchLexicon(query: string, opts: LexiconSearchOptions = {}): Promise<LexiconEntry[]> {
    const q = foldDiacritics(query.trim());
    if (!q) return [];

    const word = escapeRegex(q);
    // A copy without the g/y flags: test() on a global regex resumes from
    // lastIndex and would skip matches on the next entry.
    const callerGloss = opts.gloss && new RegExp(opts.gloss.source, opts.gloss.flags.replace(/[gy]/g, ''));
    const wholeWord = new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'u');
    const glossMatches = callerGloss
        ? (gloss: string) => callerGloss.test(gloss)
        : (gloss: string) => wholeWord.test(foldDiacritics(gloss));
    const wordStart = new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'u');

    const ranked: LexiconEntry[][] = [[], [], [], []];
    await db.lexicon.each(entry => {
        if (entry.strongsNumber.toLowerCase() === q) ranked[0].push(entry);
        else if (glossMatches(entry.gloss)) ranked[1].push(entry);
        else if (wordStart.test(foldDiacritics(entry.transliteration))) ranked[2].push(entry);
        else if (foldDiacritics(entry.lemma).split(/\s+/).some(form => form.startsWith(q))) ranked[3].push(entry);
    });
    return ranked.flat();
}
