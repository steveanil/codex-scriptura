import { describe, expect, it } from 'vitest';
import { fullTextStrongsNote, listIds, strongsSearchNote, wordStudyNote } from './capabilityNotes';

const KJV = { id: 'KJV', strongs: true, aligned: true };
const DBY = { id: 'DBY', strongs: true, aligned: true };
const WEB = { id: 'WEB', strongs: true };
const ASV = { id: 'ASV', strongsWithdrawn: true };
const BSB = { id: 'BSB', strongsWithdrawn: true };
const YLT = { id: 'YLT' };

describe('listIds', () => {
    it('joins one, two and three names', () => {
        expect(listIds(['KJV'])).toBe('KJV');
        expect(listIds(['KJV', 'WEB'])).toBe('KJV and WEB');
        expect(listIds(['KJV', 'WEB', 'DBY'], 'or')).toBe('KJV, WEB or DBY');
    });
});

describe("Strong's-number search notes (issue #562)", () => {
    it('says nothing when every selected translation answers', () => {
        expect(strongsSearchNote([KJV, WEB], ['KJV', 'WEB'], false)).toBeNull();
    });
    it('names a withdrawn translation left out of a mixed selection, with its reason', () => {
        expect(strongsSearchNote([KJV, ASV], ['KJV'], false)).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. Showing KJV only.");
    });
    it('names an untagged translation left out of a mixed selection too, without claiming a withdrawal', () => {
        expect(strongsSearchNote([KJV, YLT], ['KJV'], false)).toBe("YLT has no Strong's numbers. Showing KJV only.");
        expect(strongsSearchNote([KJV, ASV, BSB, YLT], ['KJV'], false)).toBe("Strong's numbers for ASV and BSB are withdrawn because they were found unreliable. YLT has no Strong's numbers. Showing KJV only.");
    });
    it('says where the results come from when it fell back', () => {
        expect(strongsSearchNote([ASV], ['KJV', 'WEB'], true)).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. Showing KJV and WEB instead.");
    });
    it('points to the Library when nothing installed can answer', () => {
        expect(strongsSearchNote([ASV, YLT], [], true, ['KJV', 'WEB', 'DBY'])).toBe(
            "Strong's numbers for ASV are withdrawn because they were found unreliable. YLT has no Strong's numbers. None of your installed translations has Strong's numbers. Download KJV, WEB or DBY in Settings > Library to search by Strong's number.",
        );
    });
});

describe('Word Study notes (issue #562)', () => {
    it('says the groups come from the aligned part of a mixed selection, and why the rest is left out', () => {
        expect(wordStudyNote([KJV, ASV], ['KJV'], ['KJV', 'DBY'])).toBe("Word-level Strong's tags for ASV are withdrawn because they were found unreliable. Groups and counts come from KJV only.");
        expect(wordStudyNote([KJV, WEB], ['KJV'], ['KJV'])).toBe("WEB isn't word-aligned. Groups and counts come from KJV only.");
    });
    it('offers the aligned translations when it shows a plain list', () => {
        expect(wordStudyNote([BSB], [], ['KJV', 'DBY'])).toBe("Word-level Strong's tags for BSB are withdrawn because they were found unreliable. This is a plain list. Add KJV or DBY to group occurrences by original word.");
    });
    it('still explains a withdrawal when nothing installed can group, and stays quiet for a text that was never tagged', () => {
        expect(wordStudyNote([ASV], [], [])).toBe("Word-level Strong's tags for ASV are withdrawn because they were found unreliable. This is a plain list.");
        expect(wordStudyNote([YLT], [], [])).toBeNull();
        expect(wordStudyNote([KJV], ['KJV'], ['KJV'])).toBeNull();
    });
});

describe('Full Text Strong\'s note (issue #562)', () => {
    it('says which selected translations a number is matched in', () => {
        expect(fullTextStrongsNote([KJV, ASV], 'H430', ['KJV', 'WEB'])).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. H430 is matched in KJV only.");
        expect(fullTextStrongsNote([ASV], 'H430', ['KJV', 'WEB'])).toBe("Strong's numbers for ASV are withdrawn because they were found unreliable. H430 matches nothing here. Select KJV or WEB to search for it.");
        expect(fullTextStrongsNote([KJV], 'H430', ['KJV'])).toBeNull();
    });
    it('points to the Library when no installed translation has numbers', () => {
        expect(fullTextStrongsNote([ASV, YLT], 'H430', [])).toBe(
            "Strong's numbers for ASV are withdrawn because they were found unreliable. YLT has no Strong's numbers. None of your installed translations has Strong's numbers. Download one that has them in Settings > Library to search by Strong's number.",
        );
    });
});
