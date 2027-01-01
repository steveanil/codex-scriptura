import { describe, expect, it } from 'vitest';
import { shortfalls } from './strongs-coverage.js';
import { strongsPostings, withOriginalCounts } from './build-strongs-index.js';

const verses = (numbers: string[]) => numbers.map((lemmas, i) => ({ osisId: `Gen.1.${i + 1}`, lemmas }));
const short = (own: string[], original: string[]) => shortfalls(verses(own), verses(original));
const times = (n: number, lemmas: string) => Array<string>(n).fill(lemmas);

describe('how far a tagging falls short of the original (issue #599)', () => {
    it('names a number found in fewer than two thirds of its verses, with both counts', () => {
        expect(short([...times(2, 'H430 H3605'), ...times(8, 'H430')], times(10, 'H430 H3605')))
            .toEqual([{ strongsId: 'H3605', inOriginal: 10, verses: 2, held: 10 }]);
    });

    it('leaves out what a difference of text or versification explains: up to a third, or fewer than three verses', () => {
        expect(short([...times(2, 'H1'), ''], times(3, 'H1'))).toEqual([]);
        expect(short(['H1', '', ''], times(3, 'H1'))).toEqual([]);
        expect(short([...times(7, 'H1'), ...times(3, '')], times(10, 'H1'))).toEqual([]);
    });

    it('compares only verses the translation holds, and says nothing of a number the original never has', () => {
        // Two of the original's ten verses are held, and both have it
        expect(short(times(2, 'H1'), times(10, 'H1'))).toEqual([]);
        expect(short(times(9, 'G5210 H1'), times(9, 'H1'))).toEqual([]);
    });

    it('sees a word the translation has under another number, but not a chance neighbour', () => {
        const [renumbered] = short([...times(3, 'H2396'), ...times(6, 'H3169')], times(9, 'H2396'));
        expect(renumbered).toMatchObject({ strongsId: 'H2396', insteadOf: 'H3169' });
        // H1768 stands beside the missing word three times and in ten other verses the original lacks it in
        const [chance] = short([...times(4, 'H1768'), ...times(10, 'H1768')], [...times(4, 'H6853'), ...times(10, '')]);
        expect(chance).toEqual({ strongsId: 'H6853', inOriginal: 4, verses: 0, held: 4 });
    });

    it('says a number is short when another number explains only part of the gap', () => {
        // "you" under G5210 in four of the nine missing verses: together half of the original's
        const [partly] = short(['G4771', ...times(4, 'G5210'), ...times(5, '')], times(10, 'G4771'));
        expect(partly).toEqual({ strongsId: 'G4771', inOriginal: 10, verses: 1, held: 10 });
    });

    it('does not call a count short that is as high as the original\'s, though it stands on other verses', () => {
        expect(short([...times(5, ''), ...times(5, 'G681')], [...times(5, 'G681'), ...times(5, '')])).toEqual([]);
    });

    it('writes the count on the short postings, adds an empty one for a number that is missing, and touches no other', () => {
        const own = verses([...times(2, 'H430 H3605'), ...times(8, 'H430')]);
        const postings = strongsPostings(own);
        const counted = withOriginalCounts(postings, shortfalls(own, verses(times(10, 'H430 H853 H3605'))));
        expect(counted.map((p) => [p.strongsId, p.osisIds.length, p.inOriginal])).toEqual([['H430', 10, undefined], ['H853', 0, 10], ['H3605', 2, 10]]);
        expect(counted[0]).toBe(postings[0]);
        expect(withOriginalCounts(postings, [{ strongsId: 'H3605', inOriginal: 10, verses: 2, held: 10, insteadOf: 'H9' }])).toEqual(postings);
    });
});
