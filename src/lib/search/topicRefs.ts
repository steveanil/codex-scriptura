import { parseOsisPassage } from '@codex-scriptura/core';
import { readerHref } from '$lib/utils/readerHref';

/**
 * Reader link for a Nave's topic reference (issue #511). Ranges land on
 * their first verse; a whole-chapter reference opens the chapter with no
 * verse anchor. Null when the reference cannot be resolved, so the caller
 * shows it as plain text: a bare /read would open the last-read passage.
 */
export function topicRefHref(osis: string): string | null {
    const ref = parseOsisPassage(osis.split('-')[0]);
    return ref ? readerHref(ref.book, ref.chapter, ref.verse) : null;
}
