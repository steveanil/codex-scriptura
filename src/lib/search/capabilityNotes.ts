/**
 * What search says when some of the selected translations cannot answer a
 * Strong's number or group a word by its original (issue #562). Every
 * translation left out is named with its reason: withdrawn numbers are
 * said to be withdrawn, a text that never had them is said to have none.
 */
import type { Translation } from '@codex-scriptura/core';

type Capabilities = Pick<Translation, 'id' | 'strongs' | 'aligned' | 'strongsWithdrawn'>;

/** "KJV", "KJV and WEB", "KJV, WEB and DBY". */
export function listIds(ids: string[], last = 'and'): string {
    if (ids.length <= 1) return ids.join('');
    return `${ids.slice(0, -1).join(', ')} ${last} ${ids[ids.length - 1]}`;
}

const ids = (ts: Capabilities[]) => ts.map((t) => t.id);

function strongsReasons(left: Capabilities[]): string[] {
    const withdrawn = ids(left.filter((t) => t.strongsWithdrawn));
    const none = ids(left.filter((t) => !t.strongsWithdrawn));
    return [
        withdrawn.length > 0 ? `Strong's numbers for ${listIds(withdrawn)} are withdrawn because they were found unreliable.` : '',
        none.length > 0 ? `${listIds(none)} ${none.length === 1 ? 'has' : 'have'} no Strong's numbers.` : '',
    ].filter(Boolean);
}

function alignmentReasons(left: Capabilities[]): string[] {
    const withdrawn = ids(left.filter((t) => t.strongsWithdrawn));
    const none = ids(left.filter((t) => !t.strongsWithdrawn));
    return [
        withdrawn.length > 0 ? `Word-level Strong's tags for ${listIds(withdrawn)} are withdrawn because they were found unreliable.` : '',
        none.length > 0 ? `${listIds(none)} ${none.length === 1 ? "isn't" : "aren't"} word-aligned.` : '',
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
 * A Word Study of an English word. `grouped` are the selected translations
 * the lemma groups come from (none means a plain list); `alignedInstalled`
 * are the installed ones that could group it.
 */
export function wordStudyNote(selected: Capabilities[], grouped: string[], alignedInstalled: string[]): string | null {
    const left = selected.filter((t) => !t.aligned);
    if (left.length === 0) return null;
    const reasons = alignmentReasons(left);
    if (grouped.length > 0) {
        reasons.push(`Groups and counts come from ${listIds(grouped)} only.`);
    } else if (alignedInstalled.length > 0) {
        reasons.push(`This is a plain list. Add ${listIds(alignedInstalled, 'or')} to group occurrences by original word.`);
    } else if (left.some((t) => t.strongsWithdrawn)) {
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
