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

    it('following, a reader in another chapter takes the panel there and clears its place in the old one', () => {
        const from = at('m1-12-15', { top: { block: 3, offset: 5 }, outline: true });
        const { place } = step(from, reader([], 'Luke', 3), matt1);
        expect(place).toMatchObject({ book: 'Luke', chapter: 3, passageId: null, top: null, outline: false, answered: reader([], 'Luke', 3) });
        expect(step(place, reader([], 'Luke', 3), luke3).place.passageId).toBe('l3-1-6');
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

    it('a verse on a boundary goes to the first of its two passages', () => {
        expect(step(at('m1-1', { answered: reader() }), reader([6]), matt1).place.passageId).toBe('m1-3-6');
        expect(step(at('m1-6-8', { answered: reader() }), reader([6]), matt1).place.passageId).toBe('m1-3-6');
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
        expect(joined).toMatchObject({ following: true, book: 'Luke', chapter: 3, passageId: null });
        expect(resolvePassage(joined, reader([8], 'Luke', 3), luke3).passageId).toBe('l3-7-9');
        expect(joinReader(place, reader([], 'Luke', 3), matt1, false)).toMatchObject({ following: false, book: 'Luke', chapter: 3 });
    });
});

describe('a selection that mixes covered and uncovered verses', () => {
    // Gaps between passages, a boundary verse, and nothing past 14; no real chapter's shape (since #546 no chapter the
    // Catena covers has a verse that no passage covers)
    const gaps = [P('g-1-3', 'Mark.2.1', 'Mark.2.3'), P('g-4', 'Mark.2.4'), P('g-6-8', 'Mark.2.6', 'Mark.2.8'), P('g-8-10', 'Mark.2.8', 'Mark.2.10'), P('g-13-14', 'Mark.2.13', 'Mark.2.14')];
    const mark = (verses: number[]) => reader(verses, 'Mark', 2);
    const in2 = (id: string | null, more: Partial<CommentaryPlace> = {}) => at(id, { book: 'Mark', chapter: 2, ...more });

    it('Go there goes to exactly the passage the line names, for every selection of up to three verses', () => {
        const wrong: string[] = [];
        const verses = Array.from({ length: 16 }, (_, i) => i + 1);
        const selections = verses.flatMap((a) => [[a], ...verses.filter((b) => b > a).flatMap((b) => [[a, b], ...verses.filter((c) => c > b).map((c) => [a, b, c])])]);
        for (const current of gaps) {
            for (const sel of selections) {
                const place = in2(current.id, { following: false });
                const line = readerLine(place, mark(sel), gaps);
                const covered = selectedPassages(place, mark(sel), gaps);
                if (covered.length === 0 && line !== null) wrong.push(`${current.id} ${sel}: a line for a selection nothing covers`);
                if (line?.kind !== 'selected') continue;
                const went = joinReader(place, mark(sel), gaps, false);
                if (went.passageId !== line.passageId || went.following) wrong.push(`${current.id} ${sel}: names ${line.passageId}, goes to ${went.passageId}`);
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
        expect(resolvePassage(in2(null), mark([5, 11]), gaps).passageId).toBe('g-1-3');
        // Go there from another chapter names the chapter, then lands as arriving does
        const away = at('m1-3-6', { following: false });
        const went = joinReader(away, mark([5, 9]), matt1, false);
        expect(went).toMatchObject({ book: 'Mark', chapter: 2, passageId: null, following: false });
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
        expect(samePlace({ ...a, passageId: 'm1-2' }, a)).toBe(false);
        expect(samePlace({ ...a, answered: reader([2, 3]) }, a)).toBe(false);
        expect(samePlace({ ...a, following: false }, a)).toBe(false);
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
