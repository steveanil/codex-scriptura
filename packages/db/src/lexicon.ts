import type { LexiconEntry } from '@codex-scriptura/core';
import { db } from './database.js';

/** Look up a Strong's entry by its ID (e.g. "H430"). */
export async function getLexiconEntry(id: string): Promise<LexiconEntry | undefined> {
    return db.lexicon.get(id);
}

const FINAL_FORMS: Record<string, string> = { 'ς': 'σ', 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

/**
 * Lowercase, strip every combining mark and write final letters in their
 * usual form: "agápē" → "agape", "אָהַב" → "אהב", "λόγος" → "λογοσ". A
 * final letter is the same letter, so "λογοσ" still finds λόγος.
 */
function foldDiacritics(s: string): string {
    return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[ςךםןףץ]/g, (c) => FINAL_FORMS[c]);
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
 * Search the lexicon, Hebrew and Greek together. An entry whose Strong's
 * number is the query comes first. Then the entries whose gloss holds the
 * query as a whole word or phrase ("sin" does not match "sincerely"), or
 * whatever `opts.gloss` accepts. Then, only when no gloss matches, entries
 * whose transliteration has a word starting with the query ("agap" finds
 * agápē). Last, entries with a lemma form starting with it ("αγαπ" finds
 * ἀγάπη), whether or not a gloss matched; in both, exact matches lead
 * (see closeness below). Query and fields are folded first:
 * lower case, accents, breathings and vowel points dropped, final letters
 * written as usual.
 *
 * This is a full table scan (~14K rows) - suitable for interactive search with
 * debouncing but not for high-frequency programmatic use.
 */
export async function searchLexicon(query: string, opts: LexiconSearchOptions = {}): Promise<LexiconEntry[]> {
    const q = foldDiacritics(query.trim()).replace(/\s+/g, ' ');
    // Punctuation alone ("(") is not a word to look for
    if (!/[\p{L}\p{N}]/u.test(q)) return [];
    // Lemmas are compared word by word, whatever joins the words: "בית־אל", "בית אל"
    const nonWord = /[^\p{L}\p{N}]+/u;
    const qLemma = q.split(nonWord).filter(Boolean).join(' ');

    const word = escapeRegex(q);
    // A copy without the g/y flags: test() on a global regex resumes from
    // lastIndex and would skip matches on the next entry.
    const callerGloss = opts.gloss && new RegExp(opts.gloss.source, opts.gloss.flags.replace(/[gy]/g, ''));
    const wholeWord = new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'u');
    const glossMatches = callerGloss
        ? (gloss: string) => callerGloss.test(gloss)
        : (gloss: string) => wholeWord.test(foldDiacritics(gloss));
    const wordStart = new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'u');

    // In the transliteration and lemma tiers the whole field equal to the
    // query comes first (or every form of it, as in אָהַב אָהֵב), then one of
    // its words, then a word starting with it: "בית" lists בַּיִת (house)
    // before the fifty names beginning Beth-.
    const closeness = (field: string, words: string[], target: string) =>
        field === target || (words.length > 0 && words.every(w => w === target)) ? 0 : words.includes(target) ? 1 : 2;
    const strongs: LexiconEntry[] = [];
    const glosses: LexiconEntry[] = [];
    const translits: LexiconEntry[][] = [[], [], []];
    const lemmas: LexiconEntry[][] = [[], [], []];
    await db.lexicon.each(entry => {
        if (entry.strongsNumber.toLowerCase() === q) { strongs.push(entry); return; }
        if (glossMatches(entry.gloss)) { glosses.push(entry); return; }
        const translit = foldDiacritics(entry.transliteration).trim();
        if (wordStart.test(translit)) {
            translits[closeness(translit, translit.split(nonWord).filter(Boolean), q)].push(entry);
            return;
        }
        const forms = foldDiacritics(entry.lemma).split(nonWord).filter(Boolean);
        const whole = forms.join(' ');
        if (whole.startsWith(qLemma) || forms.some(form => form.startsWith(qLemma))) lemmas[closeness(whole, forms, qLemma)].push(entry);
    });
    // An English word should not also offer mustard for "sin" (sinapi). A
    // lemma match stays: a few glosses cite a Greek or Hebrew word
    // ("with G2192 (ἔχω)"), and typing that word must still find its entry.
    return [...strongs, ...glosses, ...(glosses.length > 0 ? [] : translits.flat()), ...lemmas.flat()];
}
