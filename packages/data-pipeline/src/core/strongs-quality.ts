/**
 * Semantic checks of a translation's Strong's tagging (issue #562). The
 * structural checks in validate-texts prove the numbers are well formed and
 * sit on real words; these measure whether they are the right numbers. The
 * golden tests apply them to every translation the registry ships as tagged
 * or aligned; this module keeps them pure so a fixture can prove they reject
 * bad tagging.
 */

import { findBook } from '@codex-scriptura/core';

export type TaggedVerse = { osisId: string; text: string; lemmas?: string; align?: string };

/**
 * An English word and the lexicon's numbers for it in one testament. The Old
 * Testament's originals are Hebrew and Aramaic (H) and the New's are Greek
 * (G), so a number from the other lexicon cannot be listed as a right answer.
 */
export type Anchor = { word: string; caseSensitive?: boolean } & (
    | { testament: 'OT'; expected: readonly `H${number}`[] }
    | { testament: 'NT'; expected: readonly `G${number}`[] }
);

const testamentOf = (osisId: string) => findBook(osisId.slice(0, osisId.indexOf('.')))?.testament;

const tokens = (lemmas: string | undefined) => (lemmas ?? '').split(' ').filter(Boolean);

/**
 * Of the verses whose reference lemmas include `strongsId` (and which the
 * translation also has), how many carry it. Catches a foundational lemma
 * the tagging lost or never used.
 */
export function lemmaRecall(verses: TaggedVerse[], reference: Map<string, ReadonlySet<string>>, strongsId: string): { expected: number; carried: number; share: number } {
    let expected = 0;
    let carried = 0;
    for (const v of verses) {
        if (!reference.get(v.osisId)?.has(strongsId)) continue;
        expected++;
        if (tokens(v.lemmas).includes(strongsId)) carried++;
    }
    return { expected, carried, share: expected === 0 ? 0 : carried / expected };
}

/**
 * Share of a testament's verse-level Strong's tokens whose number is below
 * 1000. The commonest words of both languages have small numbers, so a
 * tagging with none at all has lost them.
 */
export function shareBelow1000(verses: TaggedVerse[], testament: 'OT' | 'NT'): { tokens: number; below: number; share: number } {
    let all = 0;
    let below = 0;
    for (const v of verses) {
        if (testamentOf(v.osisId) !== testament) continue;
        for (const t of tokens(v.lemmas)) {
            all++;
            if (Number(t.slice(1).replace(/[A-Z]$/, '')) < 1000) below++;
        }
    }
    return { tokens: all, below, share: all === 0 ? 0 : below / all };
}

/**
 * Of the alignment spans in `testament` whose English contains `word` (whole
 * word; case matters only for a name such as "God", where "god" is a
 * different word), how many carry one of `expected`, the lexicon's numbers
 * for that word. Catches an English word credited to the wrong original.
 */
export function anchorShare(verses: TaggedVerse[], { testament, word, expected, caseSensitive = false }: Anchor): { spans: number; carrying: number; share: number } {
    const right: ReadonlySet<string> = new Set(expected);
    const re = new RegExp(`\\b${word}\\b`, caseSensitive ? '' : 'i');
    let spans = 0;
    let carrying = 0;
    for (const v of verses) {
        if (!v.align || testamentOf(v.osisId) !== testament) continue;
        for (const [start, end, ids] of JSON.parse(v.align) as [number, number, string][]) {
            if (!re.test(v.text.slice(start, end))) continue;
            spans++;
            if (ids.split(' ').some((id) => right.has(id))) carrying++;
        }
    }
    return { spans, carrying, share: spans === 0 ? 0 : carrying / spans };
}

/** Verses whose numbers or alignment name the other testament's language: a Greek number in the Old Testament or a Hebrew one in the New. */
export function wrongLanguage(verses: TaggedVerse[]): string[] {
    return verses
        .filter((v) => {
            const foreign = { OT: 'G', NT: 'H', AP: undefined }[testamentOf(v.osisId) ?? 'AP'];
            if (!foreign) return false;
            const aligned = v.align ? (JSON.parse(v.align) as [number, number, string][]).flatMap(([, , ids]) => tokens(ids)) : [];
            return [...tokens(v.lemmas), ...aligned].some((id) => id.startsWith(foreign));
        })
        .map((v) => v.osisId);
}

/**
 * Of the English words tagged more than once in a verse, how many carry the
 * same numbers every time. A tagging per word type (issue #576) does so
 * without exception, because the number belongs to the word and the verse.
 */
export function uniformRepeats(verses: TaggedVerse[]): { repeated: number; uniform: number; share: number } {
    let repeated = 0;
    let uniform = 0;
    for (const v of verses) {
        const byWord = new Map<string, string[]>();
        for (const [start, end, ids] of v.align ? (JSON.parse(v.align) as [number, number, string][]) : []) {
            const word = v.text.slice(start, end).toLowerCase();
            byWord.set(word, [...(byWord.get(word) ?? []), ids]);
        }
        for (const carried of byWord.values()) {
            if (carried.length < 2) continue;
            repeated++;
            if (new Set(carried).size === 1) uniform++;
        }
    }
    return { repeated, uniform, share: repeated === 0 ? 0 : uniform / repeated };
}

/**
 * Verses of whose numbers the reference verse has fewer than half. A tagging that follows another verse numbering gives a
 * verse the numbers of one beside it (issue #601). Verses the reference has no numbers for are passed over.
 */
export function mostlyForeign(verses: TaggedVerse[], reference: Map<string, ReadonlySet<string>>): string[] {
    return verses.flatMap((v) => {
        const own = reference.get(v.osisId);
        const numbers = tokens(v.lemmas);
        return own?.size && numbers.length > 0 && numbers.filter((id) => own.has(id)).length / numbers.length < 0.5 ? [v.osisId] : [];
    });
}

/** Verse lemmas by reference, for `lemmaRecall` and `mostlyForeign`. */
export function lemmaSets(verses: TaggedVerse[]): Map<string, ReadonlySet<string>> {
    return new Map(verses.map((v) => [v.osisId, new Set(tokens(v.lemmas))]));
}
