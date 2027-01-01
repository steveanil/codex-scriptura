import { describe, expect, it } from 'vitest';
import {
    answerReader, choosePassage, chooseResource, joinReader, newPlace, lemmaPreview, passageNames, passageSpan, rangeLabel, readerLine, samePlace, takeBack, resolvePassage, selectedPassages,
    type CommentaryPlace, type Passage, type ReaderPlace,
} from './commentary-reading';

const P = (id: string, start: string, end = start): Passage => ({ id, startRef: start, endRef: end });
// The shape of Matthew 1 in the Catena: verse 6 is in two passages, and nothing covers verse 30
const matt1 = [P('m1-1', 'Matt.1.1'), P('m1-2', 'Matt.1.2'), P('m1-3-6', 'Matt.1.3', 'Matt.1.6'), P('m1-6-8', 'Matt.1.6', 'Matt.1.8'), P('m1-9-11', 'Matt.1.9', 'Matt.1.11'), P('m1-12-15', 'Matt.1.12', 'Matt.1.15'), P('m1-16-25', 'Matt.1.16', 'Matt.1.25')];
const luke3 = [P('l3-1-6', 'Luke.3.1', 'Luke.3.6'), P('l3-7-9', 'Luke.3.7', 'Luke.3.9')];
// One passage over a chapter end, as #541 may bring
const over = P('m15-39-16-4', 'Matt.15.39', 'Matt.16.4');

const reader = (verses: number[] = [], book = 'Matt', chapter = 1): ReaderPlace => ({ book, chapter, verses });
const at = (passageId: string | null, more: Partial<CommentaryPlace> = {}): CommentaryPlace => ({ ...newPlace(reader()), passageId, ...more });
/** Answer the reader the way the panel does: resolve against the chapter's entries, then follow. */
const step = (place: CommentaryPlace, r: ReaderPlace, passages: Passage[] | null) => answerReader(passages ? resolvePassage(place, r, passages) : place, r, passages);

describe('passage spans', () => {
    it('covers to the chapter end, and from its start, for an entry over a chapter end', () => {
        expect(passageSpan(over, 'Matt', 15)).toEqual([39, Infinity]);
        expect(passageSpan(over, 'Matt', 16)).toEqual([1, 4]);
        expect(selectedPassages(at('x', { chapter: 15 }), reader([39], 'Matt', 15), [over])).toEqual(['m15-39-16-4']);
        expect(selectedPassages(at('x', { chapter: 16 }), reader([3], 'Matt', 16), [over])).toEqual(['m15-39-16-4']);
        expect(resolvePassage(at(null, { chapter: 16 }), reader([2], 'Matt', 16), [over, P('m16-5', 'Matt.16.5')]).passageId).toBe('m15-39-16-4');
    });
});

describe('Selected', () => {
    it('is every passage covering a selected verse, only in the panel\'s chapter', () => {
        expect(selectedPassages(at('m1-1'), reader([6, 13]), matt1)).toEqual(['m1-3-6', 'm1-6-8', 'm1-12-15']);
        expect(selectedPassages(at('m1-1'), reader([6], 'Luke', 3), matt1)).toEqual([]);
        expect(selectedPassages(at('m1-1'), null, matt1)).toEqual([]);
    });
});

describe('R1 and R8: arriving at a chapter', () => {
    it('with nothing selected shows the first passage', () => {
        expect(resolvePassage(newPlace(reader()), reader(), matt1).passageId).toBe('m1-1');
    });

    it('with a selection shows the first passage covering its lowest verse', () => {
        expect(resolvePassage(newPlace(reader([13, 6])), reader([13, 6]), matt1).passageId).toBe('m1-3-6');
    });

    it('with a selection nothing covers shows the first passage', () => {
        expect(resolvePassage(newPlace(reader([30])), reader([30]), matt1).passageId).toBe('m1-1');
    });

    it('a chapter with no passages leaves it null', () => {
        expect(resolvePassage(newPlace(reader([], 'Gen', 1)), reader([], 'Gen', 1), []).passageId).toBeNull();
    });

    it('a stale id is resolved again; a known one is kept as the same object', () => {
        const stale = at('gone', { top: { block: 4, offset: 10 } });
        expect(resolvePassage(stale, reader(), matt1)).toMatchObject({ passageId: 'm1-1', top: null });
        const known = at('m1-9-11', { top: { block: 4, offset: 10 } });
        expect(resolvePassage(known, reader([2]), matt1)).toBe(known);
    });

    it('following, a reader in another chapter takes the panel there, and its place in the old one goes once the entries say it is not in the new one', () => {
        const from = at('m1-12-15', { top: { block: 3, offset: 5 }, outline: true });
        const { place } = step(from, reader([], 'Luke', 3), matt1);
        expect(place).toMatchObject({ book: 'Luke', chapter: 3, arriving: true, outline: false, answered: reader([], 'Luke', 3) });
        expect(step(place, reader([], 'Luke', 3), luke3).place).toMatchObject({ passageId: 'l3-1-6', top: null, arriving: false });
    });

    it('a reader in another chapter with a selection lands on the passage covering it', () => {
        const { place } = step(at('m1-1'), reader([8], 'Luke', 3), matt1);
        expect(step(place, reader([8], 'Luke', 3), luke3).place.passageId).toBe('l3-7-9');
    });
});

describe('R2 and R3: following within the chapter', () => {
    it('goes to the passage covering a new verse, from its top', () => {
        let place = step(newPlace(reader()), reader(), matt1).place;
        place = step(place, reader([3]), matt1).place;
        expect(place.passageId).toBe('m1-3-6');
        place = { ...place, top: { block: 5, offset: 20 } };
        const next = step(place, reader([3, 12]), matt1).place;
        expect(next).toMatchObject({ passageId: 'm1-12-15', top: null, outline: false, answered: reader([3, 12]) });
    });

    it('a second verse in the passage being read changes nothing, scroll included', () => {
        const place = at('m1-12-15', { top: { block: 5, offset: 20 }, answered: reader([12]) });
        const { place: next } = step(place, reader([12, 13]), matt1);
        expect(next).toMatchObject({ passageId: 'm1-12-15', top: { block: 5, offset: 20 } });
    });

    it('Clear keeps the passage and its scroll', () => {
        const place = at('m1-12-15', { top: { block: 5, offset: 20 }, answered: reader([3, 12]) });
        const { place: next } = step(place, reader([]), matt1);
        expect(next).toMatchObject({ passageId: 'm1-12-15', top: { block: 5, offset: 20 }, answered: reader([]) });
        // Then a verse in the same passage: still nothing moves
        expect(step(next, reader([13]), matt1).place).toMatchObject({ passageId: 'm1-12-15', top: { block: 5, offset: 20 } });
    });

    it('removing one verse of several changes nothing', () => {
        const place = at('m1-12-15', { answered: reader([3, 12]) });
        expect(step(place, reader([12]), matt1).place.passageId).toBe('m1-12-15');
        expect(step(place, reader([3]), matt1).place.passageId).toBe('m1-12-15');
    });

    it('a verse on a boundary goes to the first of its two passages, unless the other is being read', () => {
        expect(step(at('m1-1', { answered: reader() }), reader([6]), matt1).place.passageId).toBe('m1-3-6');
        expect(step(at('m1-6-8', { answered: reader() }), reader([6]), matt1).place.passageId).toBe('m1-6-8');
    });

    it('a verse no passage covers stays and says which verse', () => {
        const place = at('m1-9-11', { top: { block: 2, offset: 0 }, answered: reader() });
        const r = step(place, reader([30]), matt1);
        expect(r.uncovered).toBe(30);
        expect(r.place).toMatchObject({ passageId: 'm1-9-11', top: { block: 2, offset: 0 } });
    });

    it('the target is the lowest verse added, not the lowest selected', () => {
        const place = at('m1-1', { answered: reader([1]) });
        expect(step(place, reader([1, 9]), matt1).place.passageId).toBe('m1-9-11');
    });

    it('waits for the chapter\'s entries before answering within it', () => {
        const place = at('m1-1', { answered: reader() });
        expect(answerReader(place, reader([9]), null).place).toBe(place);
    });

    it('a change made while unmounted is answered once from `answered`', () => {
        const saved = at('m1-1', { answered: reader([2]) });
        const first = step(saved, reader([2, 12]), matt1);
        expect(first.place.passageId).toBe('m1-12-15');
        // The same reader again, after a move by hand: nothing is answered twice
        const moved = choosePassage(first.place, 'm1-3-6');
        expect(step(moved, reader([2, 12]), matt1).place).toBe(moved);
    });

    it('a place answered for another chapter answers every selected verse', () => {
        const place = at('m1-1', { answered: reader([12], 'Luke', 3) });
        expect(step(place, reader([12]), matt1).place.passageId).toBe('m1-12-15');
    });
});

describe('R4: not following', () => {
    it('the reader changes nothing, in the chapter or out of it', () => {
        const place = at('m1-3-6', { following: false, top: { block: 9, offset: 3 }, answered: reader() });
        expect(step(place, reader([12]), matt1).place).toBe(place);
        expect(step(place, reader([], 'Luke', 3), matt1).place).toBe(place);
    });

    it('the line under the bar names the selected passage, or the reader\'s chapter', () => {
        const place = at('m1-3-6', { following: false });
        expect(readerLine(place, reader([12]), matt1)).toEqual({ kind: 'selected', passageId: 'm1-12-15' });
        // A selection that covers the passage being read needs no line, even if it covers others
        expect(readerLine(place, reader([6]), matt1)).toBeNull();
        expect(readerLine(place, reader([]), matt1)).toBeNull();
        expect(readerLine(place, reader([], 'Luke', 3), matt1)).toEqual({ kind: 'elsewhere' });
        expect(readerLine({ ...place, following: true }, reader([12]), matt1)).toBeNull();
    });
});

describe('R5: moving by hand', () => {
    it('goes to the passage from its top, closes the outline and keeps Following', () => {
        const place = at('m1-1', { outline: true, top: { block: 2, offset: 4 } });
        expect(choosePassage(place, 'm1-9-11')).toMatchObject({ passageId: 'm1-9-11', outline: false, top: null, following: true });
        expect(choosePassage({ ...place, following: false }, 'm1-2').following).toBe(false);
    });

    it('the outline row of the passage being read goes back to its place', () => {
        const place = at('m1-1', { outline: true, top: { block: 2, offset: 4 } });
        expect(choosePassage(place, 'm1-1')).toEqual({ ...place, outline: false });
    });
});

describe('R6: Follow on, and Go there', () => {
    it('turning Follow on goes to the passage covering the selection', () => {
        const place = at('m1-3-6', { following: false, answered: reader() });
        expect(joinReader(place, reader([12]), matt1, true)).toMatchObject({ following: true, passageId: 'm1-12-15', top: null, answered: reader([12]) });
    });

    it('Go there goes and leaves Following off', () => {
        const place = at('m1-3-6', { following: false });
        expect(joinReader(place, reader([12]), matt1, false)).toMatchObject({ following: false, passageId: 'm1-12-15' });
    });

    it('stays when the selection covers the passage being read, or nothing is selected', () => {
        const place = at('m1-3-6', { following: false, top: { block: 3, offset: 1 } });
        expect(joinReader(place, reader([6]), matt1, true)).toMatchObject({ following: true, passageId: 'm1-3-6', top: { block: 3, offset: 1 } });
        expect(joinReader(place, reader([]), matt1, true)).toMatchObject({ passageId: 'm1-3-6', top: { block: 3, offset: 1 } });
        expect(joinReader(place, reader([30]), matt1, true).passageId).toBe('m1-3-6');
    });

    it('with the reader in another chapter, goes there as R1', () => {
        const place = at('m1-3-6', { following: false });
        const joined = joinReader(place, reader([8], 'Luke', 3), matt1, true);
        expect(joined).toMatchObject({ following: true, book: 'Luke', chapter: 3, arriving: true });
        expect(resolvePassage(joined, reader([8], 'Luke', 3), luke3).passageId).toBe('l3-7-9');
        expect(joinReader(place, reader([], 'Luke', 3), matt1, false)).toMatchObject({ following: false, book: 'Luke', chapter: 3 });
    });
});

describe('a selection that mixes covered and uncovered verses', () => {
    // Gaps between passages, a boundary verse, a passage from the previous chapter over verses 1-2, two entries on
    // verse 14 as John 1:14 has, and nothing past 14; no real chapter's shape (since #546 no chapter the Catena
    // covers has a verse that no passage covers)
    const gaps = [P('g-prev', 'Mark.1.44', 'Mark.2.2'), P('g-1-3', 'Mark.2.1', 'Mark.2.3'), P('g-4', 'Mark.2.4'), P('g-6-8', 'Mark.2.6', 'Mark.2.8'), P('g-8-10', 'Mark.2.8', 'Mark.2.10'), P('g-13-14', 'Mark.2.13', 'Mark.2.14'), P('g-14a', 'Mark.2.14'), P('g-14b', 'Mark.2.14')];
    const mark = (verses: number[]) => reader(verses, 'Mark', 2);
    const in2 = (id: string | null, more: Partial<CommentaryPlace> = {}) => at(id, { book: 'Mark', chapter: 2, ...more });

    it('Go there and Follow on go to exactly the passage the line names, and stay where it names none, for every selection of up to three verses', () => {
        const wrong: string[] = [];
        const verses = Array.from({ length: 16 }, (_, i) => i + 1);
        const selections = verses.flatMap((a) => [[a], ...verses.filter((b) => b > a).flatMap((b) => [[a, b], ...verses.filter((c) => c > b).map((c) => [a, b, c])])]);
        const covers = (p: Passage, sel: number[]) => { const [from, to] = passageSpan(p, 'Mark', 2); return sel.some((v) => v >= from && v <= to); };
        const top = { block: 4, offset: 9 };
        for (const current of gaps) {
            for (const sel of selections) {
                const place = in2(current.id, { following: false, top });
                const line = readerLine(place, mark(sel), gaps);
                const covered = selectedPassages(place, mark(sel), gaps);
                if (covered.length === 0 && line !== null) wrong.push(`${current.id} ${sel}: a line for a selection nothing covers`);
                // The stay rule, stated apart from the code: the passage being read if it covers a verse, else the first that does
                const expected = covers(current, sel) ? current.id : gaps.find((p) => covers(p, sel))?.id ?? current.id;
                const named = line?.kind === 'selected' ? line.passageId : current.id;
                if (named !== expected) wrong.push(`${current.id} ${sel}: line names ${named}, the rule says ${expected}`);
                for (const follow of [false, true]) {
                    const went = joinReader(place, mark(sel), gaps, follow);
                    if (went.passageId !== named || went.following !== follow) wrong.push(`${current.id} ${sel} follow=${follow}: names ${named}, goes to ${went.passageId}`);
                    if (went.passageId === current.id && went.top !== top) wrong.push(`${current.id} ${sel} follow=${follow}: stayed but lost its scroll`);
                }
                // Following, the same selection made from nothing leads to the same place
                const followed = step(in2(current.id, { answered: mark([]), top }), mark(sel), gaps).place;
                if (followed.passageId !== expected) wrong.push(`${current.id} ${sel} followed: goes to ${followed.passageId}, the rule says ${expected}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    it('with the lowest verse uncovered, the line, Go there and Follow on all take the passage covering another', () => {
        const place = in2('g-1-3', { following: false });
        expect(readerLine(place, mark([5, 9]), gaps)).toEqual({ kind: 'selected', passageId: 'g-8-10' });
        expect(joinReader(place, mark([5, 9]), gaps, false)).toMatchObject({ passageId: 'g-8-10', following: false });
        expect(joinReader(place, mark([5, 9]), gaps, true)).toMatchObject({ passageId: 'g-8-10', following: true });
        // A covered verse first and an uncovered one after: the covered one's passage, as before
        expect(joinReader(place, mark([9, 12]), gaps, false).passageId).toBe('g-8-10');
        // Two covered in different passages: the first in stored order, which the line names too
        expect(readerLine(place, mark([4, 13]), gaps)).toEqual({ kind: 'selected', passageId: 'g-4' });
        expect(joinReader(place, mark([4, 13]), gaps, false).passageId).toBe('g-4');
    });

    it('with nothing covered there is no line, and neither control moves the panel', () => {
        const place = in2('g-4', { following: false, top: { block: 2, offset: 7 } });
        expect(readerLine(place, mark([5, 11, 12]), gaps)).toBeNull();
        expect(joinReader(place, mark([5, 11, 12]), gaps, true)).toMatchObject({ passageId: 'g-4', top: { block: 2, offset: 7 }, following: true });
    });

    it('following, new verses go to the passage covering one of them, and the notice is only for new verses nothing covers', () => {
        const place = in2('g-1-3', { answered: mark([5]) });
        // Shift-extending 5 to 9 adds 6 to 9; the lowest added verse is covered, so this worked before too
        expect(step(place, mark([5, 6, 7, 8, 9]), gaps)).toMatchObject({ place: { passageId: 'g-6-8' }, uncovered: null });
        const from11 = in2('g-1-3', { answered: mark([11]) });
        expect(step(from11, mark([11, 12, 13]), gaps)).toMatchObject({ place: { passageId: 'g-13-14' }, uncovered: null });
        expect(step(in2('g-1-3', { answered: mark([]) }), mark([11, 12]), gaps)).toMatchObject({ place: { passageId: 'g-1-3' }, uncovered: 11 });
    });

    it('arriving at the chapter lands on the passage covering the selection, not the chapter\'s first', () => {
        expect(resolvePassage(in2(null), mark([5, 9]), gaps).passageId).toBe('g-8-10');
        expect(resolvePassage(in2(null), mark([5, 11]), gaps).passageId).toBe('g-prev');
        // Go there from another chapter names the chapter, then lands as arriving does
        const away = at('m1-3-6', { following: false });
        const went = joinReader(away, mark([5, 9]), matt1, false);
        expect(went).toMatchObject({ book: 'Mark', chapter: 2, arriving: true, following: false });
        expect(resolvePassage(went, mark([5, 9]), gaps).passageId).toBe('g-8-10');
    });

    it('a passage over a chapter end counts from both chapters, with a gap after it', () => {
        const ch3 = [P('b-2-27', 'Mark.2.27', 'Mark.3.2'), P('b-3-5', 'Mark.3.5', 'Mark.3.6')];
        const place = at('b-2-27', { book: 'Mark', chapter: 3, following: false });
        expect(readerLine(place, reader([3, 5], 'Mark', 3), ch3)).toEqual({ kind: 'selected', passageId: 'b-3-5' });
        expect(joinReader(place, reader([3, 5], 'Mark', 3), ch3, false).passageId).toBe('b-3-5');
        expect(readerLine(at('b-3-5', { book: 'Mark', chapter: 3, following: false }), reader([3, 2], 'Mark', 3), ch3)).toEqual({ kind: 'selected', passageId: 'b-2-27' });
        expect(resolvePassage(at(null, { book: 'Mark', chapter: 3 }), reader([4, 6], 'Mark', 3), ch3).passageId).toBe('b-3-5');
    });
});

describe('R6 stay rule (#572): the passage being read keeps the panel when it covers a relevant verse', () => {
    // John 1:14 is held by two entries; Matthew 2:7-9 and 2:9 overlap on verse 9
    const john1 = [P('j13', 'John.1.13'), P('j14a', 'John.1.14'), P('j14b', 'John.1.14'), P('j15-18', 'John.1.15', 'John.1.18')];
    const john = (verses: number[]) => reader(verses, 'John', 1);
    const inJohn = (id: string, more: Partial<CommentaryPlace> = {}) => at(id, { book: 'John', chapter: 1, ...more });
    const matt2 = [P('m2-1-2', 'Matt.2.1', 'Matt.2.2'), P('m2-7-9', 'Matt.2.7', 'Matt.2.9'), P('m2-9', 'Matt.2.9'), P('m2-10-12', 'Matt.2.10', 'Matt.2.12')];
    const m2 = (verses: number[]) => reader(verses, 'Matt', 2);
    const inM2 = (id: string, more: Partial<CommentaryPlace> = {}) => at(id, { chapter: 2, ...more });
    const top = { block: 6, offset: 12 };

    it('Follow on while reading the second of two passages on the selected verse stays, scroll and all', () => {
        const place = inJohn('j14b', { following: false, top, answered: john([]) });
        expect(readerLine(place, john([14]), john1)).toBeNull();
        expect(joinReader(place, john([14]), john1, true)).toMatchObject({ passageId: 'j14b', top, following: true });
        expect(joinReader(place, john([14]), john1, false)).toMatchObject({ passageId: 'j14b', top, following: false });
    });

    it('reading the first of them stays too', () => {
        expect(joinReader(inJohn('j14a', { following: false, top }), john([14]), john1, true)).toMatchObject({ passageId: 'j14a', top });
    });

    it('reading a passage that does not cover the selection goes to the first that does, and the line names it', () => {
        const place = inJohn('j13', { following: false, top });
        expect(readerLine(place, john([14]), john1)).toEqual({ kind: 'selected', passageId: 'j14a' });
        expect(joinReader(place, john([14]), john1, true)).toMatchObject({ passageId: 'j14a', top: null });
    });

    it('a mixed selection stays when the passage being read covers part of it', () => {
        const place = inM2('m2-9', { following: false, top });
        expect(readerLine(place, m2([9, 11]), matt2)).toBeNull();
        expect(joinReader(place, m2([9, 11]), matt2, true)).toMatchObject({ passageId: 'm2-9', top });
        // None of it under the passage being read: the first passage covering any of it
        expect(readerLine(place, m2([1, 11]), matt2)).toEqual({ kind: 'selected', passageId: 'm2-1-2' });
    });

    it('following, an added verse the passage being read covers stays, and re-selecting one does too', () => {
        expect(step(inM2('m2-9', { answered: m2([]), top }), m2([9]), matt2).place).toMatchObject({ passageId: 'm2-9', top });
        expect(step(inM2('m2-9', { answered: m2([8]), top }), m2([8, 9]), matt2).place).toMatchObject({ passageId: 'm2-9', top });
        expect(step(inJohn('j14b', { answered: john([]), top }), john([14]), john1).place).toMatchObject({ passageId: 'j14b', top });
    });

    it('following, an added verse the passage being read does not cover moves, though earlier verses are still under it', () => {
        expect(step(inM2('m2-9', { answered: m2([9]), top }), m2([8, 9]), matt2).place).toMatchObject({ passageId: 'm2-7-9', top: null });
    });

    it('a selection that only shrinks does not move the panel', () => {
        expect(step(inM2('m2-9', { answered: m2([8, 9]), top }), m2([8]), matt2).place).toMatchObject({ passageId: 'm2-9', top });
        expect(step(inM2('m2-7-9', { answered: m2([8, 9]), top }), m2([9]), matt2).place).toMatchObject({ passageId: 'm2-7-9', top });
    });

    it('an entry over a chapter end stays when read from either of its chapters', () => {
        const crossing = P('x-44', 'Mark.1.44', 'Mark.2.2');
        const ch1 = [P('x-40-45', 'Mark.1.40', 'Mark.1.45'), crossing];
        const ch2 = [P('x-1-3', 'Mark.2.1', 'Mark.2.3'), crossing];
        const from1 = at('x-44', { book: 'Mark', chapter: 1, following: false, top });
        expect(readerLine(from1, reader([45], 'Mark', 1), ch1)).toBeNull();
        expect(joinReader(from1, reader([45], 'Mark', 1), ch1, true)).toMatchObject({ passageId: 'x-44', top });
        expect(joinReader(from1, reader([40], 'Mark', 1), ch1, true).passageId).toBe('x-40-45');
        const from2 = at('x-44', { book: 'Mark', chapter: 2, following: false, top });
        expect(readerLine(from2, reader([2], 'Mark', 2), ch2)).toBeNull();
        expect(joinReader(from2, reader([2], 'Mark', 2), ch2, true)).toMatchObject({ passageId: 'x-44', top });
        expect(joinReader(from2, reader([3], 'Mark', 2), ch2, true).passageId).toBe('x-1-3');
    });
});

describe('a passage over a chapter end, read across the change of chapter', () => {
    const matt15 = [P('m15-1-6', 'Matt.15.1', 'Matt.15.6'), P('m15-32-38', 'Matt.15.32', 'Matt.15.38'), over];
    const matt16 = [over, P('m16-5-12', 'Matt.16.5', 'Matt.16.12'), P('m16-13-19', 'Matt.16.13', 'Matt.16.19')];
    const top = { block: 8, offset: 20 };
    const r15 = (...verses: number[]) => reader(verses, 'Matt', 15), r16 = (...verses: number[]) => reader(verses, 'Matt', 16);
    const listOf = (r: ReaderPlace) => (r.chapter === 15 ? matt15 : matt16);
    /** `id` being read, several paragraphs down, in the chapter `from` was answered in. */
    const reading = (id: string, from: ReaderPlace, more: Partial<CommentaryPlace> = {}) => at(id, { book: from.book, chapter: from.chapter, answered: from, top, ...more });
    /** The three ways to another chapter, each as the panel does it: the move while the old entries are in, then the new chapter's entries. */
    const ways: [string, boolean, (place: CommentaryPlace, to: ReaderPlace, old: Passage[] | null) => CommentaryPlace][] = [
        ['following', true, (place, to, old) => step(place, to, old).place],
        ['turning Follow on', false, (place, to, old) => joinReader(place, to, old, true)],
        ['Go there', false, (place, to, old) => joinReader(place, to, old, false)],
    ];
    const arrive = (id: string, from: ReaderPlace, to: ReaderPlace, [, following, go]: (typeof ways)[number], lists = listOf) =>
        step(go(reading(id, from, { following }), to, lists(from)), to, lists(to)).place;

    for (const way of ways) {
        const [name] = way;
        const following = name !== 'Go there';

        it(`${name}: a selection it covers keeps it and its scroll place, in both directions`, () => {
            expect(arrive(over.id, r15(39), r16(1), way)).toEqual(reading(over.id, r16(1), { following, left: { 'Matt.15': { passageId: over.id, top } } }));
            expect(arrive(over.id, r16(4), r15(39), way)).toEqual(reading(over.id, r15(39), { following, left: { 'Matt.16': { passageId: over.id, top } } }));
            expect(arrive(over.id, r15(39), r16(4, 5), way)).toMatchObject({ passageId: over.id, top });
        });

        it(`${name}: a selection it does not cover goes to the passage that does, from its start`, () => {
            expect(arrive(over.id, r15(39), r16(5), way)).toMatchObject({ passageId: 'm16-5-12', top: null });
            expect(arrive(over.id, r16(4), r15(1), way)).toMatchObject({ passageId: 'm15-1-6', top: null });
        });

        it(`${name}: with nothing selected arrives at the first passage, which keeps its scroll place when it is the one being read`, () => {
            expect(arrive(over.id, r15(39), r16(), way)).toMatchObject({ passageId: over.id, top });
            expect(arrive(over.id, r16(4), r15(), way)).toMatchObject({ passageId: 'm15-1-6', top: null });
            // A selection no passage covers is no better than none
            expect(arrive(over.id, r15(39), r16(30), way)).toMatchObject({ passageId: over.id, top });
            expect(arrive(over.id, r16(4), r15(20), way)).toMatchObject({ passageId: 'm15-1-6', top: null });
        });

        it(`${name}: does the same where the passage runs into another book`, () => {
            const book = P('gen-exod', 'Gen.50.22', 'Exod.1.7');
            const gen50 = [P('gen-50-1', 'Gen.50.1', 'Gen.50.21'), book], exod1 = [book, P('exod-1-8', 'Exod.1.8', 'Exod.1.22')];
            const lists = (r: ReaderPlace) => (r.book === 'Gen' ? gen50 : exod1);
            const gen = (...v: number[]) => reader(v, 'Gen', 50), exod = (...v: number[]) => reader(v, 'Exod', 1);
            expect(arrive(book.id, gen(26), exod(1), way, lists)).toMatchObject({ book: 'Exod', chapter: 1, passageId: book.id, top });
            expect(arrive(book.id, exod(7), gen(22), way, lists)).toMatchObject({ book: 'Gen', chapter: 50, passageId: book.id, top });
            expect(arrive(book.id, gen(26), exod(8), way, lists)).toMatchObject({ passageId: 'exod-1-8', top: null });
        });
    }

    it('every way, both directions, every passage and every selection of up to three verses: the passage and the scroll place are those the rule gives', () => {
        // Which verses of each chapter a passage covers, written out rather than asked of the code
        const covered: Record<number, Record<string, number[]>> = {
            15: { 'm15-1-6': [1, 2, 3, 4, 5, 6], 'm15-32-38': [32, 33, 34, 35, 36, 37, 38], [over.id]: [39] },
            16: { [over.id]: [1, 2, 3, 4], 'm16-5-12': [5, 6, 7, 8, 9, 10, 11, 12], 'm16-13-19': [13, 14, 15, 16, 17, 18, 19] },
        };
        // The ends of every passage and verses in the gaps
        const verses: Record<number, number[]> = { 15: [1, 6, 7, 20, 31, 32, 38, 39], 16: [1, 2, 4, 5, 12, 13, 19, 20, 28] };
        const upTo3 = (all: number[]) => [[], ...all.flatMap((a) => [[a], ...all.filter((b) => b > a).flatMap((b) => [[a, b], ...all.filter((c) => c > b).map((c) => [a, b, c])])])];
        const wrong: string[] = [];
        let cases = 0;
        for (const [from, to] of [[15, 16], [16, 15]]) {
            const ids = Object.keys(covered[to]);
            for (const current of Object.keys(covered[from])) {
                for (const sel of upTo3(verses[to])) {
                    const has = (id: string) => sel.some((v) => covered[to][id]?.includes(v));
                    const expected = has(current) ? current : ids.find(has) ?? ids[0];
                    for (const way of ways) {
                        cases++;
                        const went = arrive(current, reader([], 'Matt', from), reader(sel, 'Matt', to), way);
                        const where = `${way[0]}, ${current} ${from} to ${to}:${sel}`;
                        if (went.passageId !== expected) wrong.push(`${where}: goes to ${went.passageId}, the rule says ${expected}`);
                        else if (went.top !== (expected === current ? top : null)) wrong.push(`${where}: on ${expected} with top ${JSON.stringify(went.top)}`);
                        if (went.arriving || went.chapter !== to) wrong.push(`${where}: not settled in chapter ${to}`);
                    }
                }
            }
        }
        // 93 selections in chapter 15 and 130 in chapter 16, three passages read, three ways
        expect(cases).toBe((93 + 130) * 3 * 3);
        expect(wrong).toEqual([]);
    });

    it('is remembered through a second change of chapter before any entries arrive', () => {
        for (const [, following, go] of ways) {
            const through17 = go(reading(over.id, r15(39), { following }), reader([], 'Matt', 17), matt15);
            expect(through17.chapter).toBe(17);
            expect(step(go(through17, r16(2), null), r16(2), matt16).place).toMatchObject({ chapter: 16, passageId: over.id, top });
            const thereAndBack = go(go(reading(over.id, r15(39), { following }), r16(), matt15), r15(39), null);
            expect(step(thereAndBack, r15(39), matt15).place).toMatchObject({ chapter: 15, passageId: over.id, top });
        }
    });

    it('answers a selection changed after the move and before the entries', () => {
        const waiting = answerReader(reading(over.id, r15(39)), r16(), matt15).place;
        expect(answerReader(waiting, r16(3), null).place).toBe(waiting);
        expect(step(waiting, r16(3), matt16).place).toMatchObject({ passageId: over.id, top, answered: r16(3) });
        expect(step(waiting, r16(6), matt16).place).toMatchObject({ passageId: 'm16-5-12', top: null });
    });

    it('is forgotten in a chapter with no entries', () => {
        const none = arrive(over.id, r15(39), reader([1], 'Matt', 17), ways[0], (r) => (r.chapter === 17 ? [] : listOf(r)));
        expect(none).toMatchObject({ chapter: 17, passageId: null, top: null });
        const back = step(none, r16(1), []).place;
        expect(step(back, r16(1), matt16).place).toMatchObject({ passageId: over.id, top: null });
    });

    it('is forgotten for another commentary, though that one uses the same id', () => {
        const waiting = answerReader(reading(over.id, r15(39)), r16(1), matt15).place;
        const chosen = chooseResource(waiting, 'haydock');
        expect(chosen).toMatchObject({ passageId: null, top: null });
        expect(resolvePassage(chosen, r16(1), matt16)).toMatchObject({ passageId: over.id, top: null });
        expect(chooseResource(waiting, waiting.resourceId!)).toBe(waiting);
    });

    it('once arrived, a passage chosen by hand stays, and so does one in a place saved without the flag', () => {
        const arrived = arrive(over.id, r15(39), r16(1), ways[0]);
        const byHand = choosePassage(arrived, 'm16-13-19');
        expect(resolvePassage(byHand, r16(1), matt16)).toBe(byHand);
        const { arriving: _, ...older } = reading('m16-13-19', r16(1));
        expect(resolvePassage(older, r16(1), matt16)).toBe(older);
    });

    it('has no line under the bar for a selection it covers in the new chapter', () => {
        const went = arrive(over.id, r15(39), r16(1), ways[2]);
        expect(went.following).toBe(false);
        expect(readerLine(went, r16(1), matt16)).toBeNull();
        expect(readerLine(went, r16(5), matt16)).toEqual({ kind: 'selected', passageId: 'm16-5-12' });
    });
});

describe('the place in a chapter is kept while the reader is in others (#635)', () => {
    const top = { block: 7, offset: 31 }, later = { block: 2, offset: 8 };
    const lists: Record<string, Passage[]> = { 'Matt.1': matt1, 'Luke.3': luke3, 'Isa.7': [] };
    /** The reader goes through the chapters one after another, each one's entries coming in before the next. */
    const travel = (place: CommentaryPlace, ...stops: ReaderPlace[]) => stops.reduce((p, r) => {
        const key = (x: { book: string; chapter: number }) => `${x.book}.${x.chapter}`;
        const gone = p.following ? answerReader(p, r, lists[key(p)]).place : joinReader(p, r, lists[key(p)], false);
        return step(gone, r, lists[key(r)]).place;
    }, place);
    const reading = (more: Partial<CommentaryPlace> = {}) => at('m1-3-6', { answered: reader(), top, ...more });
    const wentTo = (verse: number, asked = true, nth = 1) => ({ verse, asked, nth });

    it('following, out and back comes back to the passage and the line: one chapter on, a book it has nothing on, and both', () => {
        for (const stops of [[reader([], 'Luke', 3)], [reader([], 'Isa', 7)], [reader([], 'Luke', 3), reader([], 'Isa', 7)]]) {
            expect(travel(reading(), ...stops, reader())).toMatchObject({ chapter: 1, passageId: 'm1-3-6', top, arriving: false });
        }
    });

    it('and the same by Go there, with Follow off', () => {
        expect(travel(reading({ following: false }), reader([], 'Luke', 3), reader())).toMatchObject({ following: false, passageId: 'm1-3-6', top });
    });

    it('each chapter has its own, and the latest counts', () => {
        const inLuke = { ...travel(reading(), reader([], 'Luke', 3)), passageId: 'l3-7-9', top: later };
        const back = travel(inLuke, reader());
        expect(back).toMatchObject({ passageId: 'm1-3-6', top });
        expect(travel(back, reader([], 'Luke', 3))).toMatchObject({ passageId: 'l3-7-9', top: later });
        const on = travel({ ...back, passageId: 'm1-9-11', top: later }, reader([], 'Luke', 3), reader());
        expect(on).toMatchObject({ passageId: 'm1-9-11', top: later });
    });

    it('a chapter passed through before its entries came does not get the place of the one before it', () => {
        const passing = answerReader(reading(), reader([], 'Luke', 3), matt1).place;
        const further = answerReader(passing, reader([], 'Isa', 7), null).place;
        expect(Object.keys(further.left!)).toEqual(['Matt.1']);
        expect(travel(step(further, reader([], 'Isa', 7), []).place, reader([], 'Luke', 3))).toMatchObject({ passageId: 'l3-1-6', top: null });
    });

    it('a verse selected, or one the reader asked for, comes before it, unless it lies in that passage', () => {
        const away = travel(reading(), reader([], 'Luke', 3));
        expect(travel(away, reader([12]))).toMatchObject({ passageId: 'm1-12-15', top: null });
        expect(travel(away, reader([4]))).toMatchObject({ passageId: 'm1-3-6', top });
        expect(travel(away, { ...reader(), wentTo: wentTo(12) })).toMatchObject({ passageId: 'm1-12-15', top: null });
        expect(travel(away, { ...reader(), wentTo: wentTo(4) })).toMatchObject({ passageId: 'm1-3-6', top });
        // The browser's Back to an address with a verse in it is a return
        expect(travel(away, { ...reader(), wentTo: wentTo(12, false) })).toMatchObject({ passageId: 'm1-3-6', top });
    });

    it('a passage the commentary no longer has is no place', () => {
        const away = travel(reading({ passageId: 'gone' }), reader([], 'Luke', 3));
        expect(travel(away, reader())).toMatchObject({ passageId: 'm1-1', top: null });
    });

    it('is not carried to another commentary', () => {
        const away = travel(reading(), reader([], 'Luke', 3));
        expect(chooseResource(away, 'haydock').left).toBeUndefined();
    });
});

describe('a verse the reader has gone to without selecting it (#635)', () => {
    const wentTo = (verse: number, asked = true, nth = 1) => ({ ...reader(), wentTo: { verse, asked, nth } });
    const top = { block: 7, offset: 31 };

    it('is where a commentary opened on it begins, asked for or not', () => {
        for (const asked of [true, false]) expect(step(newPlace(wentTo(12, asked)), wentTo(12, asked), matt1).place).toMatchObject({ passageId: 'm1-12-15', top: null });
        expect(step(newPlace(wentTo(30)), wentTo(30), matt1).place.passageId).toBe('m1-1');
    });

    it('a verse selected since then comes first', () => {
        const both = { ...wentTo(12), verses: [3] };
        expect(step(newPlace(both), both, matt1).place.passageId).toBe('m1-3-6');
    });

    it('following, asked for in the chapter on show, it moves the panel as a selected verse does, once each time', () => {
        const place = at('m1-1', { answered: reader(), top });
        const went = step(place, wentTo(12), matt1).place;
        expect(went).toMatchObject({ passageId: 'm1-12-15', top: null });
        const byHand = { ...choosePassage(went, 'm1-9-11'), top };
        expect(step(byHand, wentTo(12), matt1).place).toBe(byHand);
        expect(step(byHand, { ...wentTo(12), verses: [10] }, matt1).place).toMatchObject({ passageId: 'm1-9-11', top });
        expect(step(byHand, wentTo(12, true, 2), matt1).place.passageId).toBe('m1-12-15');
    });

    it('is answered once: a verse selected and cleared since does not bring the panel back to it', () => {
        const went = step(at('m1-1', { answered: reader(), top }), wentTo(12), matt1).place;
        const byHand = { ...choosePassage(went, 'm1-9-11'), top };
        const chosen = step(byHand, { ...wentTo(12), verses: [10] }, matt1).place;
        expect(step(chosen, wentTo(12), matt1).place).toMatchObject({ passageId: 'm1-9-11', top });
    });

    it('with a verse selected as well while the panel was away, the selected one leads', () => {
        const place = at('m1-1', { answered: reader(), top });
        expect(step(place, { ...wentTo(3), verses: [12] }, matt1).place.passageId).toBe('m1-12-15');
    });

    it('of two passages on the verse, the one the chapter was left at, at its line', () => {
        const two = [P('a', 'Matt.1.14'), P('b', 'Matt.1.14')];
        const away = step(answerReader(at('b', { answered: reader(), top }), reader([], 'Luke', 3), two).place, reader([], 'Luke', 3), luke3).place;
        const back = answerReader(away, wentTo(14), luke3).place;
        expect(step(back, wentTo(14), two).place).toMatchObject({ passageId: 'b', top });
    });

    it('a verse of the passage being read moves nothing, and one no passage covers is named', () => {
        const place = at('m1-12-15', { answered: reader(), top });
        expect(step(place, wentTo(13), matt1)).toMatchObject({ place: { passageId: 'm1-12-15', top }, uncovered: null });
        expect(step(place, wentTo(30), matt1)).toMatchObject({ place: { passageId: 'm1-12-15', top }, uncovered: 30 });
        // A chapter with nothing at all says so itself
        expect(step(newPlace(wentTo(1)), wentTo(1), []).uncovered).toBeNull();
    });

    it('a reference followed inside the chapter moves nothing, and neither does any with Follow off', () => {
        const place = at('m1-1', { answered: reader(), top });
        expect(step(place, wentTo(12, false), matt1).place).toMatchObject({ passageId: 'm1-1', top });
        const off = at('m1-1', { answered: reader(), top, following: false });
        expect(step(off, wentTo(12), matt1).place).toBe(off);
    });
});

describe('R7: another commentary', () => {
    it('drops the passage and its scroll place and resolves it in the new one', () => {
        const place = at('m1-12-15', { top: { block: 1, offset: 1 } });
        const chosen = chooseResource(place, 'haydock');
        expect(chosen).toMatchObject({ resourceId: 'haydock', passageId: null, top: null, outline: false });
        expect(resolvePassage(chosen, reader([9]), matt1).passageId).toBe('m1-9-11');
        expect(chooseResource(chosen, 'haydock')).toBe(chosen);
    });

    it('keeps the outline it was chosen from open, after the passage is resolved too', () => {
        const chosen = chooseResource(at('m1-12-15', { top: { block: 1, offset: 1 }, outline: true }), 'haydock');
        expect(chosen).toMatchObject({ resourceId: 'haydock', passageId: null, top: null, outline: true });
        expect(resolvePassage(chosen, reader([9]), matt1)).toMatchObject({ passageId: 'm1-9-11', outline: true });
    });

    it('uses the reader\'s verses only when the reader is in the panel\'s chapter', () => {
        const chosen = chooseResource(at('m1-12-15', { following: false }), 'haydock');
        expect(resolvePassage(chosen, reader([9], 'Luke', 3), matt1).passageId).toBe('m1-1');
    });
});

describe('saving', () => {
    it('sees a change in any field, and none in a copy', () => {
        const a = at('m1-1', { answered: reader([2]), top: { block: 1, offset: 2 } });
        expect(samePlace(a, null)).toBe(false);
        expect(samePlace(a, { ...a, answered: reader([2]), top: { block: 1, offset: 2 } })).toBe(true);
        expect(samePlace({ ...a, top: { block: 1, offset: 3 } }, a)).toBe(false);
        expect(samePlace({ ...a, top: null }, a)).toBe(false);
        expect(samePlace({ ...a, top: { block: 1, offset: 2, height: 90 } }, a)).toBe(false);
        expect(samePlace({ ...a, passageId: 'm1-2' }, a)).toBe(false);
        expect(samePlace({ ...a, answered: reader([2, 3]) }, a)).toBe(false);
        expect(samePlace({ ...a, following: false }, a)).toBe(false);
        expect(samePlace({ ...a, left: { 'Luke.3': { passageId: 'l3-1-6', top: null } } }, a)).toBe(false);
        expect(samePlace({ ...a, arriving: true }, a)).toBe(false);
        // A place saved before the flag existed is one that has arrived
        expect(samePlace({ ...a, arriving: undefined }, a)).toBe(true);
    });
});

describe('taking back the last change (the second click of a double-click)', () => {
    const left = at('m1-12-15', { top: { block: 7, offset: 40 }, answered: reader([]) });
    const moved = step(left, reader([1]), matt1).place;

    it('goes back to the place the move left, top included, when the verses are as before the move', () => {
        expect(moved.passageId).toBe('m1-1');
        expect(takeBack(moved, reader([]), { left, verses: [] })).toEqual({ ...left, answered: reader([]) });
    });

    it('does nothing for any other change', () => {
        expect(takeBack(moved, reader([1, 2]), { left, verses: [] })).toBeNull();
        expect(takeBack(moved, reader([], 'Luke', 3), { left, verses: [] })).toBeNull();
        expect(takeBack({ ...moved, following: false }, reader([]), { left, verses: [] })).toBeNull();
        expect(takeBack({ ...moved, chapter: 2 }, reader([], 'Matt', 2), { left, verses: [] })).toBeNull();
    });

    it('puts back a change that did not move the panel, with the verses it had', () => {
        const by = at('m1-9-11', { top: { block: 2, offset: 3 }, answered: reader([12]) });
        const cleared = step(by, reader([]), matt1).place;
        expect(cleared.passageId).toBe('m1-9-11');
        expect(takeBack(cleared, reader([12]), { left: by, verses: [12] })).toEqual({ ...by, answered: reader([12]) });
    });

    it('matches the verses whatever their order', () => {
        const from = { ...left, answered: reader([3, 12]) };
        expect(takeBack(moved, reader([12, 3]), { left: from, verses: [3, 12] })?.passageId).toBe('m1-12-15');
    });
});

describe('rangeLabel', () => {
    it('names a verse, a range in a chapter, and a range over a chapter end as before', () => {
        expect(rangeLabel('John.1.14', 'John.1.14')).toBe('John 1:14');
        expect(rangeLabel('Matt.1.3', 'Matt.1.6')).toBe('Matthew 1:3-6');
        expect(rangeLabel('Matt.15.39', 'Matt.16.4')).toBe('Matthew 15:39-16:4');
    });

    it('names the end book when a range runs into another book, even at the same chapter number', () => {
        expect(rangeLabel('Gen.50.22', 'Exod.1.7')).toBe('Genesis 50:22-Exodus 1:7');
        expect(rangeLabel('Gen.1.30', 'Exod.1.2')).toBe('Genesis 1:30-Exodus 1:2');
    });
});

describe('passage names', () => {
    const base = (p: Passage) => `${p.startRef}-${p.endRef}`;
    it('names each entry of a range held more than once by its place among them, in stored order', () => {
        const list = [P('a', 'John.1.13'), P('x', 'John.1.14'), P('y', 'John.1.14'), P('b', 'John.1.14', 'John.1.15'), P('z', 'John.1.14'), P('c', 'John.1.16')];
        const names = passageNames(list, base);
        expect([...names.entries()]).toEqual([
            ['a', 'John.1.13-John.1.13'],
            ['x', 'John.1.14-John.1.14 (1 of 3)'],
            ['y', 'John.1.14-John.1.14 (2 of 3)'],
            ['b', 'John.1.14-John.1.15'],
            ['z', 'John.1.14-John.1.14 (3 of 3)'],
            ['c', 'John.1.16-John.1.16'],
        ]);
    });

    it('goes by the range, not the ids or the base name', () => {
        const names = passageNames([P('same', 'Mark.2.1'), P('same_2', 'Mark.2.2'), P('q', 'Mark.2.3'), P('r', 'Mark.2.3')], () => 'Mark 2');
        expect([...names.values()]).toEqual(['Mark 2', 'Mark 2', 'Mark 2 (1 of 2)', 'Mark 2 (2 of 2)']);
    });
});

describe('lemmaPreview', () => {
    it('returns a short lemma whole', () => {
        expect(lemmaPreview('In the beginning was the Word.')).toBe('In the beginning was the Word.');
        expect(lemmaPreview('a'.repeat(110))).toBe('a'.repeat(110));
    });

    it('cuts a long one on a whole word, with an ellipsis', () => {
        const long = 'And Jesus himself began to be about thirty years of age, being (as was supposed) the son of Joseph, which was the son of Heli, which was the son of Matthat.';
        const cut = lemmaPreview(long);
        expect(cut.endsWith('…')).toBe(true);
        const body = cut.slice(0, -1);
        expect(body.length).toBeLessThanOrEqual(110);
        expect(long.startsWith(body)).toBe(true);
        expect(long[body.length]).toMatch(/[\s,]/);
        expect(body).not.toMatch(/[\s,]$/);
    });

    it('never leaves a space or a comma before the ellipsis', () => {
        const comma = `${'word '.repeat(20)}tail, and more words to cut away here`;
        for (const text of [comma, `${'x'.repeat(104)}, more and more`, `${'y '.repeat(60)}`]) expect(lemmaPreview(text)).not.toMatch(/[\s,]…$/);
    });

    it('cuts a word with no space in reach at the limit', () => {
        expect(lemmaPreview('z'.repeat(200))).toBe(`${'z'.repeat(110)}…`);
    });
});
