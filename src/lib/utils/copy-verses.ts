import { getContiguousGroups, numbersOf } from '$lib/utils/verse-groups';

/**
 * Clipboard text for a verse selection: each contiguous run is its text
 * followed by a "Book C:V-V (TRANSLATION)" line, runs separated by a
 * blank line. The reference used to be omitted entirely (issue #169).
 */
export function formatVersesForCopy(
    bookName: string,
    chapter: number,
    translationId: string,
    verses: { verse: number; verseEnd?: number; text: string }[],
    /** The passage they are, in order: one across a number the edition leaves out has that number in it. */
    numbers: readonly number[] = verses.flatMap(numbersOf).sort((a, b) => a - b)
): string {
    const byNum = new Map(verses.map((v) => [v.verse, v.text.trim()]));
    return getContiguousGroups([...numbers])
        .map((group) => {
            const text = group.flatMap((v) => byNum.get(v) ?? []).join(' ');
            const first = group[0];
            const last = group[group.length - 1];
            const ref = first === last ? `${chapter}:${first}` : `${chapter}:${first}-${last}`;
            return `${text}\n${bookName} ${ref} (${translationId})`;
        })
        .join('\n\n');
}
