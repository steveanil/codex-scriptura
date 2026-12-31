import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll } from 'vitest';
import type { LexiconEntry } from '@codex-scriptura/core';
import { db } from './database';
import { searchLexicon } from './lexicon';

function entry(id: string, lemma: string, transliteration: string, gloss: string, strongsNumber = id): LexiconEntry {
    return { id, strongsNumber, language: id.startsWith('H') ? 'hebrew' : 'greek', lemma, transliteration, gloss };
}

beforeAll(async () => {
    await db.lexicon.bulkPut([
        entry('G25', 'ἀγαπάω', 'agapáō', 'to love (in a social or moral sense)'),
        entry('G26', 'ἀγάπη', 'agápē', 'love, benevolence'),
        entry('G27', 'ἀγαπητός', 'agapētós', 'beloved'),
        entry('G1266', 'διαμερίζω', 'diamerízō', 'cloven, divide, part'),
        entry('G4375', 'προσφιλής', 'prosphilḗs', 'lovely, acceptable'),
        entry('G266', 'ἁμαρτία', 'hamartía', 'sin, offence'),
        entry('G1506', 'εἰλικρινής', 'eilikrinḗs', 'sincere'),
        entry('G4616', 'σινδών', 'sindṓn', 'linen'),
        entry('G444', 'ἄνθρωπος', 'ánthrōpos', 'son of man'),
        entry('G445', 'ἀνθύπατος', 'anthýpatos', 'son of mankind'),
        entry('G3475', 'Μωσῆς Μωϋσῆς', 'Mōsēs', 'Moses'),
        entry('H157', 'אָהַב אָהֵב', "'âhab", 'have affection, love'),
        entry('H158', 'אַהַב', "'ahab", 'amours, loves'),
        entry('G2192', 'ἔχω', 'échō', 'be, have'),
        entry('G203', 'ἀκροβυστία', 'akrobystía', 'uncircumcised (with G2192 (ἔχω))'),
        entry('G3056', 'λόγος', 'lógos', 'account, word'),
        entry('H7965', 'שָׁלוֹם', 'shalowm', 'safe, well'),
        entry('H3588', 'כִּי', 'kiy', 'that'),
        entry('H2617', 'חֵסֵד', 'checed', 'kindness'),
        entry('H2618', 'חֶסֶד', 'Checed', 'Chesed, an Israelite'),
        entry('H3590', 'כִּידוֹד', 'kiydowd', 'a flame'),
        entry('H168', 'אוֹהֶל', 'ohel', 'a tent (as clearly conspicuous from a distance)'),
        entry('H169', 'אוֹהֶל', 'Ohel', 'Ohel, an Israelite'),
        entry('O1', 'q', 'oheliym', 'y'),
        // Exact-match fixtures: the longer name sorts first in table order
        entry('C1', 'בֵּית אֵל', "Beyth-'El", 'Bethel'),
        entry('C2', 'בַּיִת', 'bayith', 'house'),
        entry('D1', 'q', 'abel', 'y'),
        entry('D2', 'q', 'ab', 'y'),
        entry('E1', 'אֲבִי־עַלבּוֹן', 'x', 'y'),
        entry('F1', 'q', 'x', 'godly (-ly)'),
        // Rank fixtures: ids sort in the opposite order to the expected ranks
        entry('A1', 'zebra', 'x', 'y'),
        entry('A2', 'q', 'zebrakos', 'y'),
        entry('A3', 'q', 'x', 'a zebra'),
        entry('A4', 'q', 'x', 'y', 'Zebra'),
        entry('B1', 'okapi', 'x', 'y'),
        entry('B2', 'q', 'okapis', 'y'),
        entry('B3', 'q', 'x', 'y', 'Okapi'),
    ]);
});

const ids = (hits: LexiconEntry[]) => hits.map((e) => e.id);

describe('searchLexicon', () => {
    it('matches a gloss on whole words only', async () => {
        expect(ids(await searchLexicon('love'))).toEqual(['G25', 'G26', 'H157']);
        expect(ids(await searchLexicon('sin'))).toEqual(['G266']);
    });

    it('matches a multi-word query as a phrase', async () => {
        expect(ids(await searchLexicon('son of man'))).toEqual(['G444']);
        expect(ids(await searchLexicon('of man'))).toEqual(['G444']);
    });

    it("uses the caller's gloss pattern instead of the whole-word rule", async () => {
        const family = /\b(?:loveth|loved|loves|love)\b/gi;
        expect(ids(await searchLexicon('love', { gloss: family }))).toEqual(['G25', 'G26', 'H157', 'H158']);
    });

    it('gives the same answer twice from one g-flagged pattern', async () => {
        const family = /\b(?:loves|love)\b/gi;
        const first = ids(await searchLexicon('love', { gloss: family }));
        const second = ids(await searchLexicon('love', { gloss: family }));
        expect(first).toEqual(['G25', 'G26', 'H157', 'H158']);
        expect(second).toEqual(first);
    });

    it('matches the start of a transliterated word with accents folded', async () => {
        expect(ids(await searchLexicon('agap'))).toEqual(['G25', 'G26', 'G27']);
        expect(ids(await searchLexicon('agape'))).toEqual(['G26', 'G27']);
        expect(ids(await searchLexicon('gap'))).toEqual([]);
    });

    it('matches the start of a lemma, accents and points folded on both sides', async () => {
        expect(ids(await searchLexicon('αγαπ'))).toEqual(['G25', 'G26', 'G27']);
        expect(ids(await searchLexicon('ἀγάπη'))).toEqual(['G26', 'G27']);
        expect(ids(await searchLexicon('אהב'))).toEqual(['H157', 'H158']);
        expect(ids(await searchLexicon('μωυ'))).toEqual(['G3475']);
    });

    it('finds a lemma typed in its own script even when a gloss cites it', async () => {
        expect(ids(await searchLexicon('ἔχω'))).toEqual(['G203', 'G2192']);
    });

    it('takes a final letter typed in its usual form as the same letter', async () => {
        expect(ids(await searchLexicon('λογοσ'))).toEqual(['G3056']);
        expect(ids(await searchLexicon('שלומ'))).toEqual(['H7965']);
        expect(ids(await searchLexicon('λόγος'))).toEqual(['G3056']);
    });

    it('puts a lemma equal to the query before lemmas that only start with it or hold it as one word', async () => {
        expect(ids(await searchLexicon('בית'))).toEqual(['C2', 'C1']);
        expect(ids(await searchLexicon('בֵּית אֵל'))).toEqual(['C1']);
    });

    it('puts a transliteration equal to the query before ones that only start with it', async () => {
        expect(ids(await searchLexicon('ab'))).toEqual(['D2', 'D1']);
    });

    it('reaches the parts of a lemma joined by a maqqef, and the whole of it however its words are joined', async () => {
        expect(ids(await searchLexicon('עלבון'))).toEqual(['E1']);
        expect(ids(await searchLexicon('אבי עלבון'))).toEqual(['E1']);
        expect(ids(await searchLexicon('אבי־עלבון'))).toEqual(['E1']);
    });

    it('treats repeated spaces in the query as one', async () => {
        expect(ids(await searchLexicon('בית  אל'))).toEqual(['C1']);
    });

    it('finds nothing for punctuation alone', async () => {
        expect(await searchLexicon('(')).toEqual([]);
        expect(await searchLexicon(' - ')).toEqual([]);
    });

    // Word Study (WordStudyResults.svelte) always passes buildWordPattern(q, includeVariants);
    // in exact mode that is this ASCII \b...\b regex, which never matches Greek or Hebrew.
    describe('called the way Word Study calls it', () => {
        const app = (q: string) => searchLexicon(q, { gloss: new RegExp(`\\b${q}\\b`, 'gi') });

        it('an English word finds the glosses that hold it', async () => {
            expect(ids(await app('love'))).toEqual(['G25', 'G26', 'H157']);
        });

        it('a Greek word finds its lemma, not the gloss that cites it', async () => {
            expect(ids(await app('ἔχω'))).toEqual(['G2192']);
        });

        it('a Hebrew word finds its lemma', async () => {
            expect(ids(await app('שָׁלוֹם'))).toEqual(['H7965']);
        });
    });

    // The lexicon's own spelling of these is not what the Bible has or a student types (issue #565)
    describe('with other spellings asked for', () => {
        const marked = async (q: string, gloss?: RegExp) =>
            (await searchLexicon(q, { gloss, otherSpellings: true })).map((e) => (e.otherSpelling ? `${e.id} respelled` : e.id));

        it('finds a word by a spelling the lexicon does not use, and marks it', async () => {
            expect(await marked('שלם')).toEqual(['H7965 respelled']);
            expect(await marked('shalom')).toEqual(['H7965 respelled']);
            expect(await marked('ekho')).toEqual(['G2192 respelled']);
        });

        it('gives the entry as it is stored', async () => {
            const [hit] = await searchLexicon('shalom', { otherSpellings: true });
            expect(hit).toEqual({ ...(await db.lexicon.get('H7965')), otherSpelling: true });
        });

        it('lists them after everything the query matches as typed, whose order does not change', async () => {
            // kiy starts with "ki" and is also the whole word respelled, kiydowd only starts with it
            expect(await marked('ki')).toEqual(['H3588', 'H3590', 'H3588 respelled']);
            expect(await marked('zebra')).toEqual(['A4', 'A3', 'A1']);
            expect(await marked('okapi')).toEqual(['B3', 'B2', 'B1']);
        });

        it('gives none for an English word a gloss holds', async () => {
            expect(await marked('well')).toEqual(['H7965']);
            expect(await marked('linen', /\blinen\b/gi)).toEqual(['G4616']);
        });

        it('a gloss that only names the word itself does not keep them out', async () => {
            expect(await marked('chesed')).toEqual(['H2618', 'H2617 respelled']);
            // A match in any other gloss makes it English
            expect(await marked('chesed', /\b(?:chesed|linen)\b/gi)).toEqual(['G4616', 'H2618']);
        });

        it('a name spelled like a word does not hide the word', async () => {
            expect(await marked('ohel')).toEqual(['H169', 'H168']);
            // oheliym only begins with it, and is found while no gloss names the query
            expect(await marked('oheliy')).toEqual(['O1']);
            // Beside a gloss that is English it stays out, as mustard does for "sin"
            expect(await marked('ohel', /\b(?:ohel|linen)\b/gi)).toEqual(['G4616', 'H169']);
            expect(ids(await searchLexicon('ohel'))).toEqual(['H169']);
        });

        it('gives none unless they are asked for', async () => {
            for (const q of ['שלם', 'shalom', 'ekho']) expect(ids(await searchLexicon(q)), q).toEqual([]);
        });
    });

    it("matches a Strong's number exactly", async () => {
        expect(ids(await searchLexicon('g26'))).toEqual(['G26']);
        expect(ids(await searchLexicon('G2'))).toEqual([]);
    });

    it("gives Strong's number, gloss, then lemma, and drops transliteration hits when a gloss matches", async () => {
        expect(ids(await searchLexicon('zebra'))).toEqual(['A4', 'A3', 'A1']);
    });

    it("gives Strong's number, then transliteration, then lemma when no gloss matches", async () => {
        expect(ids(await searchLexicon('okapi'))).toEqual(['B3', 'B2', 'B1']);
    });

    it('returns nothing for an empty or blank query', async () => {
        expect(await searchLexicon('')).toEqual([]);
        expect(await searchLexicon('   ')).toEqual([]);
    });
});
