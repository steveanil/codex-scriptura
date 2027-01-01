/**
 * Hebrew-Bible verse numbers in the canonical numbering (decision D18).
 *
 * Hebrew Bibles - the BHS, and the Westminster Leningrad Codex morphhb
 * prints - number about 2,000 verses differently from the English numbering
 * every dataset here is keyed by: a Psalm's title is often its verse 1, and
 * Joel 3:1 is Joel 2:28. morphhb's VerseMap.xml catalogs them. This module
 * is the one place that reads it, and the scheme #435 calls `bhs`; other
 * numberings get a module like it, not a second table for this one.
 *
 * A reference has one canonical verse, several where the Hebrew verse runs
 * over an English boundary, or none where the Hebrew numbers a Psalm title
 * and English Bibles do not. The caller decides what to do with several or
 * none; nothing is picked here.
 */

/** Strip a sub-verse marker: "Ps.13.6!a" -> "Ps.13.6". */
export function stripMarker(ref: string): string {
    return ref.replace(/!\w+$/, '');
}

export type VerseMapData = {
    /** Marker-stripped WLC ref -> ordered unique KJV target refs. */
    wholeVerse: Map<string, string[]>;
    /**
     * WLC refs whose FIRST part belongs to the previous English verse
     * (VerseMap entries with a "!a" marker on the WLC side, e.g.
     * "1Kgs.18.34!a" -> "1Kgs.18.33!b") mapped to that target. A WLC-side
     * "!b" entry means the opposite - the first part stays at its own
     * number - so identity is the default for pre-note tokens.
     */
    preNoteHome: Map<string, string>;
    /**
     * WLC refs of which VerseMap maps only one part ("Isa.63.19!b" ->
     * "Isa.64.1"): the other part keeps the verse's own number.
     */
    partlyOwn: Set<string>;
    /** Every KJV ref claimed as a target by an explicit mapping. */
    claimed: Set<string>;
    /**
     * WLC refs that are Psalm title verses DESPITE having an explicit
     * VerseMap entry (issue #176). For two-verse Hebrew superscriptions
     * (Ps 51/52/54/60), morphhb maps the second title verse onto English
     * verse 1 ("Ps.51.2" -> "Ps.51.1") because that is where KJV
     * versification files the title - but English bibles keep the title
     * outside the verse text, so its words must be dropped, not mapped.
     * Detected structurally: a Ps.N.1/N.2 ref whose KJV target is also
     * claimed by a later WLC verse (the actual content verse).
     */
    titleVerses: Set<string>;
};

/** Parse morphhb's VerseMap.xml (the WLC <-> KJV versification catalog). */
export function parseVerseMap(xml: string): VerseMapData {
    const wholeVerse = new Map<string, string[]>();
    const preNoteHome = new Map<string, string>();
    const partlyOwn = new Set<string>();
    const claimed = new Set<string>();
    const claimants = new Map<string, string[]>();
    const markers = new Map<string, Set<string>>();

    for (const m of xml.matchAll(/<verse wlc="([^"]+)" kjv="([^"]+)"/g)) {
        const wlc = stripMarker(m[1]);
        const kjv = stripMarker(m[2]);
        const targets = wholeVerse.get(wlc) ?? [];
        if (!targets.includes(kjv)) targets.push(kjv);
        wholeVerse.set(wlc, targets);
        claimed.add(kjv);
        if (m[1].endsWith('!a')) preNoteHome.set(wlc, kjv);
        markers.set(wlc, (markers.get(wlc) ?? new Set()).add(m[1].slice(wlc.length)));
        const sharers = claimants.get(kjv) ?? [];
        if (!sharers.includes(wlc)) sharers.push(wlc);
        claimants.set(kjv, sharers);
    }
    for (const [wlc, parts] of markers) {
        if (parts.size === 1 && !parts.has('')) partlyOwn.add(wlc);
    }

    const titleVerses = new Set<string>();
    const verseNum = (ref: string) => Number(ref.slice(ref.lastIndexOf('.') + 1));
    for (const sharers of claimants.values()) {
        if (sharers.length < 2) continue;
        const content = Math.max(...sharers.map(verseNum));
        for (const wlc of sharers) {
            if (verseNum(wlc) < content && /^Ps\.\d+\.[12]$/.test(wlc)) {
                titleVerses.add(wlc);
            }
        }
    }
    return { wholeVerse, preNoteHome, partlyOwn, claimed, titleVerses };
}

/**
 * The canonical verses a whole Hebrew-numbered verse stands for, in order.
 *
 * Title verses are ruled out BEFORE the explicit lookup: the second verse of
 * a two-verse title is explicitly mapped onto English verse 1, and following
 * that mapping is exactly the issue #176 leak (Nathan and Bathsheba tagged
 * onto "Have mercy on me, God"). Then the explicit targets when listed;
 * otherwise the verse's own number - EXCEPT an unlisted Ps.N.1 or Ps.N.2
 * whose number an explicit mapping claims. Those are the separately numbered
 * Hebrew title verses (Ps.3.1; the first verse of two-verse titles).
 */
export function bhsToCanonical(osisId: string, map: VerseMapData): string[] {
    if (map.titleVerses.has(osisId)) return [];
    const targets = map.wholeVerse.get(osisId);
    if (!targets) return map.claimed.has(osisId) && /^Ps\.\d+\.[12]$/.test(osisId) ? [] : [osisId];
    if (!map.partlyOwn.has(osisId)) return targets;
    // A first part ("!a") goes back to an earlier verse, a second part on to a later one
    return map.preNoteHome.has(osisId) ? [...targets, osisId] : [osisId, ...targets];
}
