import { describe, expect, it } from 'vitest';
import { FUNCTION_WORDS, FUNCTION_WORD_RENDERINGS, UNMARKED_NUMBERS, countsOccurrences, onlyFunctionWords, rendersNumber } from './strongs-tagging';

describe("what a Strong's tagging supports (issue #576)", () => {
    it('only a tagging per word can count occurrences', () => {
        expect([undefined, 'word', 'word-type', 'verse'].map((t) => countsOccurrences(t as Parameters<typeof countsOccurrences>[0]))).toEqual([true, true, false, false]);
    });

    it('knows text made of function words alone, in any case, spacing or apostrophe', () => {
        for (const text of ['the', 'And', ' of ', 'of the', 'Thou shalt', 'in, to']) expect(onlyFunctionWords(text), text).toBe(true);
        for (const text of ['the earth', 'God', 'mother-in-law', 'it’s', '', '  ', '...']) expect(onlyFunctionWords(text), text).toBe(false);
    });

    it('judges a small word together with its number', () => {
        // "thy will be done", against "I will go"
        expect([rendersNumber('will', 'G2307'), rendersNumber('Will', 'G2307'), rendersNumber('will', 'H3068')]).toEqual([true, true, false]);
        expect([rendersNumber('his own', 'G2398'), rendersNumber('own', 'G2398'), rendersNumber('the', 'G2307')]).toEqual([false, true, false]);
        expect(rendersNumber('God', 'H430')).toBe(true);
        // "I have overcome": the auxiliary carries the number of a real "have" beside it, too often to be shown for it
        expect(rendersNumber('have', 'G2192')).toBe(false);
    });

    it('no word renders a number that is a small word itself, a main word included', () => {
        // "delivered them up to prison": "up" carries the number of "into"
        expect([rendersNumber('up', 'G1519'), rendersNumber('good', 'G1510'), rendersNumber('left', 'H8033')]).toEqual([false, false, false]);
        // Judged number by number: "the earth" is not the object marker beside it, and stays the earth
        expect([rendersNumber('the earth', 'H853'), rendersNumber('the earth', 'H776')]).toEqual([false, true]);
    });

    it('has a number either with its small words or unmarked, and lists only small words', () => {
        expect([...FUNCTION_WORD_RENDERINGS.keys()].filter((id) => UNMARKED_NUMBERS.has(id))).toEqual([]);
        expect([...FUNCTION_WORD_RENDERINGS.values()].flatMap((words) => [...words]).filter((w) => !FUNCTION_WORDS.has(w))).toEqual([]);
        expect([...FUNCTION_WORD_RENDERINGS.keys(), ...UNMARKED_NUMBERS].filter((id) => !/^[HG][1-9]\d*$/.test(id))).toEqual([]);
    });

    it('holds lower-case single words, and none that carries its own original', () => {
        expect([...FUNCTION_WORDS].filter((w) => !/^[a-z]+$/.test(w))).toEqual([]);
        // Content words, and small words measured to be sound: they keep their numbers on display
        const kept = 'god lord earth son king house love said came made one two not no all every this these which whom what upon under before because until behold also why nothing neither'.split(' ');
        expect(kept.filter((w) => FUNCTION_WORDS.has(w))).toEqual([]);
        expect('the and of in to a he his is shall that'.split(' ').filter((w) => !FUNCTION_WORDS.has(w))).toEqual([]);
    });
});
