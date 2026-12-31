/**
 * The chapter's text from the keyboard (issue #515): which element an arrow
 * key goes to, what Shift and an arrow select, and how a selection is said
 * out loud. ReaderPane owns the focus and the selection.
 *
 * The text is one Tab stop. A verse is reached through its number; the other
 * controls it carries (names, footnote letters, badges, and the rows those
 * open under it) are reached from there with Left and Right.
 */

import type { VerseRecord } from '@codex-scriptura/core';
import { getContiguousGroups, numbersOf } from '$lib/utils/verse-groups';

const VERSE = '.verse[data-verse]';
const CONTROL = '[role="button"], button, a[href]';

/** The verse an element belongs to: the one it is in, or the one whose open row it is in. */
export function verseOf(el: Element): HTMLElement | null {
    const inside = el.closest<HTMLElement>(VERSE);
    if (inside) return inside;
    // A row is a sibling of its verse, after it
    let row: Element | null = el.closest('.verse-flow > *');
    while (row && !row.matches(VERSE)) row = row.previousElementSibling;
    return row as HTMLElement | null;
}

/** Everything in a verse that can be pressed, in reading order: its number first, its open rows last. */
export function verseControls(verse: Element): HTMLElement[] {
    const controls = [...verse.querySelectorAll<HTMLElement>(CONTROL)];
    for (let row = verse.nextElementSibling; row && !row.matches(VERSE); row = row.nextElementSibling) {
        controls.push(...row.querySelectorAll<HTMLElement>(CONTROL));
    }
    return controls;
}

/** The verse Up, Down, Home or End goes to from this one, or null at the end of the text and for any other key. */
export function verseByKey(root: ParentNode, from: Element, key: string): HTMLElement | null {
    const step = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[key];
    if (step === undefined) return null;
    const all = [...root.querySelectorAll<HTMLElement>(VERSE)];
    const at = all.indexOf(from as HTMLElement);
    const to = all[Math.max(0, Math.min(all.length - 1, at + step))];
    return at === -1 || to === from ? null : to;
}

// ─── Selecting a range ────────────────────────────────────────

/** The verses on screen. */
type Rows = readonly Pick<VerseRecord, 'verse' | 'verseEnd'>[];

/**
 * The verse numbers of the rows chosen. Two that follow each other on screen
 * are one passage, so a number the edition leaves out between them belongs to
 * it: Matthew 17:20 and 22 are 17:20-22 in the BSB. By itself such a number is
 * never in a selection, where nobody could see it.
 */
export function passageOf(rows: Rows, chosen: (verse: number) => boolean): number[] {
    const numbers: number[] = [];
    let before: Rows[number] | undefined;
    for (const row of rows) {
        if (chosen(row.verse)) numbers.push(...numbersOf({ verse: before ? (before.verseEnd ?? before.verse) + 1 : row.verse, verseEnd: row.verseEnd ?? row.verse }));
        before = chosen(row.verse) ? row : undefined;
    }
    return numbers;
}

/** The selection with the verses on screen from `a` to `b` added, in order. */
export function withRange(rows: Rows, selected: readonly number[], a: number, b: number): number[] {
    return passageOf(rows, (v) => selected.includes(v) || (v >= Math.min(a, b) && v <= Math.max(a, b)));
}

/** How many of the selected verses there are to see. */
export function countShown(rows: Rows, selected: readonly number[]): number {
    return rows.filter((r) => selected.includes(r.verse)).flatMap(numbersOf).length;
}

/** A range growing and shrinking with Shift and the arrows: what was selected before it, and where it starts. */
export type Extension = { before: number[]; anchor: number; selected: number[] };

/**
 * Take the selection to `to`, with the focus at `from`. The range starts
 * where a Shift+click's does, at the verse last selected (`last`), or at the
 * focus when that verse is no longer selected. `going` is what the previous
 * press returned; it holds only while nothing else has changed the selection.
 */
export function extendTo(rows: Rows, to: number, from: number, last: number | null, selected: readonly number[], going: Extension | null): Extension {
    const same = going !== null && going.selected.join() === selected.join();
    const anchor = same ? going.anchor : last !== null && selected.includes(last) ? last : from;
    const before = same ? going.before : [...selected];
    return { before, anchor, selected: withRange(rows, before, anchor, to) };
}

// ─── Saying it ────────────────────────────────────────────────

/** "3", "3 to 5", "3, 5 to 7 and 9". */
function runs(selected: readonly number[]): string {
    const parts = getContiguousGroups([...selected]).map((g) => (g.length === 1 ? `${g[0]}` : `${g[0]} to ${g[g.length - 1]}`));
    return parts.length < 2 ? parts.join() : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The name of a verse's number: "Verse 3, highlighted, has a note", or "Verses 15 to 16" where the edition joins them. */
export function verseName(verse: Pick<VerseRecord, 'verse' | 'verseEnd'>, marks: { highlighted?: boolean; note?: boolean } = {}): string {
    const name = verse.verseEnd ? `Verses ${verse.verse} to ${verse.verseEnd}` : `Verse ${verse.verse}`;
    return `${name}${marks.highlighted ? ', highlighted' : ''}${marks.note ? ', has a note' : ''}`;
}

/** What a screen reader is told about the verses selected, or `done` to them. More than three runs are counted, not listed. */
export function selectionMessage(selected: readonly number[], done = 'selected', count = selected.length): string {
    if (selected.length === 0) return 'Selection cleared';
    if (getContiguousGroups([...selected]).length > 3) return `${count} verses ${done}`;
    return `${selected.length === 1 ? 'Verse' : 'Verses'} ${runs(selected)} ${done}`;
}
