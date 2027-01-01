import { describe, it, expect } from 'vitest';
import { anchorShare, lemmaRecall, lemmaSets, mostlyForeign, shareBelow1000, uniformRepeats, wrongLanguage, type Anchor, type TaggedVerse } from './strongs-quality.js';

// Synthetic fixtures, not corpus data. `faulty` has the shape of the defect
// in eBible's ASV and BSB tagging (issue #562): no number below 1000, and
// "God" and "earth" credited to H8064 (heavens).
const sound: TaggedVerse[] = [
    { osisId: 'Gen.1.1', text: 'In the beginning God created the heaven and the earth.', lemmas: 'H7225 H430 H1254 H853 H8064 H776', align: '[[0,16,"H7225"],[17,20,"H430"],[21,28,"H853 H1254"],[29,39,"H8064"],[44,53,"H776"]]' },
    { osisId: 'Matt.2.2', text: 'Where is he that is born King of the Jews?', lemmas: 'G4226 G2076 G5088 G935 G2453', align: '[[0,5,"G4226"],[25,29,"G935"]]' },
];
const faulty: TaggedVerse[] = [
    { osisId: 'Gen.1.1', text: 'In the beginning God created the heavens and the earth.', lemmas: 'H8064 H1254 H7225', align: '[[0,2,"H8064"],[7,16,"H7225"],[17,20,"H8064"],[21,28,"H1254"],[33,40,"H8064"],[49,54,"H8064"]]' },
    { osisId: 'Matt.2.2', text: 'Where is he that is born King of the Jews?', lemmas: 'G4226 G5088 G2453', align: '[[0,5,"G4226"],[25,29,"G2453"]]' },
];
const reference = lemmaSets(sound);
const GOD: Anchor = { word: 'God', testament: 'OT', expected: ['H430', 'H410', 'H433', 'H426'], caseSensitive: true };
const KING: Anchor = { word: 'king', testament: 'NT', expected: ['G935'] };

describe("semantic checks of Strong's tagging reject the #562 defect shape", () => {
    it('a lost foundational lemma has no recall', () => {
        expect(lemmaRecall(sound, reference, 'H430')).toEqual({ expected: 1, carried: 1, share: 1 });
        expect(lemmaRecall(faulty, reference, 'H430')).toEqual({ expected: 1, carried: 0, share: 0 });
        expect(lemmaRecall(faulty, reference, 'G935').share).toBe(0);
    });

    it('a tagging with no number below 1000 scores zero in both testaments', () => {
        expect(shareBelow1000(sound, 'OT').share).toBeGreaterThan(0);
        expect(shareBelow1000(sound, 'NT').share).toBeGreaterThan(0);
        expect(shareBelow1000(faulty, 'OT')).toEqual({ tokens: 3, below: 0, share: 0 });
        expect(shareBelow1000(faulty, 'NT')).toEqual({ tokens: 3, below: 0, share: 0 });
    });

    it('"God" tagged as H8064 is not credited to God, and "God" is matched as a name only', () => {
        expect(anchorShare(sound, GOD)).toEqual({ spans: 1, carrying: 1, share: 1 });
        expect(anchorShare(faulty, GOD)).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(faulty, { word: 'earth', testament: 'OT', expected: ['H776'] })).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(faulty, KING)).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(sound, KING).share).toBe(1);
    });

    it('a Greek number on "God" in Genesis does not count as the right original, and is reported as the wrong language', () => {
        const greek: TaggedVerse[] = [{ ...sound[0], lemmas: 'H7225 G2316', align: '[[0,16,"H7225"],[17,20,"G2316"]]' }];
        expect(anchorShare(greek, GOD)).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(wrongLanguage(greek)).toEqual(['Gen.1.1']);
        // @ts-expect-error a Greek number cannot be listed for the Old Testament
        const wrongAnchor: Anchor = { word: 'God', testament: 'OT', expected: ['H430', 'G2316'] };
        // @ts-expect-error nor a Hebrew one for the New
        const wrongAnchorToo: Anchor = { word: 'king', testament: 'NT', expected: ['H4428', 'G935'] };
        expect([wrongAnchor, wrongAnchorToo]).toHaveLength(2);
    });

    it('a number from the other testament\'s language is found in the verse numbers or in the alignment alone', () => {
        expect(wrongLanguage(sound)).toEqual([]);
        expect(wrongLanguage([{ ...sound[1], lemmas: 'G4226 H4428' }])).toEqual(['Matt.2.2']);
        expect(wrongLanguage([{ ...sound[1], align: '[[25,29,"G935 H4428"]]' }])).toEqual(['Matt.2.2']);
    });
});

describe('numbers of another verse (issue #601)', () => {
    const verse = (osisId: string, lemmas?: string): TaggedVerse => ({ osisId, text: '', ...(lemmas ? { lemmas } : {}) });
    const original = lemmaSets([verse('Ps.51.1', 'H2603 H430 H7230'), verse('Ps.51.2', 'H3526 H5771'), verse('Ps.51.3', 'H6588 H3045')]);

    it('a verse with the numbers of the one two above is found, one with a stray number or none is not', () => {
        expect(mostlyForeign([verse('Ps.51.1', 'H1732'), verse('Ps.51.2'), verse('Ps.51.3', 'H2603 H430')], original)).toEqual(['Ps.51.1', 'Ps.51.3']);
        expect(mostlyForeign([verse('Ps.51.1', 'H2603 H430 H136'), verse('Ps.51.3', 'H6588 H1'), verse('Tob.1.1', 'H1')], original)).toEqual([]);
    });
});

describe('how a tagging repeats itself (issue #576)', () => {
    const verse = (align: string): TaggedVerse => ({ osisId: 'Gen.1.1', text: 'the God of the earth', align });

    it('counts the words tagged more than once in a verse, and those that carry the same numbers every time', () => {
        const perType = verse('[[0,3,"H430"],[4,7,"H430"],[11,14,"H430"],[15,20,"H776"]]');
        const perWord = verse('[[0,3,"H430"],[4,7,"H430"],[11,14,"H776"],[15,20,"H776"]]');
        expect(uniformRepeats([perType])).toEqual({ repeated: 1, uniform: 1, share: 1 });
        expect(uniformRepeats([perType, perWord])).toEqual({ repeated: 2, uniform: 1, share: 0.5 });
        expect(uniformRepeats([{ osisId: 'Gen.1.2', text: 'the God' }])).toEqual({ repeated: 0, uniform: 0, share: 0 });
    });
});
