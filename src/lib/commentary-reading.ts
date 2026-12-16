/**
 * Where the commentary tab is reading (issue #537), and the rules that
 * move it. Three things are kept apart: the passage being read (Reading),
 * the passages that cover the reader's verse selection (Selected, derived
 * here and never stored) and whether a new selection moves Reading
 * (Following). The panel holds a CommentaryPlace while it is mounted and
 * copies it to the tab's payload; every function here is pure and returns
 * the same object when nothing changes.
 */
import { parseOsisId } from '@codex-scriptura/core';

export type CommentaryPlace = {
    /** The chosen commentary; null is the first in the catalogue. */
    resourceId: string | null;
    following: boolean;
    /** The chapter the panel shows. The reader's chapter while following. */
    book: string;
    chapter: number;
    /** The passage being read: an entry id in that chapter, or null until its entries are known. */
    passageId: string | null;
    /** The reader's place last taken into account, so a change made while the panel was not mounted is still answered once. */
    answered: ReaderPlace | null;
    outline: boolean;
    /** The block at the top of the view and how far it is scrolled past. */
    top: { block: number; offset: number } | null;
};

export type ReaderPlace = { book: string; chapter: number; verses: number[] };

/** What the rules need of an entry, in stored order. */
export type Passage = { id: string; startRef: string; endRef: string };

export function newPlace(reader: ReaderPlace): CommentaryPlace {
    return { resourceId: null, following: true, book: reader.book, chapter: reader.chapter, passageId: null, answered: null, outline: false, top: null };
}

/** The verses of a chapter a passage covers, as [first, last]; one that runs over a chapter end covers to that end. */
export function passageSpan(p: Passage, book: string, chapter: number): [number, number] {
    const a = parseOsisId(p.startRef)!, b = parseOsisId(p.endRef)!;
    return [a.book === book && a.chapter === chapter ? a.verse : 1, b.book === book && b.chapter === chapter ? b.verse : Infinity];
}

function firstCovering(passages: Passage[], book: string, chapter: number, verse: number): Passage | undefined {
    return passages.find((p) => {
        const [from, to] = passageSpan(p, book, chapter);
        return verse >= from && verse <= to;
    });
}

const inChapter = (place: CommentaryPlace, reader: ReaderPlace | null) => !!reader && reader.book === place.book && reader.chapter === place.chapter;
const sameReader = (a: ReaderPlace | null, b: ReaderPlace) => !!a && a.book === b.book && a.chapter === b.chapter && a.verses.length === b.verses.length && a.verses.every((v, i) => v === b.verses[i]);
const lowest = (verses: number[]) => (verses.length ? Math.min(...verses) : null);

function goTo(place: CommentaryPlace, passageId: string | null): CommentaryPlace {
    return { ...place, passageId, top: null, outline: false };
}

/** The passages covering the reader's selection, when the reader is in the panel's chapter. */
export function selectedPassages(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): string[] {
    if (!reader || !inChapter(place, reader) || reader.verses.length === 0) return [];
    return passages.filter((p) => {
        const [from, to] = passageSpan(p, place.book, place.chapter);
        return reader.verses.some((v) => v >= from && v <= to);
    }).map((p) => p.id);
}

/**
 * Entries have arrived for the panel's chapter (R1's second half, R7, R8):
 * a passage that is among them stays; otherwise the first passage covering
 * the lowest selected verse, else the first passage, else null. An open
 * outline stays open, so choosing another commentary from it keeps it.
 */
export function resolvePassage(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): CommentaryPlace {
    if (place.passageId !== null && passages.some((p) => p.id === place.passageId)) return place;
    const v = reader && inChapter(place, reader) ? lowest(reader.verses) : null;
    const id = (v !== null ? firstCovering(passages, place.book, place.chapter, v) : undefined)?.id ?? passages[0]?.id ?? null;
    return id === place.passageId ? place : { ...goTo(place, id), outline: place.outline };
}

/**
 * Answer the reader (R1 to R4, R9). `passages` are the entries of the
 * panel's chapter, or null while they are still being read, in which case
 * a change within the chapter waits for them. `uncovered` is the verse no
 * passage covers, for R2's line.
 */
export function answerReader(place: CommentaryPlace, reader: ReaderPlace, passages: Passage[] | null): { place: CommentaryPlace; uncovered: number | null } {
    if (!place.following || sameReader(place.answered, reader)) return { place, uncovered: null };
    if (!inChapter(place, reader)) {
        return { place: { ...goTo(place, null), book: reader.book, chapter: reader.chapter, answered: reader }, uncovered: null };
    }
    if (!passages) return { place, uncovered: null };
    const before = place.answered && place.answered.book === reader.book && place.answered.chapter === reader.chapter ? place.answered.verses : [];
    const v = lowest(reader.verses.filter((x) => !before.includes(x)));
    const answered = { ...place, answered: reader };
    if (v === null) return { place: answered, uncovered: null };
    const target = firstCovering(passages, place.book, place.chapter, v);
    if (!target) return { place: answered, uncovered: v };
    return { place: target.id === place.passageId ? answered : goTo(answered, target.id), uncovered: null };
}

/**
 * Follow turned on (`follow` true), or "Go there" (false, Following stays
 * off), R6: to the reader's chapter as R1 when it is elsewhere, else to the
 * first passage covering the lowest selected verse when that is another.
 */
export function joinReader(place: CommentaryPlace, reader: ReaderPlace, passages: Passage[] | null, follow: boolean): CommentaryPlace {
    const base = { ...place, following: follow ? true : place.following, answered: reader };
    if (!inChapter(place, reader)) return { ...goTo(base, null), book: reader.book, chapter: reader.chapter };
    const v = lowest(reader.verses);
    const target = v !== null && passages ? firstCovering(passages, place.book, place.chapter, v) : undefined;
    return target && target.id !== place.passageId ? goTo(base, target.id) : base;
}

/** Previous, next, an outline row or a link at the foot (R5). Following is unchanged. */
export function choosePassage(place: CommentaryPlace, passageId: string): CommentaryPlace {
    return goTo(place, passageId);
}

/**
 * Another commentary (R7): its passage is resolved when its entries arrive.
 * The outline stays as it is, since the choice is made from it.
 */
export function chooseResource(place: CommentaryPlace, resourceId: string): CommentaryPlace {
    return resourceId === place.resourceId ? place : { ...goTo(place, null), resourceId, outline: place.outline };
}

/**
 * The one line under the bar while not following: where the reader is when
 * it is in another chapter, or the first selected passage when the
 * selection does not cover the one being read.
 */
export function readerLine(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): { kind: 'elsewhere' } | { kind: 'selected'; passageId: string } | null {
    if (place.following || !reader) return null;
    if (!inChapter(place, reader)) return { kind: 'elsewhere' };
    const selected = selectedPassages(place, reader, passages);
    return selected.length && !selected.includes(place.passageId ?? '') ? { kind: 'selected', passageId: selected[0] } : null;
}

/** Whether two places are the same in every field, so the panel saves only a real change. */
export function samePlace(a: CommentaryPlace, b: CommentaryPlace | null): boolean {
    if (!b) return false;
    const answeredSame = a.answered === b.answered || (!!a.answered && !!b.answered && sameReader(a.answered, b.answered));
    return a.resourceId === b.resourceId && a.following === b.following && a.book === b.book && a.chapter === b.chapter
        && a.passageId === b.passageId && a.outline === b.outline && answeredSame
        && a.top?.block === b.top?.block && a.top?.offset === b.top?.offset;
}

/**
 * What the reader's last change within the chapter left behind: the place
 * before it and the verses answered before it, whether or not the panel moved.
 */
export type LastChange = { left: CommentaryPlace; verses: number[] };

/**
 * Undo the reader's last change when the reader says the next one put the
 * selection back (the second click of a double-click, so a word lookup
 * never costs the reading place). It applies only when the verses are
 * exactly those before the last change, in the same chapter, with
 * Following on: a double-click whose clicks land in two verses is no
 * revert. Returns the place to go back to, or null.
 */
export function takeBack(place: CommentaryPlace, reader: ReaderPlace, last: LastChange): CommentaryPlace | null {
    const { left } = last;
    if (!place.following || !inChapter(left, reader) || left.book !== place.book || left.chapter !== place.chapter) return null;
    const was = [...last.verses].sort((x, y) => x - y), now = [...reader.verses].sort((x, y) => x - y);
    if (was.length !== now.length || was.some((v, i) => v !== now[i])) return null;
    return { ...left, answered: reader };
}

/** The start of a lemma for an outline row: whole when short, else cut on a word with an ellipsis. */
export function lemmaPreview(lemma: string, limit = 110): string {
    if (lemma.length <= limit) return lemma;
    const cut = lemma.slice(0, limit + 1);
    const space = cut.lastIndexOf(' ');
    return `${(space > 0 ? cut.slice(0, space) : lemma.slice(0, limit)).replace(/[\s,;:]+$/, '')}…`;
}
