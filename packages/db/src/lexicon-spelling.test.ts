import { describe, it, expect } from 'vitest';
import { otherSpellingOf } from './lexicon-spelling';

/** What the comparison says of a Hebrew entry with this lemma and transliteration. */
const hebrew = (query: string, lemma: string, transliteration = '') => otherSpellingOf(query)?.({ language: 'hebrew', lemma, transliteration }) ?? null;
const heard = (query: string, transliteration: string) => hebrew(query, '', transliteration);
const greek = (query: string, transliteration: string) => otherSpellingOf(query)?.({ language: 'greek', lemma: '', transliteration }) ?? null;

describe('otherSpellingOf: Hebrew script', () => {
    it('lets a vav or yod that carries a vowel be left out, as the Bible does', () => {
        expect(hebrew('אלהים', 'אֱלוֹהִים')).toBe('whole');
        expect(hebrew('יהוה', 'יְהוֹוָה')).toBe('whole');
        expect(hebrew('משה', 'מוֹשֶׁה')).toBe('whole');
        expect(hebrew('נבאים', 'נְבִיאִים')).toBe('whole');
        expect(hebrew('אֱלֹהִים', 'אֱלוֹהִים')).toBe('whole');
    });

    it('sees the vowel letter under the glide the lexicon writes on it', () => {
        expect(hebrew('נח', 'נוַֹח')).toBe('whole');
        expect(hebrew('יהושע', 'יְהוֹשׁוַּע יְהוֹשׁוַּע')).toBe('whole');
    });

    it('keeps a vav or yod that is a consonant', () => {
        expect(hebrew('ים', 'יוֹם')).toBe('whole');
        expect(hebrew('ום', 'יוֹם')).toBeNull();
        expect(hebrew('דד', 'דָּוִד')).toBeNull();
        expect(hebrew('עון', 'עָווֹן')).toBe('whole');
        expect(hebrew('ען', 'עָווֹן')).toBeNull();
        expect(hebrew('צון', 'צִּיוֹן')).toBeNull();
        expect(hebrew('בת', 'בַּיִת')).toBeNull();
    });

    it('keeps a closing vowel letter', () => {
        expect(hebrew('כל', 'כְּלִי')).toBeNull();
        expect(hebrew('ל', 'לוֹ')).toBeNull();
    });

    it('takes the two tavs the lexicon writes for a doubled one as one', () => {
        expect(hebrew('עתה', 'עַתּתָּה')).toBe('whole');
        expect(hebrew('אתה', 'אַתּתָּה אַתּתָּ אַת')).toBe('part');
    });

    it('compares a name of several words whole, or one of its words', () => {
        expect(hebrew('חצר עינן', 'חֲצַר עֵינָן')).toBe('whole');
        expect(hebrew('חצור חדתה', 'חָצוֹר חֲדַתּתָּה')).toBe('whole');
        expect(hebrew('חצר חדתה', 'חָצוֹר חֲדַתּתָּה')).toBe('whole');
        expect(hebrew('חצר', 'חָצוֹר חֲדַתּתָּה')).toBe('part');
        expect(hebrew('חצר חדתה בית', 'חָצוֹר חֲדַתּתָּה')).toBeNull();
    });
});

describe('otherSpellingOf: Hebrew in Latin letters', () => {
    it.each([
        ['elohim', 'elohiym'], ['shalom', 'shalowm'], ['ruach', 'ruwach'], ['adonai', 'Adonay'], ['yerushalayim', 'Yruwshalaim'], // vowel letters
        ['hesed', 'checed'], ['ruah', 'ruwach'], ['melech', 'melek'], ['melekh', 'melek'], ['chokhmah', 'chokmah'], // ch, kh, h
        ['torah', 'towrah'], ['berit', 'briyth'], ['shabat', 'shabbath'], // t and th, doubled letters
        ['kadosh', 'qadowsh'], ['navi', "nabiy'"], ['nefesh', 'nephesh'], ['tzedakah', 'tsdaqah'], ['mitzvah', 'mitsvah'],
        ['sheol', "sh'owl"], ['tehom', 'thowm'], ['tehillah', 'thillah'], ['yehoshua', 'Yhowshuwa`'], // a sheva
        ['tora', 'towrah'], ['yeshua', 'yshuw`ah'],
        ['mitswah', 'mitsvah'], ['ḥesed', 'checed'], ['šālôm', 'shalowm'], ['ṣədāqāh', 'tsdaqah'], ['rûaḥ', 'ruwach'],
    ])('%s is %s', (typed, stored) => expect(heard(typed, stored)).toBe('whole'));

    it.each([
        ['kadosh', 'chodesh'], ['shalom', 'shilluwm'], ['shalom', 'calowm'], ['torah', "towra'"], ['melek', 'melach'],
        ['qol', 'kol'], ['eloh', 'elohiym'], ['berit', "bara'"], ['torach', 'towrah'], ['wet', 'Beyth'], ['raw', 'rab'],
    ])('%s is not %s', (typed, stored) => expect(heard(typed, stored)).toBeNull());

    it('takes yahav for the verb it is, not for the Name', () => {
        expect(heard('yahav', 'yahab')).toBe('whole');
        expect(heard('yahav', 'Yhovah')).toBeNull();
    });

    it("takes any vowels for the Name, which the lexicon gives Adonai's", () => {
        for (const typed of ['YHWH', 'YHVH', 'Yahweh', 'Yahveh', 'Yahwe', 'Yehovah']) {
            expect(heard(typed, 'Yhovah'), typed).toBe('whole');
            expect(heard(typed, 'Yhovih'), typed).toBe('whole');
            expect(heard(typed, 'hayah'), typed).toBeNull();
        }
    });
});

describe('otherSpellingOf: Greek in Latin letters', () => {
    it.each([
        ['kurios', 'kýrios'], ['psuche', 'psychḗ'], ['psukhe', 'psychḗ'], ['ecclesia', 'ekklēsía'], ['aggelos', 'ángelos'],
        ['euaggelion', 'euangélion'], ['agios', 'hágios'], ['fobos', 'phóbos'], ['rema', 'rhēma'], ['parresia', 'parrhēsía'],
    ])('%s is %s', (typed, stored) => expect(greek(typed, stored)).toBe('whole'));

    it('needs the rest of the word to agree', () => {
        expect(greek('kurio', 'kýrios')).toBeNull();
        expect(greek('kairos', 'kýrios')).toBeNull();
    });
});

it('has no looser rule for Greek script, a number or punctuation', () => {
    for (const query of ['λόγος', 'G26', '26', '(', '']) expect(otherSpellingOf(query), query).toBeNull();
});
