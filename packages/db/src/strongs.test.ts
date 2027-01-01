import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import { db } from './database';
import { UNMARKED_NUMBERS, WORD_PATTERN } from '@codex-scriptura/core';
import { RIDER_RENDERINGS, originalBehind, parseStrongsQuery, strongsReach, strongsSearch, parseAlignment, renderingSpans, lemmaGroupSearch, getStrongsForVerse } from './strongs';

/** Postings and their receipt for a fixture translation, built from the lemmas its verses carry, as the pipeline does. */
async function installPostings(translationId: string) {
    const postings = new Map<string, string[]>();
    for (const v of await db.verses.where('translationId').equals(translationId).toArray()) {
        for (const id of new Set((v.lemmas ?? '').split(' ').filter(Boolean))) postings.set(id, [...(postings.get(id) ?? []), v.osisId]);
    }
    await db.strongsPostings.bulkPut([...postings].map(([strongsId, osisIds]) => ({ translationId, strongsId, osisIds })));
    await db.datasets.put({ id: `strongs-index:${translationId.toLowerCase()}`, version: 't', contentHash: 't', installedAt: 0, recordCount: postings.size });
}

beforeAll(async () => {
    await db.verses.bulkPut([
        { id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'a' },
        { id: 'KJV.Gen.1.2', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 2, osisId: 'Gen.1.2', text: 'b' },
        { id: 'KJV.Gen.2.1', translationId: 'KJV', book: 'Gen', chapter: 2, verse: 1, osisId: 'Gen.2.1', text: 'c' },
        { id: 'KJV.Matt.1.1', translationId: 'KJV', book: 'Matt', chapter: 1, verse: 1, osisId: 'Matt.1.1', text: 'd' },
        // Different translation - must never bleed into KJV results
        { id: 'WEB.Exod.1.1', translationId: 'WEB', book: 'Exod', chapter: 1, verse: 1, osisId: 'Exod.1.1', text: 'e' },
        // Bridged record: verses 15–16 stored once under verse 15
        { id: 'WEB.Neh.7.15', translationId: 'WEB', book: 'Neh', chapter: 7, verse: 15, verseEnd: 16, osisId: 'Neh.7.15', text: 'bridged' },
    ]);
});

describe('parseStrongsQuery', () => {
    it('normalizes case and strips leading zeros', () => {
        expect(parseStrongsQuery('h7225')).toBe('H7225');
        expect(parseStrongsQuery('G0026')).toBe('G26');
        expect(parseStrongsQuery(' H430 ')).toBe('H430');
    });

    it('rejects non-Strong\'s queries', () => {
        expect(parseStrongsQuery('love')).toBeNull();
        expect(parseStrongsQuery('H')).toBeNull();
        expect(parseStrongsQuery('H72a5')).toBeNull();
        expect(parseStrongsQuery('X430')).toBeNull();
        expect(parseStrongsQuery('H430 G26')).toBeNull();
        expect(parseStrongsQuery('H123456')).toBeNull();
    });
});

describe('strongsSearch', () => {
    beforeAll(async () => {
        await db.verses.bulkPut([
            { id: 'ASV.Gen.1.1', translationId: 'ASV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'In the beginning God created', lemmas: 'H8064 H1254 H7225' },
            { id: 'ASV.Gen.1.2', translationId: 'ASV', book: 'Gen', chapter: 1, verse: 2, osisId: 'Gen.1.2', text: 'And the earth was waste', lemmas: 'H776 H1961' },
            // H1254 appears twice in one verse - hitCount must reflect it
            { id: 'ASV.Gen.2.4', translationId: 'ASV', book: 'Gen', chapter: 2, verse: 4, osisId: 'Gen.2.4', text: 'These are the generations', lemmas: 'H1254 H8064 H1254' },
        ]);
        await installPostings('ASV');
        await db.lexicon.bulkPut([
            { id: 'H7225', strongsNumber: 'H7225', language: 'hebrew', lemma: 'רֵאשִׁית', transliteration: "re'shith", gloss: 'beginning' },
            { id: 'H1254', strongsNumber: 'H1254', language: 'hebrew', lemma: 'בָּרָא', transliteration: 'bara', gloss: 'to create' },
        ]);
    });

    it('finds every verse whose lemma tokens include the ID, with per-verse counts', async () => {
        const results = await strongsSearch('ASV', 'H1254');
        expect(results.map(r => r.verse.osisId)).toEqual(['Gen.1.1', 'Gen.2.4']);
        expect(results.map(r => r.hitCount)).toEqual([1, 2]);
    });

    it('matches whole tokens only (H725/H7225 must not cross-match) and normalizes the query', async () => {
        expect(await strongsSearch('ASV', 'H725')).toEqual([]);
        expect((await strongsSearch('ASV', 'h7225')).map(r => r.verse.osisId)).toEqual(['Gen.1.1']);
    });

    it('applies the testament filter to the posting before reading verses', async () => {
        expect((await strongsSearch('ASV', 'H1254', 'OT')).map(r => r.verse.osisId)).toEqual(['Gen.1.1', 'Gen.2.4']);
        expect(await strongsSearch('ASV', 'H1254', 'NT')).toEqual([]);
    });

    it('returns nothing for untagged translations and non-Strong\'s queries', async () => {
        expect(await strongsSearch('KJV', 'H1254')).toEqual([]);
        expect(await strongsSearch('ASV', 'beginning')).toEqual([]);
    });
});

describe('parseAlignment', () => {
    it('parses [start, end, ids] triples into typed spans', () => {
        expect(parseAlignment('[[0,16,"H7225"],[17,20,"H853 H430"]]')).toEqual([
            { start: 0, end: 16, strongs: ['H7225'] },
            { start: 17, end: 20, strongs: ['H853', 'H430'] },
        ]);
    });

    it('returns empty for absent or malformed alignment', () => {
        expect(parseAlignment(undefined)).toEqual([]);
        expect(parseAlignment('not json')).toEqual([]);
    });
});

describe('a translation tagged per word type (issue #576)', () => {
    // As eBible's DBY has it: every "and" of a verse carries one number, here a neighbour's
    const text = 'And God said, Let there be light on the earth. And God made the earth and the heavens.';
    const numbers: Record<string, string> = { and: 'H430', god: 'H430', said: 'H559', let: 'H1961', there: 'H1961', be: 'H1961', light: 'H216', on: 'H430', the: 'H776', earth: 'H776', made: 'H6213', heavens: 'H8064' };
    const align = JSON.stringify([...text.matchAll(/\w+/g)].map((m) => [m.index, m.index + m[0].length, numbers[m[0].toLowerCase()]]));
    const ID = 'TYPED.Gen.1.3';
    beforeAll(async () => {
        await db.verses.bulkPut([
            { id: ID, translationId: 'TYPED', book: 'Gen', chapter: 1, verse: 3, osisId: 'Gen.1.3', text, lemmas: [...new Set(Object.values(numbers))].join(' '), align },
            // H853 is not translated, so no word renders it
            // "will" renders its number once and is an auxiliary under a neighbour's elsewhere; "good" is not "to be"
            { id: 'TYPED.Matt.6.10', translationId: 'TYPED', book: 'Matt', chapter: 6, verse: 10, osisId: 'Matt.6.10', text: 'let thy will be done', lemmas: 'G1096 G2307', align: '[[0,3,"G1096"],[8,12,"G2307"],[13,15,"G1096"],[16,20,"G1096"]]' },
            { id: 'TYPED.Matt.9.2', translationId: 'TYPED', book: 'Matt', chapter: 9, verse: 2, osisId: 'Matt.9.2', text: 'Be of good courage; I will come', lemmas: 'G1510 G2064', align: '[[0,2,"G1510"],[6,10,"G1510"],[22,26,"G2064"],[27,31,"G2064"]]' },
            // "up" carries the number of "to" beside it, which is a small word itself
            { id: 'TYPED.Acts.8.3', translationId: 'TYPED', book: 'Acts', chapter: 8, verse: 3, osisId: 'Acts.8.3', text: 'delivered them up to prison', lemmas: 'G3860 G1519 G5438', align: '[[0,9,"G3860"],[10,14,"G3860"],[15,17,"G1519"],[18,20,"G1519"],[21,27,"G5438"]]' },
            // Several numbers on one word: each is judged on its own
            { id: 'TYPED.Matt.7.21', translationId: 'TYPED', book: 'Matt', chapter: 7, verse: 21, osisId: 'Matt.7.21', text: 'doeth the will of my Father into heaven', lemmas: 'G4160 G3588 G2307 G3962 G1519 G3772', align: '[[0,5,"G4160"],[10,14,"G3588 G2307 G4160"],[21,27,"G3588 G3962"],[33,39,"G1519 G3772"]]' },
            { id: 'TYPED.Gen.1.4', translationId: 'TYPED', book: 'Gen', chapter: 1, verse: 4, osisId: 'Gen.1.4', text: 'took up the staff', lemmas: 'H853 H4294', align: '[[0,4,"H853"],[5,7,"H853"],[8,11,"H853"],[12,17,"H4294"]]' },
        ]);
        await installPostings('TYPED');
    });

    it("a Strong's number finds the verse, without a count, and marks only the main words", async () => {
        const [god] = await strongsSearch('TYPED', 'H430', 'all', 'word-type');
        expect([god.verse.osisId, god.hitCount, god.matches.map((m) => m.surface)]).toEqual(['Gen.1.3', null, ['god']]);
        const [earth] = await strongsSearch('TYPED', 'H776', 'all', 'word-type');
        expect(earth.matches.map((m) => m.surface)).toEqual(['earth']);
        // Its numbers sit on small words alone: the verse is still found, with nothing marked
        const [be] = await strongsSearch('TYPED', 'H1961', 'all', 'word-type');
        expect([be.verse.osisId, be.hitCount, be.matches]).toEqual(['Gen.1.3', null, []]);
        expect((await strongsSearch('TYPED', 'H853', 'all', 'word-type')).map((r) => [r.verse.osisId, r.matches])).toEqual([['Gen.1.4', []]]);
    });

    it('a small word stays marked for the number it renders, and only for that one', async () => {
        const marks = async (id: string) => (await strongsSearch('TYPED', id, 'all', 'word-type')).map((r) => [r.verse.osisId, r.matches.map((m) => m.surface)]);
        expect(await marks('G2307')).toEqual([['Matt.6.10', ['will']], ['Matt.7.21', ['will']]]);
        expect(await marks('G2064')).toEqual([['Matt.9.2', ['come']]]);
    });

    it('a number that is a small word itself marks nothing, rather than its neighbours', async () => {
        expect((await strongsSearch('TYPED', 'G1510', 'all', 'word-type')).map((r) => [r.verse.osisId, r.matches, r.hitCount])).toEqual([['Matt.9.2', [], null]]);
    });

    it('no other view credits a word to such a number either', async () => {
        const marks = async (id: string) => (await strongsSearch('TYPED', id, 'all', 'word-type')).map((r) => [r.verse.osisId, r.matches.map((m) => m.surface)]);
        expect(await marks('G1519')).toEqual([['Acts.8.3', []], ['Matt.7.21', []]]);
        const { groups } = await lemmaGroupSearch(['TYPED.Acts.8.3'], /\bup\b/gi, 'word-type');
        expect(groups.map((g) => [g.strongsId, g.hitCount])).toEqual([[null, 1]]);
        const [verse] = await db.verses.bulkGet(['TYPED.Acts.8.3']);
        expect(renderingSpans(verse!, 'word-type')).toEqual([{ start: 0, end: 9, strongs: ['G3860'] }, { start: 21, end: 27, strongs: ['G5438'] }]);
        // Every rider is such a number, so none of them is credited in this tagging
        expect([...RIDER_RENDERINGS.keys()].filter((id) => !UNMARKED_NUMBERS.has(id))).toEqual([]);
    });

    it('a word with several numbers keeps the sound ones when another is dropped', async () => {
        const [verse] = await db.verses.bulkGet(['TYPED.Matt.7.21']);
        expect(renderingSpans(verse!, 'word-type').map((s) => [verse!.text.slice(s.start, s.end), s.strongs])).toEqual([
            ['doeth', ['G4160']], ['will', ['G2307']], ['Father', ['G3962']], ['heaven', ['G3772']],
        ]);
        expect(renderingSpans(verse!, 'word')).toEqual(parseAlignment(verse!.align));
    });

    it('a number is marked on a word exactly where a study of the words finds it', async () => {
        const ids = (await db.verses.where('translationId').equals('TYPED').primaryKeys()).sort();
        const { groups } = await lemmaGroupSearch(ids, WORD_PATTERN, 'word-type');
        const studied = groups.flatMap((g) => (g.strongsId ? g.results.flatMap((r) => r.matches.map((m) => `${r.verse.osisId} ${m.surface} ${g.strongsId}`)) : []));
        const numbers = (await db.strongsPostings.where('translationId').equals('TYPED').toArray()).map((p) => p.strongsId);
        const marked = (await Promise.all(numbers.map(async (id) => (await strongsSearch('TYPED', id, 'all', 'word-type'))
            .flatMap((r) => r.matches.map((m) => `${r.verse.osisId} ${m.surface} ${id}`))))).flat();
        expect(studied.sort()).toEqual(marked.sort());
    });

    it('a translation tagged by verse is not counted either', async () => {
        expect((await strongsSearch('TYPED', 'H430', 'all', 'verse')).map((r) => r.hitCount)).toEqual([null]);
    });

    it('a phrase is credited to its main word, not to the number on its article', async () => {
        const groups = async (re: RegExp) => (await lemmaGroupSearch([ID], re, 'word-type')).groups.map((g) => [g.strongsId, g.hitCount]);
        expect(await groups(/\band God\b/gi)).toEqual([['H430', 2]]);
        expect(await groups(/\bthe heavens\b/gi)).toEqual([['H8064', 1]]);
        expect(await groups(/\bearth\b/gi)).toEqual([['H776', 2]]);
        expect(await groups(/\band\b/gi)).toEqual([[null, 3]]);
        // A phrase gains the group of a small word that does render its number
        const will = await lemmaGroupSearch(['TYPED.Matt.6.10', 'TYPED.Matt.9.2'], /\b(?:thy|I) will\b/gi, 'word-type');
        expect(will.groups.map((g) => [g.strongsId, g.results.map((r) => r.verse.osisId)])).toEqual([['G2307', ['Matt.6.10']], [null, ['Matt.9.2']]]);
    });

    it('without a declared tagging, spans are returned as the verse has them', () => {
        expect(renderingSpans({ text, align }, undefined)).toEqual(parseAlignment(align));
        expect(renderingSpans({ text, align }, 'word')).toEqual(parseAlignment(align));
        expect(renderingSpans({ text, align: undefined }, 'word-type')).toEqual([]);
    });
});

describe('word-aligned search (issue #27)', () => {
    // A miniature tagged translation. "loved" is agapao (G25) in John 3:16
    // and phileo (G5368) in John 11:3; Rom 12:9's "love" is deliberately
    // untagged; Ps 11:7 is OT with a two-ID span (the H853 particle riding along).
    beforeAll(async () => {
        await db.verses.bulkPut([
            {
                id: 'DBY.John.3.16', translationId: 'DBY', book: 'John', chapter: 3, verse: 16, osisId: 'John.3.16',
                text: 'For God so loved the world',
                lemmas: 'G2316 G25 G2889',
                align: '[[4,7,"G2316"],[11,16,"G25"],[21,26,"G2889"]]',
            },
            {
                id: 'DBY.John.11.3', translationId: 'DBY', book: 'John', chapter: 11, verse: 3, osisId: 'John.11.3',
                text: 'he whom thou lovest is sick',
                lemmas: 'G5368',
                align: '[[13,19,"G5368"]]',
            },
            {
                id: 'DBY.Rom.12.9', translationId: 'DBY', book: 'Rom', chapter: 12, verse: 9, osisId: 'Rom.12.9',
                text: 'Let love be unfeigned',
                lemmas: 'G505',
                align: '[[12,21,"G505"]]',
            },
            {
                id: 'DBY.Ps.11.7', translationId: 'DBY', book: 'Ps', chapter: 11, verse: 7, osisId: 'Ps.11.7',
                text: 'the LORD loveth righteousness',
                lemmas: 'H3068 H157 H6664',
                align: '[[4,8,"H3068"],[9,15,"H157 H853"],[16,29,"H6664"]]',
            },
        ]);
        await installPostings('DBY');
        await db.lexicon.bulkPut([
            { id: 'G25', strongsNumber: 'G25', language: 'greek', lemma: 'ἀγαπάω', transliteration: 'agapao', gloss: 'to love' },
            { id: 'G5368', strongsNumber: 'G5368', language: 'greek', lemma: 'φιλέω', transliteration: 'phileo', gloss: 'to love, kiss' },
            { id: 'H157', strongsNumber: 'H157', language: 'hebrew', lemma: 'אָהַב', transliteration: 'ahab', gloss: 'to love' },
        ]);
    });

    describe('lemmaGroupSearch', () => {
        // The caller owns inflection rules; these stand in for the patterns it builds
        const LOVE_VARIANTS = /\blov(?:e|ed|est|eth)\b/gi;
        const LOVE_EXACT = /\blove\b/gi;
        const LOVETH_EXACT = /\bloveth\b/gi;
        // Candidates come from the search index in the app; here, every fixture verse
        const ALL = ['DBY.John.11.3', 'DBY.John.3.16', 'DBY.Ps.11.7', 'DBY.Rom.12.9'];

        it('groups occurrences of an English word by aligned lemma, untagged last', async () => {
            const { groups, totalHits, totalVerses } = await lemmaGroupSearch(ALL, LOVE_VARIANTS);
            expect(totalHits).toBe(4);
            expect(totalVerses).toBe(4);
            // One hit each: G25, G5368, H157 (not the H853 riding with it), untagged bucket for Rom 12:9
            const ids = groups.map(g => g.strongsId);
            expect(ids).toContain('G25');
            expect(ids).toContain('G5368');
            expect(ids).toContain('H157');
            expect(ids).not.toContain('H853');
            expect(ids[ids.length - 1]).toBeNull();
            const agapao = groups.find(g => g.strongsId === 'G25')!;
            expect(agapao.entry?.transliteration).toBe('agapao');
            expect(agapao.hitCount).toBe(1);
            expect(agapao.surfaces).toEqual([{ surface: 'loved', count: 1 }]);
            expect(agapao.results.map(r => r.verse.osisId)).toEqual(['John.3.16']);
        });

        it('credits a span of a rider and a content word to the content word only', async () => {
            const { groups, totalHits, sharedHits } = await lemmaGroupSearch(ALL, LOVETH_EXACT);
            expect(totalHits).toBe(1);
            expect(groups.map(g => [g.strongsId, g.hitCount])).toEqual([['H157', 1]]);
            expect(sharedHits).toBe(0);
        });

        it('collects unaligned occurrences in the null group', async () => {
            const { groups } = await lemmaGroupSearch(ALL, LOVE_EXACT);
            const untagged = groups.find(g => g.strongsId === null)!;
            expect(untagged.results.map(r => r.verse.osisId)).toEqual(['Rom.12.9']);
            expect(untagged.entry).toBeNull();
        });

        it('groups only the candidates it is given', async () => {
            const nt = await lemmaGroupSearch(ALL.filter(id => !id.startsWith('DBY.Ps.')), LOVE_VARIANTS);
            expect(nt.totalHits).toBe(3);
            expect(nt.groups.some(g => g.strongsId === 'H157')).toBe(false);
        });

        it('missing lexicon entries yield a group with entry null', async () => {
            const { groups } = await lemmaGroupSearch(ALL, /\bGod\b/gi);
            const god = groups.find(g => g.strongsId === 'G2316');
            expect(god?.hitCount).toBe(1);
            expect(god?.entry).toBeNull();
        });
    });

    describe('lemmaGroupSearch riders and shared occurrences (issue #517)', () => {
        // Each verse holds one occurrence of the word its test searches for.
        beforeAll(async () => {
            const verse = (osis: string, text: string, align: [number, number, string][]) => {
                const [book, chapter, v] = osis.split('.');
                return {
                    id: `RDR.${osis}`, translationId: 'RDR', book, chapter: Number(chapter), verse: Number(v), osisId: osis, text,
                    lemmas: [...new Set(align.flatMap(([, , ids]) => ids.split(' ')))].join(' '),
                    align: JSON.stringify(align),
                };
            };
            await db.verses.bulkPut([
                verse('John.13.35', 'have love one to another', [[0, 4, 'G2192'], [5, 9, 'G3588 G26'], [10, 13, 'G240']]),
                verse('John.1.1', 'In the beginning was the Word', [[3, 6, 'G3588'], [7, 16, 'G746'], [21, 24, 'G3588'], [25, 29, 'G3056']]),
                // Two riders alone on one span: not in the real data, but the rule must hold
                verse('Gen.3.1', 'and the serpent', [[4, 7, 'H853 G3588'], [8, 15, 'H5175']]),
                verse('Exod.24.4', 'twelve pillars', [[0, 6, 'H8147 H6240'], [7, 14, 'H4676']]),
                verse('Rom.9.14', 'God forbid', [[4, 10, 'G3588 G1096 G3361']]),
                // "seventy" covered by two overlapping spans, one carrying a rider
                verse('Exod.24.1', 'seventy elders', [[0, 4, 'H7657'], [3, 7, 'H853 H376'], [8, 14, 'H2205']]),
                verse('Neh.7.17', 'threescore', [[0, 10, 'H7970 H8346 H3967']]),
                verse('Rom.5.5', 'the love of God', [[0, 8, 'G3588 G26'], [12, 15, 'G2316']]),
                verse('Matt.10.2', 'the twelve apostles', [[0, 10, 'G3588 G1427 G1177'], [11, 19, 'G652']]),
                // The KJV's own shape for John 1:1: article and noun on one span
                // A possessive split over two spans, as the ASV aligns John 13:14
                verse('John.13.14', 'wash one another’s feet', [[0, 4, 'G3538'], [9, 16, 'G3588'], [17, 18, 'G2962'], [19, 23, 'G4228']]),
                // A mixed span over the comma alone
                verse('Gal.5.22', 'love, joy', [[4, 5, 'G3588 G26']]),
                verse('John.1.14', 'And the Word was made flesh', [[0, 3, 'G2532'], [4, 12, 'G3588 G3056'], [13, 21, 'G1096'], [22, 27, 'G4561']]),
            ]);
        });

        const search = (ids: string[], word: string) => lemmaGroupSearch(ids.map(o => `RDR.${o}`), new RegExp(`\\b${word}\\b`, 'gi'));
        const credits = (r: { groups: { strongsId: string | null; hitCount: number }[] }) =>
            Object.fromEntries(r.groups.map(g => [g.strongsId, g.hitCount]));

        it('credits a rider with a content word to the content word only', async () => {
            const r = await search(['John.13.35'], 'love');
            expect(credits(r)).toEqual({ G26: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 0]);
        });

        it('credits a rendering of the rider to the rider only when it shares a span with a content word', async () => {
            const the = await search(['Rom.5.5'], 'the');
            expect(credits(the)).toEqual({ G3588: 1 });
            expect([the.totalHits, the.sharedHits]).toEqual([1, 0]);
            const love = await search(['Rom.5.5'], 'love');
            expect(credits(love)).toEqual({ G26: 1 });
            expect([love.totalHits, love.sharedHits]).toEqual([1, 0]);
        });

        it('credits a rendering of the rider to the rider only beside two content words', async () => {
            const r = await search(['Matt.10.2'], 'the');
            expect(credits(r)).toEqual({ G3588: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 0]);
        });

        it('credits a rider standing alone to itself', async () => {
            const r = await search(['John.1.1'], 'the');
            expect(credits(r)).toEqual({ G3588: 2 });
            expect([r.totalHits, r.sharedHits]).toEqual([2, 0]);
        });

        it('credits two riders standing alone to both and counts the occurrence as shared', async () => {
            const r = await search(['Gen.3.1'], 'the');
            expect(credits(r)).toEqual({ H853: 1, G3588: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('credits two content words to both and counts the occurrence as shared', async () => {
            const r = await search(['Exod.24.4'], 'twelve');
            expect(credits(r)).toEqual({ H8147: 1, H6240: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('drops the rider from a span of a rider and two content words', async () => {
            const r = await search(['Rom.9.14'], 'forbid');
            expect(credits(r)).toEqual({ G1096: 1, G3361: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('pools the numbers of every span covering an occurrence before dropping riders', async () => {
            const r = await search(['Exod.24.1'], 'seventy');
            expect(credits(r)).toEqual({ H7657: 1, H376: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('credits a phrase to the article and the noun when its "the" stands on its own span', async () => {
            const r = await search(['John.1.1'], 'the Word');
            expect(credits(r)).toEqual({ G3588: 1, G3056: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('credits a phrase the same way when the article and the noun share one span', async () => {
            const r = await search(['John.1.14'], 'the Word');
            expect(credits(r)).toEqual({ G3588: 1, G3056: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 1]);
        });

        it('keeps the article out of a phrase whose words do not render it', async () => {
            const r = await search(['John.1.14'], 'Word was');
            expect(credits(r)).toEqual({ G3056: 1, G1096: 1 });
        });

        it('credits a word split over a rider-only span and a content span to the content number only', async () => {
            const r = await search(['John.13.14'], 'another’s');
            expect(credits(r)).toEqual({ G2962: 1 });
            expect([r.totalHits, r.sharedHits]).toEqual([1, 0]);
        });

        it('sends a phrase whose only covering span touches it at a comma to the unaligned group', async () => {
            const r = await search(['Gal.5.22'], 'love, joy');
            expect(credits(r)).toEqual({ null: 1 });
            expect([r.totalHits, r.totalVerses, r.sharedHits]).toEqual([1, 1, 0]);
        });

        it('group sums exceed totalHits by the extra credits of the shared occurrences', async () => {
            const all = ['John.13.35', 'John.1.1', 'Gen.3.1', 'Exod.24.4', 'Rom.9.14', 'Exod.24.1', 'Neh.7.17'];
            const r = await search(all, '(?:love|the|twelve|forbid|seventy|threescore)');
            // Occurrences: love 1, the 3, twelve 1, forbid 1, seventy 1, threescore 1.
            // Credits beyond the first: Gen.3.1 "the" 1, twelve 1, forbid 1, seventy 1, threescore 2.
            expect(r.totalHits).toBe(8);
            expect(r.sharedHits).toBe(5);
            const sum = r.groups.reduce((s, g) => s + g.hitCount, 0);
            expect(sum - r.totalHits).toBe(1 + 1 + 1 + 1 + 2);
            expect(credits(r)).toEqual({
                G26: 1, G3588: 3, H853: 1, H8147: 1, H6240: 1, G1096: 1, G3361: 1, H7657: 1, H376: 1, H7970: 1, H8346: 1, H3967: 1,
            });
        });
    });
    describe('strongsSearch with alignment', () => {
        it('reports the real English surface and true occurrence count', async () => {
            const results = await strongsSearch('DBY', 'G25');
            expect(results).toHaveLength(1);
            expect(results[0].matches).toEqual([{ surface: 'loved', count: 1 }]);
            expect(results[0].hitCount).toBe(1);
        });

        it('finds IDs that only appear inside multi-ID spans', async () => {
            // H853 is in the align span but NOT in the deduped lemma bag?
            // No - lemmas is a superset by construction. Here it's absent
            // from lemmas, so the verse must NOT match (lemmas gates the scan).
            expect(await strongsSearch('DBY', 'H853')).toEqual([]);
            // H157 is in both: alignment supplies the surface.
            const results = await strongsSearch('DBY', 'H157');
            expect(results[0].matches).toEqual([{ surface: 'loveth', count: 1 }]);
        });
    });
});

describe('the original the comparison names for the words clicked', () => {
    /** Text cut at the bars; each piece with its numbers, as the KJV aligns them. */
    const verse = (...pieces: [string, string?][]) => {
        let text = '';
        const spans: [number, number, string][] = [];
        for (const [words, numbers] of pieces) {
            if (text) text += ' ';
            if (numbers) spans.push([text.length, text.length + words.length, numbers]);
            text += words;
        }
        return { text, align: JSON.stringify(spans) };
    };
    const named = (v: ReturnType<typeof verse>, words: string) => {
        const start = v.text.indexOf(words);
        return originalBehind(v, start, start + words.length, 'word');
    };

    it('is the word\'s own, also when "the" was clicked with it', () => {
        const acts = verse(['a hair', 'G2359'], ['fall', 'G4098'], ['from', 'G1537'], ['the head', 'G3588 G2776'], ['of any', 'G3762']);
        expect(['head', 'the head', 'the head of', 'the'].map((w) => named(acts, w))).toEqual(['G2776', 'G2776', 'G2776', 'G3588']);
        expect(named(verse(['God', 'H430'], ['created', 'H853 H1254']), 'created')).toBe('H1254');
    });

    it('stays the article where the words clicked render it themselves', () => {
        // Matthew 5:44, John 11:30, Luke 3:33, Colossians 1:2, 1 Corinthians 7:32
        const hate = verse(['do good', 'G4160 G2573'], ['to them that hate', 'G3588 G3404'], ['you', 'G5209']);
        expect(['them that', 'to them', 'hate', 'them that hate'].map((w) => named(hate, w))).toEqual(['G3588', 'G3588', 'G3404', 'G3404']);
        expect(['that', 'place'].map((w) => named(verse(['in', 'G1722'], ['that place', 'G3588 G5117']), w))).toEqual(['G3588', 'G5117']);
        expect(named(verse(['which was', 'G3588 G2074'], ['the son'], ['of Phares', 'G3588 G5329']), 'which was the son')).toBe('G3588');
        expect(named(verse(['which are', 'G3588 G2857'], ['at Colosse']), 'which are at Colosse')).toBe('G3588');
        const lord = verse(['the things', 'G3588'], ['that belong to the Lord', 'G3588 G2962']);
        expect(['the things', 'belong', 'Lord'].map((w) => named(lord, w))).toEqual(['G3588', undefined, 'G2962']);
    });

    it('is none for a small word of a phrase whose main word was not clicked (issue #630)', () => {
        // Proverbs 10:26
        const sluggard = verse(['so is the sluggard', 'H6102'], ['to them that send', 'H7971'], ['him.']);
        expect(['them that', 'to', 'send', 'them that send', 'is', 'is the sluggard'].map((w) => named(sluggard, w))).toEqual([undefined, undefined, 'H7971', 'H7971', undefined, 'H6102']);
        const peter = verse(['said', 'G3004'], ['unto Peter', 'G3588 G4074']);
        expect(['unto', 'unto Peter'].map((w) => named(peter, w))).toEqual([undefined, 'G4074']);
        expect(named(verse(['by'], ['the way side', 'G3588 G3598']), 'side')).toBeUndefined();
        expect(named(verse(['the head', 'H853 H7218']), 'the')).toBeUndefined();
    });

    it('is the first phrase\'s whose main word was clicked', () => {
        const v = verse(['that he made', 'H6213'], ['the heaven', 'H8064'], ['and the earth', 'H776']);
        expect(['the heaven and', 'made the heaven', 'heaven and the'].map((w) => named(v, w))).toEqual(['H8064', 'H6213', 'H8064']);
        const split = verse(['And he', 'H559'], ['spake', 'H1696']);
        expect(named(split, 'he spake')).toBe('H559');
        expect(named(verse(['that he made', 'H6213'], ['all', 'H3605']), 'that he')).toBeUndefined();
    });

    it('is a small word\'s own where no better word has the number', () => {
        const v = verse(['upon', 'H5921'], ['him', 'G846'], ['not', 'H3808'], ['all his', 'H3605'], ['and it came to pass', 'H1961']);
        expect(['upon', 'him', 'not', 'all', 'came to pass'].map((w) => named(v, w))).toEqual(['H5921', 'G846', 'H3808', 'H3605', 'H1961']);
    });

    it('is a pronoun\'s for the pronoun, not for the preposition English sets before it', () => {
        const v = verse(['he said', 'G2036'], ['unto them', 'G846'], ['upon him', 'H5921'], ['his own', 'G2398']);
        expect(['unto', 'them', 'unto them', 'upon', 'own'].map((w) => named(v, w))).toEqual([undefined, 'G846', 'G846', 'H5921', 'G2398']);
    });

    it('is the verb\'s for "to be", "to have" and "to make", not for the words beside them', () => {
        const v = verse(['Thou shalt also make', 'H6213'], ['are ye', 'G1510'], ['which had', 'G2192'], ['could not', 'G1410 G3756'], ['and did', 'H6213'], ['he will save', 'H3467'], ['none', 'H369'], ['save Caleb', 'H3612']);
        expect(['also', 'make', 'ye', 'are', 'which', 'had', 'could', 'did', 'he will', 'save'].map((w) => named(v, w))).toEqual([undefined, 'H6213', undefined, 'G1510', undefined, 'G2192', 'G1410', 'H6213', undefined, 'H3467']);
        expect(originalBehind(v, v.text.lastIndexOf('save'), v.text.lastIndexOf('save') + 4, 'word')).toBeUndefined();
    });

    it('is none for the helping word of a verb that stands further on', () => {
        // 1 Thessalonians 5:9
        const v = verse(['For God', 'G3754 G2316'], ['hath', 'G5087'], ['not', 'G3756'], ['appointed', 'G5087'], ['us', 'G2248']);
        expect(['hath', 'not', 'hath not', 'appointed', 'hath not appointed'].map((w) => named(v, w))).toEqual([undefined, 'G3756', 'G3756', 'G5087', 'G5087']);
    });

    it('passes over "it came to pass" and "I pray thee" on the number of another word', () => {
        const cain = verse(['in process of time', 'H7093'], ['it came to pass, that Cain', 'H7014'], ['brought', 'H935']);
        expect(['it came', 'pass,', 'pass, that Cain'].map((w) => named(cain, w))).toEqual([undefined, undefined, 'H7014']);
        const go = verse(['I pray thee, go in', 'H935']);
        expect(['pray thee,', 'go'].map((w) => named(go, w))).toEqual([undefined, 'H935']);
        expect(named(verse(['and pass over', 'H5674']), 'pass')).toBe('H5674');
    });

    it('stays where the small word is part of what the number means', () => {
        expect(named(verse(['and brought again', 'H7725']), 'again')).toBe('H7725');
        expect(named(verse(['which came out', 'H3318']), 'out')).toBe('H3318');
        expect(named(verse(['every man', 'G1538']), 'every')).toBe('G1538');
    });

    it('is a small word\'s own where that is what it renders', () => {
        expect(named(verse(['the will', 'G3588 G2307'], ['of his Father', 'G3588 G3962']), 'will')).toBe('G2307');
        expect(named(verse(['his own', 'G3588 G2398'], ['glory', 'G1391']), 'own')).toBe('G2398');
    });

    it('is the first number of a span without an article, as the verse has it, and none where nothing is tagged', () => {
        const v = verse(['twelve', 'H8147 H6240'], ['supplied'], ['pillars', 'H4676']);
        expect(['twelve', 'supplied', 'supplied pillars'].map((w) => named(v, w))).toEqual(['H8147', undefined, 'H4676']);
    });

    it('is the number of the word itself in a tagging by word, which has no phrases', () => {
        const dby = { text: 'again he returned', align: '[[0,5,"H7725"],[9,17,"H7725"]]' };
        expect(originalBehind(dby, 0, 5, 'word-type')).toBe('H7725');
        const one = { text: 'one man to another', align: '[[0,3,"H120"],[4,7,"H120"],[11,18,"H120"]]' };
        expect([originalBehind(one, 0, 3, 'word-type'), originalBehind(one, 0, 3, 'word')]).toEqual(['H120', undefined]);
    });
});

describe('getStrongsForVerse', () => {
    it('returns the lexicon entries for a tagged verse, deduplicated', async () => {
        const entries = await getStrongsForVerse('ASV', 'Gen.2.4');
        expect(entries.map(e => e.id)).toEqual(['H1254']);
    });

    it('returns empty for untagged verses and unknown references', async () => {
        expect(await getStrongsForVerse('KJV', 'Gen.1.1')).toEqual([]);
        expect(await getStrongsForVerse('ASV', 'Gen.99.1')).toEqual([]);
    });
});

describe('strongsReach', () => {
    it('gives the verses of a number and the original\'s count where the index has one, and nothing before the index is installed', async () => {
        const row = (strongsId: string, osisIds: string[], inOriginal?: number) => ({ translationId: 'SHORT', strongsId, osisIds, ...(inOriginal ? { inOriginal } : {}) });
        await db.strongsPostings.bulkPut([row('H3605', ['Gen.1.21', 'Gen.1.25'], 4241), row('H430', ['Gen.1.1']), row('G4990', [], 24)]);
        expect(await strongsReach('SHORT', ['H3605'])).toEqual(new Map());
        await db.datasets.put({ id: 'strongs-index:short', version: 't', contentHash: 't', installedAt: 0, recordCount: 3 });
        expect(Object.fromEntries(await strongsReach('SHORT', ['H3605', 'H430', 'G4990', 'H1']))).toEqual({
            H3605: { verses: 2, inOriginal: 4241 }, H430: { verses: 1, inOriginal: undefined }, G4990: { verses: 0, inOriginal: 24 },
        });
        // An empty posting is not a result
        expect(await strongsSearch('SHORT', 'G4990')).toEqual([]);
    });
});
