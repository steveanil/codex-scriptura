/**
 * Where the commentary tab is reading (issue #537), and the rules that
 * move it. Three things are kept apart: the passage being read (Reading),
 * the passages that cover the reader's verse selection (Selected, derived
 * here and never stored) and whether a new selection moves Reading
 * (Following). The panel holds a CommentaryPlace while it is mounted and
 * copies it to the tab's payload; every function here is pure and returns
 * the same object when nothing changes.
 */
import { bookDisplayName, parseOsisId } from '@codex-scriptura/core';

export type CommentaryPlace = {
    /** The chosen commentary; null is the first in the catalogue. */
    resourceId: string | null;
    following: boolean;
    /** The chapter the panel shows. The reader's chapter while following. */
    book: string;
    chapter: number;
    /** The passage being read: an entry id in that chapter, or null until its entries are known. While `arriving`, the one read before it. */
    passageId: string | null;
    /**
     * True from a change of chapter until that chapter's entries are in:
     * `passageId` and `top` are then still those of the passage read before,
     * because an entry over a chapter end is in both chapters and only the
     * entries can say. Absent in an older saved place, which is false.
     */
    arriving?: boolean;
    /** The reader's place last taken into account, so a change made while the panel was not mounted is still answered once. */
    answered: ReaderPlace | null;
    outline: boolean;
    /** The block at the top of the view, how far it is scrolled past, and how high it was: a turned phone or larger text makes it another height. */
    top: { block: number; offset: number; height?: number } | null;
    /** Where each chapter of this commentary was being read when the panel went on to another chapter, by "John.1". */
    left?: Record<string, { passageId: string; top: CommentaryPlace['top'] }>;
};

/**
 * The verse the reader last went to in the chapter on screen, which selects nothing. `asked` is false where the
 * commentary has a place of its own to keep: the browser's Back or Forward, and a reference inside the chapter.
 * `nth` tells two goings to one verse apart.
 */
export type WentTo = { verse: number; asked: boolean; nth: number };

export type ReaderPlace = { book: string; chapter: number; verses: number[]; wentTo?: WentTo | null };

/** What the rules need of an entry, in stored order. */
export type Passage = { id: string; startRef: string; endRef: string };

export function newPlace(reader: ReaderPlace): CommentaryPlace {
    return { resourceId: null, following: true, book: reader.book, chapter: reader.chapter, passageId: null, arriving: false, answered: null, outline: false, top: null };
}

/** The verses of a chapter a passage covers, as [first, last]; one that runs over a chapter end covers to that end. */
export function passageSpan(p: Passage, book: string, chapter: number): [number, number] {
    const a = parseOsisId(p.startRef)!, b = parseOsisId(p.endRef)!;
    return [a.book === book && a.chapter === chapter ? a.verse : 1, b.book === book && b.chapter === chapter ? b.verse : Infinity];
}

/**
 * Where a selection leads: the first passage, in stored order, covering any
 * of the verses. Every rule that moves the panel to the selection, and the
 * line that names where "Go there" goes, take it from here, so a verse no
 * passage covers can never send them different ways.
 */
function leadsTo(passages: Passage[], book: string, chapter: number, verses: number[]): Passage | undefined {
    return passages.find((p) => {
        const [from, to] = passageSpan(p, book, chapter);
        return verses.some((v) => v >= from && v <= to);
    });
}

/**
 * Where a selection leads from the passage being read (R6, #572): if that
 * passage covers at least one of the verses, the selection leads to it and
 * the panel stays; otherwise where `leadsTo` says. Follow, Go there, the
 * line that names Go there and a followed selection all take it from here.
 */
function leadsFrom(place: CommentaryPlace, passages: Passage[], verses: number[]): Passage | undefined {
    const reading = passages.find((p) => p.id === place.passageId);
    return (reading && leadsTo([reading], place.book, place.chapter, verses)) || leadsTo(passages, place.book, place.chapter, verses);
}

const inChapter = (place: CommentaryPlace, reader: ReaderPlace | null) => !!reader && reader.book === place.book && reader.chapter === place.chapter;
export const sameReader = (a: ReaderPlace | null, b: ReaderPlace) => !!a && a.book === b.book && a.chapter === b.chapter && a.wentTo?.nth === b.wentTo?.nth && a.verses.length === b.verses.length && a.verses.every((v, i) => v === b.verses[i]);
const lowest = (verses: number[]) => (verses.length ? Math.min(...verses) : null);

function goTo(place: CommentaryPlace, passageId: string | null): CommentaryPlace {
    return { ...place, passageId, arriving: false, top: null, outline: false };
}

/**
 * To the reader's chapter, with the passage being read and its scroll place kept for `resolvePassage` to settle, and
 * noted for the way back to the chapter left. While still arriving the passage belongs to neither chapter.
 */
function arriveAt(place: CommentaryPlace, reader: ReaderPlace): CommentaryPlace {
    const left = place.arriving || place.passageId === null ? place.left
        : { ...place.left, [`${place.book}.${place.chapter}`]: { passageId: place.passageId, top: place.top } };
    return { ...place, book: reader.book, chapter: reader.chapter, arriving: true, answered: reader, outline: false, left };
}

/** The passages covering the reader's selection, when the reader is in the panel's chapter. */
export function selectedPassages(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): string[] {
    if (!reader || !inChapter(place, reader) || reader.verses.length === 0) return [];
    return passages.filter((p) => leadsTo([p], place.book, place.chapter, reader.verses)).map((p) => p.id);
}

/**
 * Entries have arrived for the panel's chapter (R1's second half, R7, R8):
 * a passage that is among them stays. Otherwise the panel goes, in this
 * order, to the passage that the selection, or else the verse the reader
 * asked for, leads to; to where this chapter was last being read; to the
 * verse the reader came to without asking; to the first passage; or to
 * null. After a change of chapter the passage read before it has no claim
 * of its own: it stays, scroll place and all, only when it is the one that
 * order gives. An open outline stays open, so choosing another commentary
 * from it keeps it.
 */
export function resolvePassage(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): CommentaryPlace {
    if (!place.arriving && place.passageId !== null && passages.some((p) => p.id === place.passageId)) return place;
    const here = reader && inChapter(place, reader) ? reader : null;
    const wentTo = here?.wentTo ? [here.wentTo.verse] : [];
    const wanted = here?.verses.length ? here.verses : here?.wentTo?.asked ? wentTo : [];
    const back = place.arriving ? place.left?.[`${place.book}.${place.chapter}`] : undefined;
    const was = back && passages.find((p) => p.id === back.passageId);
    const leads = (from: Passage[], verses: number[]) => leadsTo(from, place.book, place.chapter, verses);
    const reading = passages.filter((p) => p.id === place.passageId);
    const id = (leads(reading, wanted) ?? leads(was ? [was] : [], wanted) ?? leads(passages, wanted) ?? was ?? leads(passages, wentTo) ?? passages[0])?.id ?? null;
    if (id === place.passageId) return place.arriving ? { ...place, arriving: false } : place;
    return { ...goTo(place, id), top: id === was?.id ? back!.top : null, outline: place.outline };
}

/**
 * Answer the reader (R1 to R4, R9). `passages` are the entries of the
 * panel's chapter, or null while they are still being read, in which case
 * a change within the chapter waits for them. The verses added since the
 * last answer, or else a verse asked for since, lead the panel, staying on
 * the passage being read when it covers one of them; `uncovered` is the
 * lowest of them when no passage covers any, for R2's line.
 */
export function answerReader(place: CommentaryPlace, reader: ReaderPlace, passages: Passage[] | null): { place: CommentaryPlace; uncovered: number | null } {
    if (!place.following || sameReader(place.answered, reader)) return { place, uncovered: null };
    if (!inChapter(place, reader)) {
        return { place: arriveAt(place, reader), uncovered: null };
    }
    if (!passages) return { place, uncovered: null };
    const before = place.answered && place.answered.book === reader.book && place.answered.chapter === reader.chapter ? place.answered.verses : [];
    const added = reader.verses.filter((x) => !before.includes(x));
    // Not in a chapter with no passages, where the panel says that already
    if (added.length === 0 && passages.length > 0 && reader.wentTo?.asked && reader.wentTo.nth !== place.answered?.wentTo?.nth) added.push(reader.wentTo.verse);
    const answered = { ...place, answered: reader };
    if (added.length === 0) return { place: answered, uncovered: null };
    const target = leadsFrom(place, passages, added);
    if (!target) return { place: answered, uncovered: lowest(added) };
    return { place: target.id === place.passageId ? answered : goTo(answered, target.id), uncovered: null };
}

/**
 * Follow turned on (`follow` true), or "Go there" (false, Following stays
 * off), R6: to the reader's chapter as R1 when it is elsewhere, else to the
 * passage the whole selection leads to (`leadsFrom`, so a passage being read
 * that covers any selected verse stays): for "Go there" the one readerLine
 * names.
 */
export function joinReader(place: CommentaryPlace, reader: ReaderPlace, passages: Passage[] | null, follow: boolean): CommentaryPlace {
    const base = { ...place, following: follow ? true : place.following, answered: reader };
    if (!inChapter(place, reader)) return arriveAt(base, reader);
    const target = passages ? leadsFrom(place, passages, reader.verses) : undefined;
    return target && target.id !== place.passageId ? goTo(base, target.id) : base;
}

/** Previous, next, an outline row or a link at the foot (R5). The row of the passage being read goes back to its place. Following is unchanged. */
export function choosePassage(place: CommentaryPlace, passageId: string): CommentaryPlace {
    return passageId === place.passageId ? { ...place, outline: false } : goTo(place, passageId);
}

/**
 * Another commentary (R7): its passage is resolved when its entries arrive,
 * and the places kept are the other one's. The outline stays as it is,
 * since the choice is made from it.
 */
export function chooseResource(place: CommentaryPlace, resourceId: string): CommentaryPlace {
    return resourceId === place.resourceId ? place : { ...goTo(place, null), resourceId, outline: place.outline, left: undefined };
}

/**
 * The one line under the bar while not following: where the reader is when
 * it is in another chapter, or the passage the selection leads to when that
 * is not the one being read.
 */
export function readerLine(place: CommentaryPlace, reader: ReaderPlace | null, passages: Passage[]): { kind: 'elsewhere' } | { kind: 'selected'; passageId: string } | null {
    if (place.following || !reader) return null;
    if (!inChapter(place, reader)) return { kind: 'elsewhere' };
    const target = leadsFrom(place, passages, reader.verses);
    return target && target.id !== place.passageId ? { kind: 'selected', passageId: target.id } : null;
}

export const sameTop = (a: CommentaryPlace['top'], b: CommentaryPlace['top']) => a?.block === b?.block && a?.offset === b?.offset && a?.height === b?.height;

/** Whether two places are the same in every field, so the panel saves only a real change. */
export function samePlace(a: CommentaryPlace, b: CommentaryPlace | null): boolean {
    if (!b) return false;
    const answeredSame = a.answered === b.answered || (!!a.answered && !!b.answered && sameReader(a.answered, b.answered));
    return a.resourceId === b.resourceId && a.following === b.following && a.book === b.book && a.chapter === b.chapter
        && a.passageId === b.passageId && !!a.arriving === !!b.arriving && a.outline === b.outline && answeredSame
        && sameTop(a.top, b.top) && a.left === b.left;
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

/** A passage's range as a reader writes it: "Matthew 1:3-6", "Matthew 15:39-16:4", "Genesis 50:22-Exodus 1:7". */
export function rangeLabel(startRef: string, endRef: string): string {
    const a = parseOsisId(startRef)!, b = parseOsisId(endRef)!;
    const end = a.book !== b.book ? `-${bookDisplayName(b.book)} ${b.chapter}:${b.verse}`
        : a.chapter !== b.chapter ? `-${b.chapter}:${b.verse}`
        : a.verse === b.verse ? '' : `-${b.verse}`;
    return `${bookDisplayName(a.book)} ${a.chapter}:${a.verse}${end}`;
}

/**
 * The name of every passage in a chapter's list, by id: its base name, and
 * when several entries hold the same range, also its place among them in
 * stored order ("John 1:14 (1 of 2)"). Every place the panel names a
 * passage reads it from here. Worked out from the list as loaded, never
 * stored, like the numbers of excerpts.
 */
export function passageNames<T extends Passage>(passages: T[], base: (p: T) => string): Map<string, string> {
    const range = (p: Passage) => `${p.startRef}|${p.endRef}`;
    const total = new Map<string, number>();
    for (const p of passages) total.set(range(p), (total.get(range(p)) ?? 0) + 1);
    const seen = new Map<string, number>();
    return new Map(passages.map((p) => {
        const n = total.get(range(p))!;
        if (n === 1) return [p.id, base(p)];
        const i = (seen.get(range(p)) ?? 0) + 1;
        seen.set(range(p), i);
        return [p.id, `${base(p)} (${i} of ${n})`];
    }));
}

/** The start of a lemma for an outline row: whole when short, else cut on a word with an ellipsis. */
export function lemmaPreview(lemma: string, limit = 110): string {
    if (lemma.length <= limit) return lemma;
    const cut = lemma.slice(0, limit + 1);
    const space = cut.lastIndexOf(' ');
    return `${(space > 0 ? cut.slice(0, space) : lemma.slice(0, limit)).replace(/[\s,;:]+$/, '')}…`;
}
