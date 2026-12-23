/**
 * What search says when some of the selected translations cannot answer a
 * Strong's number or group a word by its original (issue #562). Every
 * translation left out is named with its reason: withdrawn numbers are
 * said to be withdrawn, a text that never had them is said to have none.
 * One that answers with a limit (issue #576) has the limit said, and is
 * counted in verses where its tagging cannot count occurrences.
 */
import { countsOccurrences, onlyFunctionWords } from '@codex-scriptura/core';
import type { ConcordanceSearchResult, LemmaGroup, Translation } from '@codex-scriptura/core';

export type Capabilities = Pick<Translation, 'id' | 'strongs' | 'aligned' | 'strongsTagging' | 'strongsWithdrawn'>;

/** "KJV", "KJV and WEB", "KJV, WEB and DBY". */
export function listIds(ids: string[], last = 'and'): string {
    if (ids.length <= 1) return ids.join('');
    return `${ids.slice(0, -1).join(', ')} ${last} ${ids[ids.length - 1]}`;
}

const ids = (ts: Capabilities[]) => ts.map((t) => t.id);
const some = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const perWordType = (ts: Capabilities[]) => ids(ts.filter((t) => t.strongs && t.strongsTagging === 'word-type'));

/** Whether the translation can group this English word or phrase by the originals behind it. */
export function groupsByOriginal(t: Capabilities, query: string): boolean {
    return !!t.aligned && !(t.strongsTagging === 'word-type' && onlyFunctionWords(query));
}

function strongsReasons(left: Capabilities[]): string[] {
    const withdrawn = ids(left.filter((t) => t.strongsWithdrawn));
    const none = ids(left.filter((t) => !t.strongsWithdrawn));
    return [
        withdrawn.length > 0 ? `Strong's numbers for ${listIds(withdrawn)} are withdrawn because they were found unreliable.` : '',
        none.length > 0 ? `${listIds(none)} ${none.length === 1 ? 'has' : 'have'} no Strong's numbers.` : '',
    ].filter(Boolean);
}

function alignmentReasons(left: Capabilities[], query: string): string[] {
    const withdrawn = ids(left.filter((t) => t.strongsWithdrawn));
    const none = ids(left.filter((t) => !t.strongsWithdrawn && !t.aligned));
    const limited = ids(left.filter((t) => t.aligned));
    return [
        withdrawn.length > 0 ? `Word-level Strong's tags for ${listIds(withdrawn)} are withdrawn because they were found unreliable.` : '',
        none.length > 0 ? `${listIds(none)} ${none.length === 1 ? "isn't" : "aren't"} word-aligned.` : '',
        limited.length > 0 ? `The Strong's numbers in ${listIds(limited)} can't show the original behind ${/\s/.test(query.trim()) ? 'small words' : 'a small word'} like "${query.trim()}".` : '',
    ].filter(Boolean);
}

/**
 * A Strong's-number search. `searched` is what actually answers: the tagged
 * part of the selection, or every installed tagged translation when the
 * selection has none (`fellBack`). `downloadable` names tagged translations
 * in the catalog, for a profile that has none installed.
 */
export function strongsSearchNote(selected: Capabilities[], searched: string[], fellBack: boolean, downloadable: string[] = []): string | null {
    const left = selected.filter((t) => !t.strongs);
    if (left.length === 0) return null;
    const reasons = strongsReasons(left);
    if (searched.length === 0) {
        reasons.push('None of your installed translations has Strong\'s numbers.');
        if (downloadable.length > 0) reasons.push(`Download ${listIds(downloadable, 'or')} in Settings > Library to search by Strong's number.`);
    } else {
        reasons.push(fellBack ? `Showing ${listIds(searched)} instead.` : `Showing ${listIds(searched)} only.`);
    }
    return reasons.join(' ');
}

/**
 * The limits of the translations that did answer a Strong's number. It
 * must not promise every verse: the tagging leaves some words out.
 */
export function strongsLimitNote(searched: Capabilities[]): string | null {
    const limited = perWordType(searched);
    if (limited.length === 0) return null;
    const [give, their] = limited.length === 1 ? ['gives', 'its'] : ['give', 'their'];
    return `${listIds(limited)} ${give} each English word one Strong's number per verse, so ${their} matching verses are counted, not occurrences. ` +
        'Small words like "the" are not marked, and some verses are missing, for example where a word is written with a hyphen.';
}

function countOf(results: ConcordanceSearchResult[], t?: Capabilities): string {
    const verses = some(results.length, 'verse');
    if (!countsOccurrences(t?.strongsTagging)) return verses;
    return `${some(results.reduce((sum, r) => sum + (r.hitCount ?? 0), 0), 'occurrence')} in ${verses}`;
}

/** The count above the results of a Strong's number: per translation when one of them can only count verses. */
export function strongsCountLine(results: ConcordanceSearchResult[], searched: Capabilities[]): string {
    if (searched.every((t) => countsOccurrences(t.strongsTagging))) return countOf(results);
    if (searched.length === 1) return countOf(results, searched[0]);
    return searched.map((t) => `${t.id}: ${countOf(results.filter((r) => r.verse.translationId === t.id), t)}`).join(' · ');
}

/** The count on a lemma group's header, per translation when one of them can only count verses: "KJV 2375× · DBY 1757 verses". */
export function groupCountLabel(group: LemmaGroup, grouped: Capabilities[]): string {
    if (grouped.every((t) => countsOccurrences(t.strongsTagging))) return `${group.hitCount}×`;
    return grouped.flatMap((t) => {
        const own = group.results.filter((r) => r.verse.translationId === t.id);
        if (own.length === 0) return [];
        const count = countsOccurrences(t.strongsTagging) ? `${own.reduce((sum, r) => sum + (r.hitCount ?? 0), 0)}×` : some(own.length, 'verse');
        return [grouped.length > 1 ? `${t.id} ${count}` : count];
    }).join(' · ');
}

/**
 * A Word Study of an English word. `grouped` are the selected translations
 * the lemma groups come from (none means a plain list); `alignedInstalled`
 * are the installed ones that could group it. `query` is the word itself.
 */
export function wordStudyNote(selected: Capabilities[], grouped: string[], alignedInstalled: string[], query = ''): string | null {
    const left = selected.filter((t) => !groupsByOriginal(t, query));
    const limited = perWordType(selected).filter((id) => grouped.includes(id));
    const limits = limited.length > 0 ? [`${listIds(limited)} ${limited.length === 1 ? 'gives' : 'give'} a word one number per verse, so ${limited.length === 1 ? 'its' : 'their'} groups are counted in verses.`] : [];
    if (left.length === 0) return limits[0] ?? null;
    const reasons = [...alignmentReasons(left, query), ...limits];
    if (grouped.length > 0) {
        reasons.push(`Groups and counts come from ${listIds(grouped)} only.`);
    } else if (alignedInstalled.length > 0 && !onlyFunctionWords(query)) {
        // Not offered for a small word: a per-word tagging puts it on its phrase ("the LORD"), not on an original of its own
        reasons.push(`This is a plain list. Add ${listIds(alignedInstalled, 'or')} to group occurrences by original word.`);
    } else if (alignedInstalled.length > 0 || left.some((t) => t.strongsWithdrawn || t.aligned)) {
        reasons.push('This is a plain list.');
    } else {
        return null;
    }
    return reasons.join(' ');
}

/**
 * Full Text answers a Strong's number only from translations that carry
 * them. `installedTagged` are the installed ones that do, to point to when
 * none of the selection does.
 */
export function fullTextStrongsNote(selected: Capabilities[], strongsId: string, installedTagged: string[]): string | null {
    const left = selected.filter((t) => !t.strongs);
    if (left.length === 0) return null;
    const searched = ids(selected.filter((t) => t.strongs));
    const reasons = strongsReasons(left);
    if (searched.length > 0) reasons.push(`${strongsId} is matched in ${listIds(searched)} only.`);
    else if (installedTagged.length > 0) reasons.push(`${strongsId} matches nothing here. Select ${listIds(installedTagged, 'or')} to search for it.`);
    else reasons.push('None of your installed translations has Strong\'s numbers. Download one that has them in Settings > Library to search by Strong\'s number.');
    return reasons.join(' ');
}
