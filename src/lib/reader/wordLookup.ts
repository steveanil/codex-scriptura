/**
 * What a double-clicked word in the reader opens: someone, somewhere or
 * something in the chapter's enrichment first, then an Easton's entry,
 * then nothing.
 */
import type { Person, Place, BibleEvent, DictionaryEntry } from '@codex-scriptura/core';

export type ChapterEnrichment = { persons: Person[]; places: Place[]; events: BibleEvent[] };

export type WordLookupResult =
    | { kind: 'person'; entity: Person }
    | { kind: 'place'; entity: Place }
    | { kind: 'event'; entity: BibleEvent }
    /** `key` is the word reduced to lowercase letters, for the rail tab id. */
    | { kind: 'dictionary'; key: string; entry: DictionaryEntry }
    | { kind: 'none'; key: string };

// Small words that occur in multi-word names ("Covenant with Abraham",
// "Valley of the Son of Hinnom"). On their own they say nothing about which
// name was meant.
const FUNCTION_WORDS = new Set([
    'a', 'all', 'am', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'his', 'in', 'into',
    'is', 'of', 'on', 'out', 'the', 'this', 'to', 'up', 'upon', 'with',
]);

function letters(word: string): string {
    return word.toLowerCase().replace(/[^a-z]/g, '');
}

/** Lowercase letters only, after removing a possessive ending ("Isaac's", "Moses'"). */
export function normalizeWord(word: string): string {
    return letters(word.replace(/['’]s?$/i, ''));
}

/**
 * Dictionary stems to try when the word itself is not a headword. Only
 * endings that are inflections in the text are cut, so `water`, `mention`
 * and `mother` keep their endings.
 */
export function stems(word: string): string[] {
    const out: string[] = [];
    const add = (stem: string) => {
        if (stem.length >= 3 && stem !== word && !out.includes(stem)) out.push(stem);
    };

    if (word.endsWith('ness') || word.endsWith('ment')) {
        add(word.slice(0, -4));
    } else if (word.endsWith('ing') || word.endsWith('ed')) {
        const ing = word.endsWith('ing');
        const base = word.slice(0, ing ? -3 : -2);
        // "hated" is hate + d: a one-syllable base ending in vowel + consonant
        // would have doubled that consonant ("hatted"), so `hat` is not the base.
        if (!/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(base)) add(base);
        // "-ed" after a silent e is just "d" (dyed, loved); "-ing" drops the e
        // (hoping), but "being" and "dying" are not bee and dye.
        if (!ing || base.length >= 3) add(base + 'e');
        // Undo the doubling of "stopped" and "sinning", but not of "earring",
        // nor of "pulled", whose base ends in ll.
        if (/(^|[^aeiou])[aeiou]([^aeiouwxylsfz])\2$/.test(base)) add(base.slice(0, -1));
    } else if (word.endsWith('ies')) {
        add(word.slice(0, -3) + 'y');
        add(word.slice(0, -1));
    } else if (/(ss|x|z|ch|sh)es$/.test(word)) {
        add(word.slice(0, -2));
        add(word.slice(0, -1));
    } else if (/[^su]s$/.test(word)) {
        add(word.slice(0, -1));
    }
    return out;
}

/**
 * The whole word around a selection of `text[start, end)`, grown over letters,
 * apostrophes and the joiners inside names (hyphen-minus, en dash), so a
 * double-click on "Beth" in "Beth–el" can look up Bethel. An em dash stays a
 * boundary: other translations put it between clauses.
 */
export function tokenAround(text: string, start: number, end: number): string {
    const inWord = /[\p{L}'\u2019\-\u2013]/u;
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    while (start > 0 && inWord.test(text[start - 1])) start--;
    while (end < text.length && inWord.test(text[end])) end++;
    return text.slice(start, end).replace(/^[\-\u2013]+|[\-\u2013]+$/g, '');
}

type Named = { name: string };

/**
 * The whole name, and its words when it has several, without the "(son of
 * Shem)" style qualifier. Hyphens split words too: the text writes
 * "Kadesh–barnea" and a double-click selects only "Kadesh".
 */
function nameKeys(name: string): { whole: string; words: string[] } {
    const base = name.replace(/\s*\(.*\)\s*$/, '');
    const parts = base.split(/[\s\-\u2013\u2014]+/).map(normalizeWord).filter(Boolean);
    return {
        whole: normalizeWord(base),
        words: parts.length > 1 ? parts.filter(w => !FUNCTION_WORDS.has(w)) : [],
    };
}

/**
 * `token` is the dash-joined word the selection sits in (see `tokenAround`).
 * When it is longer than the selection it is tried first, as a whole name and
 * as a dictionary term.
 *
 * Returns null when the selection itself has fewer than two letters, whatever
 * the token: a verse number, punctuation, the dash of a joined name or a lone "I"
 * or "O" is not worth opening anything for.
 */
export async function resolveWord(
    word: string,
    enrichment: ChapterEnrichment | null,
    lookupDictionary: (term: string) => Promise<DictionaryEntry | undefined>,
    token?: string,
): Promise<WordLookupResult | null> {
    const exact = letters(word);
    const forms = [...new Set([exact, normalizeWord(word)])].filter(f => f.length >= 2);
    if (forms.length === 0) return null;
    const tokenExact = token ? letters(token) : exact;
    const tokenForms = tokenExact === exact || !token
        ? []
        : [...new Set([tokenExact, normalizeWord(token)])].filter(f => f.length >= 2 && !forms.includes(f));

    if (enrichment) {
        // The text capitalises the proper-noun part of a longer name ("Spirit",
        // "Sinai") but not its common words ("an evil spirit", "the Red sea",
        // "the holy place"), so a word of a longer name only counts when it is
        // capitalised where it was clicked.
        const capitalised = /^[^a-z]*[A-Z]/.test(word);
        const kinds = [
            ['person', enrichment.persons],
            ['place', enrichment.places],
            ['event', enrichment.events],
        ] as const;
        // A whole name anywhere in the chapter beats a word of a longer name,
        // so "Sheba" opens Sheba before "Queen of Sheba".
        for (const pass of ['token', 'whole', 'words'] as const) {
            if (pass === 'words' && !capitalised) break;
            for (const [kind, list] of kinds) {
                const hit = (list as Named[]).find(n => {
                    const keys = nameKeys(n.name);
                    if (pass === 'token') return tokenForms.includes(keys.whole);
                    return pass === 'whole'
                        ? forms.includes(keys.whole)
                        : keys.words.some(w => forms.includes(w));
                });
                if (hit) return { kind, entity: hit } as WordLookupResult;
            }
        }
    }

    const terms = [...new Set([...tokenForms, ...forms, ...forms.flatMap(stems)])];
    for (const term of terms) {
        const entry = await lookupDictionary(term);
        // Keyed by what was found, so "Beth" in Beth-el and in Beth-lehem are two tabs
        if (entry) return { kind: 'dictionary', key: tokenForms.includes(term) ? tokenExact : exact, entry };
    }
    return { kind: 'none', key: exact };
}

/** The payload of a rail tab opened by a word lookup. */
export type WordLookupPayload = { word: string; dictEntry?: DictionaryEntry; type: 'dictionary' | 'fallback' };

export type WordLookupTab = {
    id: string;
    kind: 'lookup';
    title: string;
    qualifier: string;
    payload: WordLookupPayload;
};

/**
 * What a double-click on `word` (inside `token`) opens: an entity through
 * `openEntity`, otherwise a lookup tab through `showTab`. Nothing at all when
 * `resolveWord` finds the selection not worth looking up.
 */
export async function openWordLookup(
    word: string,
    token: string | undefined,
    enrichment: ChapterEnrichment | null,
    lookupDictionary: (term: string) => Promise<DictionaryEntry | undefined>,
    openEntity: (kind: 'person' | 'place' | 'event', entity: Person | Place | BibleEvent) => unknown,
    showTab: (tab: WordLookupTab) => unknown,
): Promise<void> {
    const found = await resolveWord(word, enrichment, lookupDictionary, token);
    if (!found) return;
    if (found.kind === 'person' || found.kind === 'place' || found.kind === 'event') {
        openEntity(found.kind, found.entity);
    } else if (found.kind === 'dictionary') {
        showTab({ id: `lookup:${found.key}`, kind: 'lookup', title: word, qualifier: "Easton's", payload: { word, dictEntry: found.entry, type: 'dictionary' } });
    } else {
        showTab({ id: `lookup:${found.key}`, kind: 'lookup', title: word, qualifier: 'No entry', payload: { word, type: 'fallback' } });
    }
}
