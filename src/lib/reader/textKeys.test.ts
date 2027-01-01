// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { extendTo, passageOf, selectionMessage, verseByKey, verseControls, verseName, verseOf, withRange } from './textKeys';

const flow = document.createElement('div');
flow.className = 'verse-flow';
flow.innerHTML = `
    <span class="verse" data-verse="1"><sup class="verse-num" role="button">1</sup> In the <mark class="entity">beginning</mark></span>
    <span class="verse" data-verse="2"><sup class="verse-num" role="button">2</sup> And <mark class="entity" role="button" id="name">God</mark><sup class="fn-call" role="button" id="note">a</sup> said<span class="verse-badges"><span class="xref-indicator" role="button" id="badge">3</span></span></span>
    <div class="xref-row"><span>Cross-refs</span><button id="pill">John 1:1</button><a href="/graph" id="graph">graph</a></div>
    <div class="verse-notes"><button id="ref">John 1</button></div>
    <span class="verse" data-verse="3"><sup class="verse-num" role="button">3</sup> Let there be light</span>`;
const verse = (n: number) => flow.querySelector<HTMLElement>(`.verse[data-verse="${n}"]`)!;
const el = (id: string) => flow.querySelector(`#${id}`)!;

describe('finding the way through the text', () => {
    it('a control in a verse and one in a row under it belong to that verse', () => {
        for (const id of ['name', 'note', 'badge', 'pill', 'graph', 'ref']) expect(verseOf(el(id))).toBe(verse(2));
        expect(verseOf(verse(3).firstElementChild!)).toBe(verse(3));
        expect(verseOf(flow)).toBeNull();
    });

    it('lists a verse\'s controls in reading order, its open rows last, and only names that open something', () => {
        expect(verseControls(verse(2)).map((e) => e.id || e.className)).toEqual(['verse-num', 'name', 'note', 'badge', 'pill', 'graph', 'ref']);
        expect(verseControls(verse(1)).map((e) => e.className)).toEqual(['verse-num']);
        expect(verseControls(verse(3))).toHaveLength(1);
    });

    it('goes to the next, previous, first and last verse, and nowhere past either end', () => {
        const from = (n: number, key: string) => verseByKey(flow, verse(n), key)?.dataset.verse ?? null;
        expect([from(1, 'ArrowDown'), from(3, 'ArrowUp'), from(3, 'Home'), from(1, 'End')]).toEqual(['2', '2', '1', '3']);
        expect([from(1, 'ArrowUp'), from(3, 'ArrowDown'), from(1, 'Home'), from(3, 'End')]).toEqual([null, null, null, null]);
        expect([from(2, 'ArrowLeft'), from(2, 'PageDown'), from(2, 'a')]).toEqual([null, null, null]);
    });
});

describe('selecting a range', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ verse: i + 1 }));

    it('adds every verse between two, whichever comes first', () => {
        expect(withRange(rows, [], 3, 5)).toEqual([3, 4, 5]);
        expect(withRange(rows, [1, 10], 5, 3)).toEqual([1, 3, 4, 5, 10]);
    });

    const gap = [19, 20, 22, 23].map((verse) => ({ verse }));

    it('never has a number the edition leaves out', () => {
        expect(withRange(gap, [], 20, 23)).toEqual([20, 22, 23]);
        expect(withRange(gap, [20], 22, 22)).toEqual([20, 22]);
        expect(withRange(gap, [], 23, 21)).toEqual([22, 23]);
        expect(extendTo(gap, 22, 20, 20, [20], null).selected).toEqual([20, 22]);
    });

    it('is one passage over such a number when the verses on both sides of it are selected', () => {
        expect(passageOf(gap, [20, 22])).toEqual([20, 21, 22]);
        expect(passageOf(gap, [19, 20, 22, 23])).toEqual([19, 20, 21, 22, 23]);
        expect(passageOf(gap, [20])).toEqual([20]);
        expect(passageOf(gap, [19, 22])).toEqual([19, 22]);
        expect(passageOf(gap, [])).toEqual([]);
        // Not across two verses that are selected with one between them that is not
        expect(passageOf(rows, [3, 5])).toEqual([3, 5]);
        // A long one, and beside verses the edition joins
        expect(passageOf([{ verse: 17, verseEnd: 18 }, { verse: 22 }], [17, 18, 22])).toEqual([17, 18, 19, 20, 21, 22]);
        // A verse an update took off the page is still what the reader selected
        expect(passageOf(gap, [20, 40])).toEqual([20, 40]);
    });

    it('takes a joined verse whole', () => {
        const joined = [{ verse: 14 }, { verse: 15, verseEnd: 16 }, { verse: 17 }];
        expect(withRange(joined, [], 15, 15)).toEqual([15, 16]);
        expect(withRange(joined, [], 14, 15)).toEqual([14, 15, 16]);
        expect(passageOf(joined, [14, 15, 16])).toEqual([14, 15, 16]);
        const e = extendTo(joined, 17, 15, 15, [15, 16], null);
        expect(e.selected).toEqual([15, 16, 17]);
        expect(extendTo(joined, 15, 17, 17, e.selected, e).selected).toEqual([15, 16]);
    });

    it('grows and shrinks from the verse selected last, through it to the other side', () => {
        let e = extendTo(rows, 4, 3, 3, [3], null);
        expect(e.selected).toEqual([3, 4]);
        e = extendTo(rows, 5, 4, 4, e.selected, e);
        expect(e.selected).toEqual([3, 4, 5]);
        e = extendTo(rows, 4, 5, 5, e.selected, e);
        expect(e.selected).toEqual([3, 4]);
        e = extendTo(rows, 2, 3, 3, extendTo(rows, 3, 4, 4, e.selected, e).selected, e);
        expect(e.selected).toEqual([2, 3]);
    });

    it('starts at the focus when nothing is selected, or when the last verse no longer is', () => {
        expect(extendTo(rows, 11, 10, null, [], null).selected).toEqual([10, 11]);
        expect(extendTo(rows, 11, 10, 3, [], null).selected).toEqual([10, 11]);
        expect(extendTo(rows, 11, 10, 3, [7], null).selected).toEqual([7, 10, 11]);
    });

    it('reaches from the verse last selected when the focus has moved on since, as a Shift+click does', () => {
        expect(extendTo(rows, 6, 5, 3, [3], null).selected).toEqual([3, 4, 5, 6]);
    });

    it('never takes back what was selected before it, and starts anew once something else changed the selection', () => {
        const first = extendTo(rows, 4, 3, 3, [1, 3], null);
        expect(extendTo(rows, 3, 4, 4, first.selected, first).selected).toEqual([1, 3]);
        const later = extendTo(rows, 8, 7, 7, [7], first);
        expect(later.anchor).toBe(7);
        expect(later.selected).toEqual([7, 8]);
    });
});

describe('saying it', () => {
    it.each([
        [[], 'Selection cleared'],
        [[3], 'Verse 3 selected'],
        [[3, 4, 5], 'Verses 3 to 5 selected'],
        [[3, 5], 'Verses 3 and 5 selected'],
        [[3, 5, 6, 7, 9], 'Verses 3, 5 to 7 and 9 selected'],
        [[1, 3, 5, 7], '4 verses selected'],
    ])('%j is "%s"', (selected, words) => expect(selectionMessage(selected, selected)).toBe(words));

    it('says the passage and counts the verses there are', () => {
        expect(selectionMessage([20, 22], [20, 21, 22])).toBe('Verses 20 to 22 selected');
        expect(selectionMessage([2, 4, 6, 8, 10], [2, 4, 6, 7, 8, 10])).toBe('5 verses selected');
    });

    it('names a verse, and verses the edition joins', () => {
        expect(verseName({ verse: 3 })).toBe('Verse 3');
        expect(verseName({ verse: 15, verseEnd: 16 })).toBe('Verses 15 to 16');
    });

    it('names what a verse carries, and what was done to a selection', () => {
        expect(verseName({ verse: 3 }, { highlighted: true, note: true })).toBe('Verse 3, highlighted, has a note');
        expect(verseName({ verse: 3 }, { note: true })).toBe('Verse 3, has a note');
        expect(selectionMessage([3], [3], 'highlighted')).toBe('Verse 3 highlighted');
        expect(selectionMessage([3, 4, 5], [3, 4, 5], 'highlighted')).toBe('Verses 3 to 5 highlighted');
    });
});
