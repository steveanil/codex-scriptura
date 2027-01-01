/**
 * How far a translation's Strong's tagging reaches, number by number, against the verses the original texts have the
 * number in (issue #599). The KJV tags kol ("all", H3605) in 24 verses of 4,241, and a search that calls that "26
 * occurrences" tells the reader something false about the Hebrew. Where a tagging falls this far short, the posting
 * carries the original's count and the search says both.
 *
 * Measured 2026-12-23 and 2026-12-31 on the KJV and the DBY. A number is left without a reference when
 * - fewer than MIN_MISSING verses are missing: differences of text and of versification are of that size;
 * - MIN_SHARE of the original's verses or more are found. In the KJV 70 numbers lie below, nearly all particles and
 *   pronouns, the highest at 55%, and what lies above begins at 67%;
 * - the translation has the word under another number ("Hezekiah" H3169 for H2396, "ate" G2068 for G5315): one number
 *   that the original lacks there stands in enough of the missing verses to bring the count up to MIN_SHARE, and half of
 *   that number's own surplus is in them. In the KJV the two together reach 85% or more, 16 times. One that explains
 *   less does not excuse the rest: the DBY has "thou" and "you" (G4771) in 40 verses of 2,039, with G5210 in 48%;
 * - the original texts never have it: there is nothing to compare with.
 *
 * What is weighed is the count a reader sees, all verses with the number, so the two figures always bear the "only".
 */
export const MIN_SHARE = 2 / 3;
export const MIN_MISSING = 3;

type TaggedVerse = { osisId: string; lemmas?: string };

const numbersOf = (v: TaggedVerse) => new Set((v.lemmas ?? '').split(' ').filter(Boolean));

export type Shortfall = {
    strongsId: string;
    /** Verses the original texts have the number in, over the whole Bible. */
    inOriginal: number;
    /** Verses the translation has the number in, and how many of the original's verses it holds. */
    verses: number;
    held: number;
    /** The number the translation uses instead, when that explains the gap. */
    insteadOf?: string;
};

/** Every number a translation finds in too few of the original's verses, those explained by another number included. */
export function shortfalls(verses: TaggedVerse[], original: TaggedVerse[]): Shortfall[] {
    const own = new Map(verses.map((v) => [v.osisId, numbersOf(v)]));
    const source = new Map(original.map((v) => [v.osisId, numbersOf(v)]));
    const verseCount = new Map<string, number>();
    const surplus = new Map<string, number>();
    const add = (counts: Map<string, number>, id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
    for (const [osisId, numbers] of own) {
        const there = source.get(osisId);
        for (const id of numbers) {
            add(verseCount, id);
            if (there && !there.has(id)) add(surplus, id);
        }
    }
    const inOriginal = new Map<string, string[]>();
    for (const [osisId, numbers] of source) {
        for (const id of numbers) {
            const list = inOriginal.get(id);
            if (list) list.push(osisId);
            else inOriginal.set(id, [osisId]);
        }
    }

    const short: Shortfall[] = [];
    for (const [strongsId, all] of inOriginal) {
        const held = all.filter((osisId) => own.has(osisId));
        const missing = held.filter((osisId) => !own.get(osisId)!.has(strongsId));
        const count = verseCount.get(strongsId) ?? 0;
        if (missing.length < MIN_MISSING || count / held.length >= MIN_SHARE) continue;
        const instead = new Map<string, number>();
        for (const osisId of missing) {
            const there = source.get(osisId)!;
            for (const id of own.get(osisId)!) if (!there.has(id)) add(instead, id);
        }
        const [insteadOf] = [...instead]
            .filter(([id, n]) => n >= MIN_MISSING && (count + n) / held.length >= MIN_SHARE && n / surplus.get(id)! >= 0.5)
            .sort((a, b) => b[1] - a[1])[0] ?? [];
        short.push({ strongsId, inOriginal: all.length, verses: count, held: held.length, ...(insteadOf ? { insteadOf } : {}) });
    }
    return short;
}
