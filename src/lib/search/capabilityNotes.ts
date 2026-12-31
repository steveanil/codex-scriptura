/**
 * What search says when some of the selected translations cannot answer a
 * Strong's number or group a word by its original (issue #562). Every
 * translation left out is named with its reason: withdrawn numbers are
 * said to be withdrawn, a text that never had them is said to have none.
 * One that answers with a limit (issue #576) has the limit said, and is
 * counted in verses where its tagging cannot count occurrences. So is one
 * that has a number in far fewer verses than the original (issue #599).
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
const some = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

const taggedAs = (ts: Capabilities[], tagging: Capabilities['strongsTagging']) => ids(ts.filter((t) => t.strongs && t.strongsTagging === tagging));

/** Whether the translation can group this English word or phrase by the originals behind it. */
export function groupsByOriginal(t: Capabilities, query: string): boolean {
    return !!t.aligned && (countsOccurrences(t.strongsTagging) || !onlyFunctionWords(query));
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
    const aligned = left.filter((t) => t.aligned);
    const limited = taggedAs(aligned, 'word-type');
    const unknown = taggedAs(aligned, 'unknown');
    const small = `${/\s/.test(query.trim()) ? 'small words' : 'a small word'} like "${query.trim()}"`;
    return [
        withdrawn.length > 0 ? `Word-level Strong's tags for ${listIds(withdrawn)} are withdrawn because they were found unreliable.` : '',
        none.length > 0 ? `${listIds(none)} ${none.length === 1 ? "isn't" : "aren't"} word-aligned.` : '',
        limited.length > 0 ? `The Strong's numbers in ${listIds(limited)} can't show the original behind ${small}.` : '',
        unknown.length > 0 ? `${notKnown(unknown)}, so ${small} is not grouped by original there.` : '',
    ].filter(Boolean);
}

/**
 * A Strong's-number search. `searched` is what actually answers: the tagged
 * part of the selection, or every installed tagged translation when the
 * selection has none (`fellBack`). `downloadable` names tagged translations
 * in the catalog, for a profile that has none installed. `unindexed`: some
 * that could answer lack their index, so an empty `searched` is not for want
 * of an installed one; the page says so itself.
 */
export function strongsSearchNote(selected: Capabilities[], searched: string[], fellBack: boolean, downloadable: string[] = [], unindexed = false): string | null {
    const left = selected.filter((t) => !t.strongs);
    if (left.length === 0) return null;
    const reasons = strongsReasons(left);
    if (searched.length === 0) {
        if (!unindexed) reasons.push('None of your installed translations has Strong\'s numbers.');
        if (downloadable.length > 0) reasons.push(`Download ${listIds(downloadable, 'or')} in Settings > Library to search by Strong's number.`);
    } else {
        reasons.push(fellBack ? `Showing ${listIds(searched)} instead.` : `Showing ${listIds(searched)} only.`);
    }
    return reasons.join(' ');
}

const notKnown = (limited: string[]) => `This version of the app does not know how ${listIds(limited)} ${limited.length === 1 ? 'was' : 'were'} tagged`;

/**
 * Why verses are counted, not occurrences, in the translations that did
 * answer a Strong's number. It must not promise every verse.
 */
export function strongsLimitNote(searched: Capabilities[]): string | null {
    const typed = taggedAs(searched, 'word-type');
    const byVerse = taggedAs(searched, 'verse');
    const unknown = taggedAs(searched, 'unknown');
    const its = (limited: string[]) => (limited.length === 1 ? 'its' : 'their');
    const reasons = [
        typed.length > 0
            ? `${listIds(typed)} ${typed.length === 1 ? 'gives' : 'give'} each English word one Strong's number per verse, so ${its(typed)} matching verses are counted, not occurrences. ` +
              `Many of ${its(typed)} words have no number, so most numbers are found in only part of their verses. Most small words, like "the", are not marked.`
            : '',
        byVerse.length > 0 ? `The numbers in ${listIds(byVerse)} belong to the whole verse, so ${its(byVerse)} matching verses are counted and no word is marked.` : '',
        unknown.length > 0 ? `${notKnown(unknown)}, so ${its(unknown)} matching verses are counted, not occurrences.` : '',
    ].filter(Boolean);
    return reasons.join(' ') || null;
}

/** A translation that has the number searched for in far fewer verses than the original texts do. */
export type Short = { id: string; verses: number; inOriginal: number };

/** "4,240": the original's count is given to the nearest ten, since texts and versifications differ by a few verses. */
const about = (n: number) => (n < 100 ? n : Math.round(n / 10) * 10).toLocaleString('en-US');

/** How little of a number's verses each of these translations shows. The figures are those of the whole Bible. */
export function strongsShortNote(strongsId: string, short: Short[]): string | null {
    return short.map(({ id, verses, inOriginal }) =>
        `${verses === 0 ? `${id} has no verse tagged ${strongsId}` : `${id} tags ${strongsId} in only ${some(verses, 'verse')}`}; the original text has it in about ${about(inOriginal)}.`,
    ).join(' ') || null;
}

function countOf(results: ConcordanceSearchResult[], counted: boolean): string {
    const verses = some(results.length, 'verse');
    if (!counted) return verses;
    return `${some(results.reduce((sum, r) => sum + (r.hitCount ?? 0), 0), 'occurrence')} in ${verses}`;
}

/** The count above the results of a Strong's number: per translation when one of them can only count verses. */
export function strongsCountLine(results: ConcordanceSearchResult[], searched: Capabilities[], short: Short[] = []): string {
    const counted = (t: Capabilities) => countsOccurrences(t.strongsTagging) && !short.some((s) => s.id === t.id);
    if (searched.every(counted)) return countOf(results, true);
    if (searched.length === 1) return countOf(results, false);
    return searched.map((t) => `${t.id}: ${countOf(results.filter((r) => r.verse.translationId === t.id), counted(t))}`).join(' · ');
}

/** What each translation adds to a lemma group: its occurrences, or its verses where it can only count those. */
function groupCounts(group: LemmaGroup, grouped: Capabilities[]): { id: string; count: number; label: string }[] {
    return grouped.flatMap((t) => {
        const own = group.results.filter((r) => r.verse.translationId === t.id);
        if (own.length === 0) return [];
        if (!countsOccurrences(t.strongsTagging)) return [{ id: t.id, count: own.length, label: some(own.length, 'verse') }];
        const hits = own.reduce((sum, r) => sum + (r.hitCount ?? 0), 0);
        return [{ id: t.id, count: hits, label: `${hits}×` }];
    });
}

/** The count on a lemma group's header, per translation when one of them can only count verses: "KJV 2375× · DBY 1757 verses". */
export function groupCountLabel(group: LemmaGroup, grouped: Capabilities[]): string {
    if (grouped.every((t) => countsOccurrences(t.strongsTagging))) return `${group.hitCount}×`;
    return groupCounts(group, grouped).map(({ id, label }) => (grouped.length > 1 ? `${id} ${label}` : label)).join(' · ');
}

/** Largest group first by the counts on show; occurrences without a number stay last. */
export function sortGroups(groups: LemmaGroup[], grouped: Capabilities[]): LemmaGroup[] {
    if (grouped.every((t) => countsOccurrences(t.strongsTagging))) return groups;
    const size = new Map(groups.map((g) => [g, groupCounts(g, grouped).reduce((sum, c) => sum + c.count, 0)]));
    return [...groups].sort((a, b) => Number(a.strongsId === null) - Number(b.strongsId === null) || size.get(b)! - size.get(a)!);
}

/** The heading and the explanation of the occurrences that belong to no group. */
export function untaggedGroupText(grouped: Capabilities[]): { heading: string; text: string } {
    const counted = grouped.filter((t) => countsOccurrences(t.strongsTagging));
    const limited = ids(grouped.filter((t) => !counted.includes(t)));
    const supplied = 'Occurrences the source leaves untagged - often words supplied by the translators';
    if (limited.length === 0) return { heading: "No Strong's tag", text: `${supplied}.` };
    if (counted.length === 0) return { heading: 'No reliable number', text: "Occurrences without a Strong's number that can be relied on." };
    return { heading: 'No reliable number', text: `${supplied} - and, in ${listIds(limited)}, those without a number that can be relied on.` };
}

/**
 * A Word Study of an English word. `grouped` are the selected translations
 * the lemma groups come from (none means a plain list); `alignedInstalled`
 * are the installed ones that could group it. `query` is the word itself.
 */
export function wordStudyNote(selected: Capabilities[], grouped: string[], alignedInstalled: string[], query = ''): string | null {
    const left = selected.filter((t) => !groupsByOriginal(t, query));
    const answers = selected.filter((t) => grouped.includes(t.id));
    const typed = taggedAs(answers, 'word-type');
    const unknown = taggedAs(answers, 'unknown');
    const inVerses = (limited: string[]) => `so ${limited.length === 1 ? 'its' : 'their'} groups are counted in verses.`;
    const limits = [
        typed.length > 0 ? `${listIds(typed)} ${typed.length === 1 ? 'gives' : 'give'} a word one number per verse, ${inVerses(typed)}` : '',
        unknown.length > 0 ? `${notKnown(unknown)}, ${inVerses(unknown)}` : '',
    ].filter(Boolean);
    if (left.length === 0) return limits.join(' ') || null;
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
