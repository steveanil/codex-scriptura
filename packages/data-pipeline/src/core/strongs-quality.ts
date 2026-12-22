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
export function anchorShare(verses: TaggedVerse[], testament: 'OT' | 'NT', word: string, expected: ReadonlySet<string>, caseSensitive = false): { spans: number; carrying: number; share: number } {
    const re = new RegExp(`\\b${word}\\b`, caseSensitive ? '' : 'i');
    let spans = 0;
    let carrying = 0;
    for (const v of verses) {
        if (!v.align || testamentOf(v.osisId) !== testament) continue;
        for (const [start, end, ids] of JSON.parse(v.align) as [number, number, string][]) {
            if (!re.test(v.text.slice(start, end))) continue;
            spans++;
            if (ids.split(' ').some((id) => expected.has(id))) carrying++;
        }
    }
    return { spans, carrying, share: spans === 0 ? 0 : carrying / spans };
}

/** Verse lemmas by reference, for `lemmaRecall`. */
export function lemmaSets(verses: TaggedVerse[]): Map<string, ReadonlySet<string>> {
    return new Map(verses.map((v) => [v.osisId, new Set(tokens(v.lemmas))]));
}
