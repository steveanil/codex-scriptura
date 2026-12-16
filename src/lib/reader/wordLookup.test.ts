import { describe, expect, it, vi } from 'vitest';
import type { Person, Place, BibleEvent, DictionaryEntry } from '@codex-scriptura/core';
import { StudyRailState } from '$lib/stores/studyRail.svelte';
import { normalizeWord, openWordLookup, resolveWord, stems, tokenAround, type ChapterEnrichment } from './wordLookup';

const person = (name: string) => ({ id: `p-${name}`, name }) as Person;
const place = (name: string) => ({ id: `l-${name}`, name }) as Place;
const event = (name: string) => ({ id: `e-${name}`, name }) as BibleEvent;
const entry = (term: string) => ({ term, definition: `${term} defined` }) as DictionaryEntry;

function dictionary(terms: string[]) {
    return vi.fn(async (t: string) => (terms.includes(t) ? entry(t) : undefined));
}

describe('normalizeWord', () => {
    it('keeps lowercase letters only', () => {
        expect(normalizeWord("Isaac's")).toBe('isaac');
        expect(normalizeWord('God,')).toBe('god');
        expect(normalizeWord('42')).toBe('');
    });

    it('removes a possessive ending, straight or curly, and nothing else', () => {
        expect(normalizeWord('Abraham’s')).toBe('abraham');
        expect(normalizeWord('Moses’')).toBe('moses');
        expect(normalizeWord('Moses')).toBe('moses');
        expect(normalizeWord('water')).toBe('water');
        expect(normalizeWord('mention')).toBe('mention');
    });
});

describe('stems', () => {
    it('cuts inflections down to at least three letters', () => {
        expect(stems('goodness')).toEqual(['good']);
        expect(stems('commandment')).toEqual(['command']);
        expect(stems('blessing')).toEqual(['bless', 'blesse']);
        expect(stems('blessed')).toEqual(['bless', 'blesse']);
        expect(stems('nations')).toEqual(['nation']);
        expect(stems('blessings')).toEqual(['blessing']);
        expect(stems('sons')).toEqual(['son']);
        expect(stems('abs')).toEqual([]);
        expect(stems('ring')).toEqual([]);
    });

    it('does not cut endings that are not inflections', () => {
        expect(stems('water')).toEqual([]);
        expect(stems('mother')).toEqual([]);
        expect(stems('mention')).toEqual([]);
        expect(stems('salvation')).toEqual([]);
        expect(stems('visible')).toEqual([]);
        expect(stems('shepherd')).toEqual([]);
        expect(stems('jesus')).toEqual([]);
    });

    it('handles silent e, doubled consonants and -ies', () => {
        expect(stems('hated')).toEqual(['hate']);
        expect(stems('loving')).toEqual(['love']);
        expect(stems('being')).toEqual([]);
        expect(stems('sinning')).toEqual(['sinn', 'sinne', 'sin']);
        expect(stems('pulled')).toEqual(['pull', 'pulle']);
        expect(stems('earring')).toEqual(['earr', 'earre']);
        expect(stems('cities')).toEqual(['city', 'citie']);
        expect(stems('churches')).toEqual(['church', 'churche']);
        expect(stems('fires')).toEqual(['fire']);
    });
});

describe('tokenAround', () => {
    // The offsets of `part` in `text`, as a double-click would select it
    const around = (text: string, part: string) => {
        const start = text.indexOf(part);
        return tokenAround(text, start, start + part.length);
    };

    it('grows a selection to the whole dash-joined name, from either half', () => {
        const text = 'and removed from thence unto a mountain on the east of Beth\u2013el, and pitched his tent';
        expect(around(text, 'Beth')).toBe('Beth\u2013el');
        // "el" at offsets 8-10 of "of Beth\u2013el, and"
        expect(tokenAround('of Beth\u2013el, and', 8, 10)).toBe('Beth\u2013el');
        expect(around('Abel-meholah', 'meholah')).toBe('Abel-meholah');
    });

    it('stops at the start and end of the text', () => {
        expect(around('Beer\u2013sheba', 'Beer')).toBe('Beer\u2013sheba');
        expect(around('Beer\u2013sheba', 'sheba')).toBe('Beer\u2013sheba');
    });

    it('treats an em dash as a boundary', () => {
        expect(around('Yahweh\u2014he is God', 'Yahweh')).toBe('Yahweh');
        expect(around('Yahweh\u2014he is God', 'he')).toBe('he');
    });

    it('keeps a possessive, and leaves a plain word alone', () => {
        expect(around('Nahor, Abraham\u2019s brother', 'Abraham')).toBe('Abraham\u2019s');
        expect(around('he builded an altar unto the LORD', 'altar')).toBe('altar');
        // A selection that took the space after the word does not grow into the next one
        expect(around('an altar unto', 'altar ')).toBe('altar');
    });
});

describe('resolveWord', () => {
    const chapter: ChapterEnrichment = {
        persons: [person('Abraham'), person('Sarah')],
        places: [place('Hebron'), place('Mamre')],
        events: [event('Covenant with Abraham')],
    };

    it('finds a person first, by the whole name', async () => {
        const lookup = dictionary(['abraham']);
        expect(await resolveWord('Abraham', chapter, lookup)).toEqual({ kind: 'person', entity: chapter.persons[0] });
        expect(await resolveWord("Sarah's", chapter, lookup)).toEqual({ kind: 'person', entity: chapter.persons[1] });
        expect(lookup).not.toHaveBeenCalled();
    });

    it('then a place, then an event by a whole word of its name', async () => {
        const lookup = dictionary([]);
        expect(await resolveWord('Hebron.', chapter, lookup)).toEqual({ kind: 'place', entity: chapter.places[0] });
        expect(await resolveWord('Covenant', chapter, lookup)).toEqual({ kind: 'event', entity: chapter.events[0] });
    });

    it('then the dictionary by the letters-only word, then by the normalised word', async () => {
        const exact = dictionary(['blessings', 'blessing']);
        expect(await resolveWord('Blessings;', chapter, exact)).toEqual({ kind: 'dictionary', key: 'blessings', entry: entry('blessings') });
        expect(exact.mock.calls).toEqual([['blessings']]);

        const stem = dictionary(['blessing']);
        expect(await resolveWord('Blessings', chapter, stem)).toEqual({ kind: 'dictionary', key: 'blessings', entry: entry('blessing') });
        expect(stem.mock.calls).toEqual([['blessings'], ['blessing']]);
    });

    it('then nothing, keyed by the letters-only word', async () => {
        const lookup = dictionary([]);
        expect(await resolveWord('Zzzs', chapter, lookup)).toEqual({ kind: 'none', key: 'zzzs' });
        expect(lookup.mock.calls).toEqual([['zzzs'], ['zzz']]);
    });

    it('skips the entities when the chapter has no enrichment', async () => {
        expect(await resolveWord('Abraham', null, dictionary(['abraham']))).toEqual({ kind: 'dictionary', key: 'abraham', entry: entry('abraham') });
    });

    // One test per row of issue #476

    it('a word with no letters opens nothing, so no rail tab and no empty tab id', async () => {
        const lookup = dictionary([]);
        expect(await resolveWord('1-3', chapter, lookup)).toBeNull();
        expect(await resolveWord('--', { ...chapter, persons: [], places: [] }, lookup)).toBeNull();
        expect(await resolveWord('42', null, lookup)).toBeNull();
        expect(lookup).not.toHaveBeenCalled();
    });

    it('a single letter opens nothing either', async () => {
        const lookup = dictionary(['a', 'o']);
        expect(await resolveWord('I', chapter, lookup)).toBeNull();
        expect(await resolveWord('O', chapter, lookup)).toBeNull();
        expect(await resolveWord('a,', chapter, lookup)).toBeNull();
        expect(lookup).not.toHaveBeenCalled();
    });

    it('"with" does not open an event whose name contains it', async () => {
        const noPeople = { ...chapter, persons: [], places: [] };
        expect(await resolveWord('with', noPeople, dictionary([]))).toEqual({ kind: 'none', key: 'with' });
        // Capitalised at the start of a sentence it is still a function word
        expect(await resolveWord('With', noPeople, dictionary([]))).toEqual({ kind: 'none', key: 'with' });
    });

    it('a prefix of a name does not pick that person', async () => {
        expect(await resolveWord('Ab', chapter, dictionary([]))).toEqual({ kind: 'none', key: 'ab' });
        expect(await resolveWord('Sar', chapter, dictionary([]))).toEqual({ kind: 'none', key: 'sar' });
        expect(await resolveWord('Abra', chapter, dictionary([]))).toEqual({ kind: 'none', key: 'abra' });
    });

    it('"water" is looked up as itself only', async () => {
        const lookup = dictionary(['wat']);
        expect(await resolveWord('water', null, lookup)).toEqual({ kind: 'none', key: 'water' });
        expect(lookup.mock.calls).toEqual([['water']]);
    });

    it('"Moses" is looked up as itself, never as "mos"', async () => {
        const found = dictionary(['moses', 'mos']);
        expect(await resolveWord('Moses', null, found)).toEqual({ kind: 'dictionary', key: 'moses', entry: entry('moses') });
        expect(found.mock.calls).toEqual([['moses']]);

        const missing = dictionary(['mos']);
        expect(await resolveWord('Moses', null, missing)).toEqual({ kind: 'none', key: 'moses' });
        expect(missing.mock.calls.flat()).not.toContain('mos');
    });

    it('"mention" is looked up as itself only', async () => {
        const lookup = dictionary(['men']);
        expect(await resolveWord('mention', null, lookup)).toEqual({ kind: 'none', key: 'mention' });
        expect(lookup.mock.calls).toEqual([['mention']]);
    });

    it('asks the dictionary once when there is no stem to try', async () => {
        const lookup = dictionary([]);
        await resolveWord('Lot', null, lookup);
        expect(lookup.mock.calls).toEqual([['lot']]);
    });

    it('asks the dictionary for each distinct term at most once', async () => {
        // "abrahams" stems to "abraham", the same as the possessive form
        const lookup = dictionary([]);
        await resolveWord('Abraham’s', null, lookup);
        expect(lookup.mock.calls).toEqual([['abrahams'], ['abraham']]);
    });

    it('a possessive finds the person, and the dictionary by either form', async () => {
        expect(await resolveWord('Abraham’s', chapter, dictionary([]))).toEqual({ kind: 'person', entity: chapter.persons[0] });
        const moses = person('Moses');
        expect(await resolveWord('Moses’', { ...chapter, persons: [moses] }, dictionary([]))).toEqual({ kind: 'person', entity: moses });
        // Easton has plural headwords such as "widows"
        expect(await resolveWord('widow’s', null, dictionary(['widows']))).toEqual({ kind: 'dictionary', key: 'widows', entry: entry('widows') });
        expect(await resolveWord('widow’s', null, dictionary(['widow']))).toEqual({ kind: 'dictionary', key: 'widows', entry: entry('widow') });
    });

    it('function words of a longer name never match, but a one-word name matches whatever it is', async () => {
        const valley = place('Valley of the Son of Hinnom');
        const on = place('On');
        const names = { persons: [], places: [valley, on], events: [] };
        expect(await resolveWord('The', names, dictionary([]))).toEqual({ kind: 'none', key: 'the' });
        expect(await resolveWord('Of', names, dictionary([]))).toEqual({ kind: 'none', key: 'of' });
        expect(await resolveWord('Hinnom', names, dictionary([]))).toEqual({ kind: 'place', entity: valley });
        expect(await resolveWord('On', names, dictionary([]))).toEqual({ kind: 'place', entity: on });
    });

    it('a word of a longer name counts only when capitalised in the text', async () => {
        const spirit = person('Holy Spirit');
        const sea = place('Red Sea');
        const names = { persons: [spirit], places: [sea], events: [] };
        expect(await resolveWord('Spirit', names, dictionary(['spirit']))).toEqual({ kind: 'person', entity: spirit });
        expect(await resolveWord('spirit', names, dictionary(['spirit']))).toEqual({ kind: 'dictionary', key: 'spirit', entry: entry('spirit') });
        expect(await resolveWord('sea', names, dictionary([]))).toEqual({ kind: 'none', key: 'sea' });
    });

    it('a whole name beats a word of a longer one, and the qualifier in brackets is not part of the name', async () => {
        const simonPeter = person('Simon Peter');
        const simon = person('Simon');
        const haran = person('Haran (brother of Abraham)');
        const names = { persons: [simonPeter, simon, haran], places: [], events: [] };
        expect(await resolveWord('Simon', names, dictionary([]))).toEqual({ kind: 'person', entity: simon });
        expect(await resolveWord('Peter', names, dictionary([]))).toEqual({ kind: 'person', entity: simonPeter });
        expect(await resolveWord('Haran', names, dictionary([]))).toEqual({ kind: 'person', entity: haran });
        expect(await resolveWord('Brother', names, dictionary([]))).toEqual({ kind: 'none', key: 'brother' });
    });

    it('a part of a hyphenated name finds it, since a double-click stops at the dash', async () => {
        const kadesh = place('Kadesh-barnea');
        expect(await resolveWord('Kadesh', { persons: [], places: [kadesh], events: [] }, dictionary(['kadesh']))).toEqual({ kind: 'place', entity: kadesh });
    });

    describe('with the dash-joined token around the selection', () => {
        const bethel = place('Bethel (of Judah)');
        const ai = place('Hai');

        it('"Beth" in "Beth\u2013el" opens Bethel', async () => {
            const names = { persons: [], places: [ai, bethel], events: [] };
            expect(await resolveWord('Beth', names, dictionary(['beth']), 'Beth\u2013el')).toEqual({ kind: 'place', entity: bethel });
        });

        it('"el" in "Beth\u2013el" opens Bethel too', async () => {
            const names = { persons: [], places: [ai, bethel], events: [] };
            expect(await resolveWord('el', names, dictionary([]), 'Beth\u2013el')).toEqual({ kind: 'place', entity: bethel });
        });

        it('a selection with fewer than two letters opens nothing, whatever the token around it', async () => {
            const names = { persons: [], places: [ai, bethel], events: [] };
            const lookup = dictionary(['bethel', 'water', 'isaac']);
            expect(await resolveWord('\u2013', names, lookup, 'Beth\u2013el')).toBeNull();
            expect(await resolveWord(',', null, lookup, tokenAround('water,', 5, 6))).toBeNull();
            expect(await resolveWord('I', { persons: [person('Isaac')], places: [], events: [] }, lookup, 'Isaac')).toBeNull();
            expect(lookup).not.toHaveBeenCalled();
        });

        it('"Kadesh" in "Kadesh\u2013barnea" opens it through the whole name, before a word of another name', async () => {
            const meribah = place('Meribah-kadesh');
            const barnea = place('Kadesh-barnea');
            const names = { persons: [], places: [meribah, barnea], events: [] };
            expect(await resolveWord('Kadesh', names, dictionary([]), 'Kadesh\u2013barnea')).toEqual({ kind: 'place', entity: barnea });
            // Without the token the first name with that word wins
            expect(await resolveWord('Kadesh', names, dictionary([]))).toEqual({ kind: 'place', entity: meribah });
        });

        it('a token that matches nothing behaves like no token', async () => {
            const names = { persons: [], places: [ai], events: [] };
            const withToken = dictionary(['beth']);
            const without = dictionary(['beth']);
            expect(await resolveWord('Beth', names, withToken, 'Beth\u2013el')).toEqual(await resolveWord('Beth', names, without));
            expect(await resolveWord('Hai', names, dictionary([]), 'Hai')).toEqual({ kind: 'place', entity: ai });
        });

        it('asks the dictionary for the token first, then the word, each once', async () => {
            const lookup = dictionary(['beth']);
            expect(await resolveWord('Beth', null, lookup, 'Beth\u2013el')).toEqual({ kind: 'dictionary', key: 'beth', entry: entry('beth') });
            expect(lookup.mock.calls).toEqual([['bethel'], ['beth']]);

            const found = dictionary(['bethel', 'beth']);
            expect(await resolveWord('Beth', null, found, 'Beth\u2013el')).toEqual({ kind: 'dictionary', key: 'bethel', entry: entry('bethel') });
            expect(found.mock.calls).toEqual([['bethel']]);

            const possessive = dictionary([]);
            await resolveWord('sheba\u2019s', null, possessive, 'Beer\u2013sheba\u2019s');
            expect(possessive.mock.calls).toEqual([['beershebas'], ['beersheba'], ['shebas'], ['sheba']]);
        });
    });
});

describe('openWordLookup', () => {
    const bethel = place('Bethel (of Judah)');
    const names: ChapterEnrichment = { persons: [], places: [bethel], events: [] };
    const empty = () => vi.fn(async (_t: string): Promise<DictionaryEntry | undefined> => undefined);

    async function open(word: string, token: string | undefined, enrichment: ChapterEnrichment | null, lookup = empty()) {
        const openEntity = vi.fn();
        const showTab = vi.fn();
        await openWordLookup(word, token, enrichment, lookup, openEntity, showTab);
        return { lookup, openEntity, showTab };
    }

    it('a comma selected after "water" asks nothing and opens nothing', async () => {
        const token = tokenAround('water,', 5, 6);
        expect(token).toBe('water,');
        const { lookup, openEntity, showTab } = await open(',', token, null);
        expect(lookup).not.toHaveBeenCalled();
        expect(showTab).not.toHaveBeenCalled();
        expect(openEntity).not.toHaveBeenCalled();
    });

    it('leaves a real Study Rail empty for the same comma', async () => {
        const rail = new StudyRailState();
        const lookup = empty();
        await openWordLookup(',', tokenAround('water,', 5, 6), null, lookup, vi.fn(), (tab) => rail.show(tab));
        expect(rail.tabs).toEqual([]);
        expect(rail.open).toBe(false);
        expect(lookup).not.toHaveBeenCalled();
    });

    it('the dash alone in "Beth\u2013el" opens nothing', async () => {
        const { lookup, openEntity, showTab } = await open('\u2013', 'Beth\u2013el', names);
        expect(lookup).not.toHaveBeenCalled();
        expect(showTab).not.toHaveBeenCalled();
        expect(openEntity).not.toHaveBeenCalled();
    });

    it('one letter inside a longer name opens nothing', async () => {
        const isaac = person('Isaac');
        const { lookup, openEntity, showTab } = await open('I', 'Isaac', { persons: [isaac], places: [], events: [] });
        expect(lookup).not.toHaveBeenCalled();
        expect(showTab).not.toHaveBeenCalled();
        expect(openEntity).not.toHaveBeenCalled();
    });

    it('either half of "Beth\u2013el" opens Bethel', async () => {
        for (const half of ['Beth', 'el']) {
            const { openEntity, showTab } = await open(half, 'Beth\u2013el', names);
            expect(openEntity.mock.calls).toEqual([['place', bethel]]);
            expect(showTab).not.toHaveBeenCalled();
        }
    });

    it('a dictionary hit shows an Easton\'s tab keyed by the term found', async () => {
        const { showTab } = await open('Beth', 'Beth\u2013el', null, dictionary(['bethel']));
        expect(showTab.mock.calls).toEqual([[{
            id: 'lookup:bethel', kind: 'lookup', title: 'Beth', qualifier: "Easton's",
            payload: { word: 'Beth', dictEntry: entry('bethel'), type: 'dictionary' },
        }]]);
    });

    it('a miss still shows the "No entry" tab with a non-empty key', async () => {
        const { showTab, openEntity } = await open('Zzzs,', 'Zzzs,', null);
        expect(openEntity).not.toHaveBeenCalled();
        expect(showTab.mock.calls).toEqual([[{
            id: 'lookup:zzzs', kind: 'lookup', title: 'Zzzs,', qualifier: 'No entry',
            payload: { word: 'Zzzs,', type: 'fallback' },
        }]]);
    });
});
