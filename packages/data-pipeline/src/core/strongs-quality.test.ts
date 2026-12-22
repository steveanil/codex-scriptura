import { describe, it, expect } from 'vitest';
import { anchorShare, lemmaRecall, lemmaSets, shareBelow1000, type TaggedVerse } from './strongs-quality.js';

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
        const god = new Set(['H430', 'H410', 'H433', 'H426', 'G2316']);
        expect(anchorShare(sound, 'OT', 'God', god, true)).toEqual({ spans: 1, carrying: 1, share: 1 });
        expect(anchorShare(faulty, 'OT', 'God', god, true)).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(faulty, 'OT', 'earth', new Set(['H776']))).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(faulty, 'NT', 'king', new Set(['G935']))).toEqual({ spans: 1, carrying: 0, share: 0 });
        expect(anchorShare(sound, 'NT', 'king', new Set(['G935'])).share).toBe(1);
    });
});
