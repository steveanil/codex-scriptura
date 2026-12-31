import { describe, expect, it } from 'vitest';
import type { ConcordanceSearchResult, LemmaGroup, StrongsTagging } from '@codex-scriptura/core';
import { fullTextStrongsNote, groupCountLabel, groupsByOriginal, listIds, sortGroups, strongsCountLine, strongsLimitNote, strongsSearchNote, strongsShortNote, untaggedGroupText, wordStudyNote } from './capabilityNotes';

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

    it('does not say that no installed translation has numbers when one only lacks its index', () => {
        expect(strongsSearchNote([KJV, YLT], [], false, [], true)).toBe("YLT has no Strong's numbers.");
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

describe('translations that answer with a limit (issue #576)', () => {
    const TYPED = { ...DBY, strongsTagging: 'word-type' as StrongsTagging };
    const VERSE = { ...WEB, strongsTagging: 'verse' as StrongsTagging };
    const NEW = { id: 'NEW', strongs: true, aligned: true, strongsTagging: 'unknown' as StrongsTagging };
    const hits = (translationId: string, ...counts: (number | null)[]) => counts.map((hitCount, i) => ({ verse: { translationId, osisId: `Gen.1.${i + 1}` }, matches: [], hitCount }) as unknown as ConcordanceSearchResult);
    const group = (results: ConcordanceSearchResult[]) => ({ strongsId: 'H430', entry: null, hitCount: results.reduce((s, r) => s + (r.hitCount ?? 0), 0), surfaces: [], results }) as LemmaGroup;

    it("a Strong's number says why verses are counted, that only part of them may be found, and what is not marked", () => {
        const typed = 'DBY gives each English word one Strong\'s number per verse, so its matching verses are counted, not occurrences. Many of its words have no number, so most numbers are found in only part of their verses. Most small words, like "the", are not marked.';
        const verse = 'The numbers in WEB belong to the whole verse, so its matching verses are counted and no word is marked.';
        expect(strongsLimitNote([KJV])).toBeNull();
        expect(strongsLimitNote([KJV, TYPED])).toBe(typed);
        expect(strongsLimitNote([VERSE])).toBe(verse);
        expect(strongsLimitNote([KJV, VERSE, TYPED])).toBe(`${typed} ${verse}`);
    });

    it('a number tagged far less often than the original has it is never called a count of occurrences', () => {
        const short = [{ id: 'KJV', verses: 24, inOriginal: 4241 }];
        const kjv = hits('KJV', 2, 1);
        expect(strongsShortNote('H3605', short)).toBe('KJV tags H3605 in only 24 verses; the original text has it in about 4,240.');
        expect(strongsShortNote('G4990', [{ id: 'DBY', verses: 0, inOriginal: 24 }, { id: 'KJV', verses: 1, inOriginal: 9 }]))
            .toBe('DBY has no verse tagged G4990; the original text has it in about 24. KJV tags G4990 in only 1 verse; the original text has it in about 9.');
        expect(strongsShortNote('H430', [])).toBeNull();
        expect(strongsCountLine(kjv, [KJV], short)).toBe('2 verses');
        expect(strongsCountLine([...kjv, ...hits('WEB', 1)], [KJV, VERSE], short)).toBe('KJV: 2 verses · WEB: 1 verse');
        expect(strongsCountLine(kjv, [KJV], [])).toBe('3 occurrences in 2 verses');
        expect(strongsShortNote('H5921', [{ id: 'DBY', verses: 1234, inOriginal: 4549 }])).toBe('DBY tags H5921 in only 1,234 verses; the original text has it in about 4,550.');
    });

    it('does not claim to know how an unknown translation was tagged', () => {
        expect(strongsLimitNote([NEW])).toBe('This version of the app does not know how NEW was tagged, so its matching verses are counted, not occurrences.');
        expect(wordStudyNote([NEW], ['NEW'], ['NEW'], 'God')).toBe('This version of the app does not know how NEW was tagged, so its groups are counted in verses.');
        expect(wordStudyNote([NEW], [], [], 'the')).toBe('This version of the app does not know how NEW was tagged, so a small word like "the" is not grouped by original there. This is a plain list.');
        expect([groupsByOriginal(NEW, 'the'), groupsByOriginal(NEW, 'God')]).toEqual([false, true]);
    });

    it('counts occurrences only for a translation that can count them', () => {
        const kjv = hits('KJV', 2, 1), typed = hits('DBY', null, null, null), web = hits('WEB', null);
        expect(strongsCountLine(kjv, [KJV])).toBe('3 occurrences in 2 verses');
        expect(strongsCountLine(hits('KJV', 1), [KJV])).toBe('1 occurrence in 1 verse');
        expect(strongsCountLine(typed, [TYPED])).toBe('3 verses');
        expect(strongsCountLine(web, [VERSE])).toBe('1 verse');
        expect(strongsCountLine([...kjv, ...web, ...typed], [KJV, VERSE, TYPED])).toBe('KJV: 3 occurrences in 2 verses · WEB: 1 verse · DBY: 3 verses');
        expect(strongsCountLine(kjv, [KJV, TYPED])).toBe('KJV: 3 occurrences in 2 verses · DBY: 0 verses');
    });

    it('a lemma group is counted the same way', () => {
        const kjv = hits('KJV', 2, 1), typed = hits('DBY', 4, 1);
        expect(groupCountLabel(group(kjv), [KJV])).toBe('3×');
        expect(groupCountLabel(group(typed), [TYPED])).toBe('2 verses');
        expect(groupCountLabel(group([...kjv, ...typed]), [KJV, TYPED])).toBe('KJV 3× · DBY 2 verses');
        expect(groupCountLabel(group(typed), [KJV, TYPED])).toBe('DBY 2 verses');
    });

    it('orders groups by the counts on show, and keeps the order of a counted translation', () => {
        const named = (id: string | null, results: ConcordanceSearchResult[]) => ({ ...group(results), strongsId: id });
        // H1 occurs most in all, but its DBY occurrences are not shown: 1 + 1 against 2 + 1
        const groups = [named('H1', [...hits('KJV', 1), ...hits('DBY', 9)]), named('H2', [...hits('KJV', 2), ...hits('DBY', 1)]), named(null, hits('KJV', 50))];
        expect(sortGroups(groups, [KJV, TYPED]).map((g) => g.strongsId)).toEqual(['H2', 'H1', null]);
        expect(sortGroups(groups, [KJV])).toBe(groups);
    });

    it('explains the occurrences without a group for each translation that has them', () => {
        expect(untaggedGroupText([KJV])).toEqual({ heading: "No Strong's tag", text: 'Occurrences the source leaves untagged - often words supplied by the translators.' });
        expect(untaggedGroupText([TYPED])).toEqual({ heading: 'No reliable number', text: "Occurrences without a Strong's number that can be relied on." });
        expect(untaggedGroupText([KJV, TYPED]).text).toBe('Occurrences the source leaves untagged - often words supplied by the translators - and, in DBY, those without a number that can be relied on.');
    });

    it('groups main words and phrases, and leaves small words to a plain list with the reason', () => {
        expect(['God', 'the earth', 'the', 'And', 'of the'].map((q) => groupsByOriginal(TYPED, q))).toEqual([true, true, false, false, false]);
        expect(['God', 'the'].map((q) => [groupsByOriginal(KJV, q), groupsByOriginal(WEB, q)])).toEqual([[true, false], [true, false]]);
        expect(wordStudyNote([TYPED], ['DBY'], ['KJV', 'DBY'], 'God')).toBe('DBY gives a word one number per verse, so its groups are counted in verses.');
        expect(wordStudyNote([TYPED], [], ['KJV'], 'the')).toBe('The Strong\'s numbers in DBY can\'t show the original behind a small word like "the". This is a plain list.');
        expect(wordStudyNote([TYPED], [], [], 'of the')).toBe('The Strong\'s numbers in DBY can\'t show the original behind small words like "of the". This is a plain list.');
        expect(wordStudyNote([KJV, TYPED], ['KJV'], ['KJV'], 'the')).toBe('The Strong\'s numbers in DBY can\'t show the original behind a small word like "the". Groups and counts come from KJV only.');
        expect(wordStudyNote([KJV, TYPED, WEB], ['KJV', 'DBY'], ['KJV', 'DBY'], 'God')).toBe("WEB isn't word-aligned. DBY gives a word one number per verse, so its groups are counted in verses. Groups and counts come from KJV and DBY only.");
    });

    it('does not send a reader elsewhere to group a small word', () => {
        expect(wordStudyNote([WEB], [], ['KJV'], 'the')).toBe("WEB isn't word-aligned. This is a plain list.");
        expect(wordStudyNote([WEB], [], ['KJV'], 'God')).toBe("WEB isn't word-aligned. This is a plain list. Add KJV to group occurrences by original word.");
        expect(wordStudyNote([KJV], ['KJV'], ['KJV'], 'the')).toBeNull();
    });
});
