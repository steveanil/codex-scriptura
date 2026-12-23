import { describe, expect, it } from 'vitest';
import { FUNCTION_WORDS, countsOccurrences, onlyFunctionWords } from './strongs-tagging';

describe("what a Strong's tagging supports (issue #576)", () => {
    it('only a tagging per word can count occurrences', () => {
        expect([undefined, 'word', 'word-type', 'verse'].map((t) => countsOccurrences(t as Parameters<typeof countsOccurrences>[0]))).toEqual([true, true, false, false]);
    });

    it('knows text made of function words alone, in any case, spacing or apostrophe', () => {
        for (const text of ['the', 'And', ' of ', 'of the', 'Thou shalt', 'in, to']) expect(onlyFunctionWords(text), text).toBe(true);
        for (const text of ['the earth', 'God', 'mother-in-law', 'it’s', '', '  ', '...']) expect(onlyFunctionWords(text), text).toBe(false);
    });

    it('holds lower-case single words, and none that carries its own original', () => {
        expect([...FUNCTION_WORDS].filter((w) => !/^[a-z]+$/.test(w))).toEqual([]);
        // Content words, and small words measured to be sound: they keep their numbers on display
        const kept = 'god lord earth son king house love said came made one two not no all every this these which whom what upon under before because until behold also why nothing neither'.split(' ');
        expect(kept.filter((w) => FUNCTION_WORDS.has(w))).toEqual([]);
        expect('the and of in to a he his is shall that'.split(' ').filter((w) => !FUNCTION_WORDS.has(w))).toEqual([]);
    });
});
