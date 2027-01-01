import type { LexiconEntry } from '@codex-scriptura/core';

/**
 * How a lexicon word is compared with what a person typed. `foldDiacritics`
 * is the strict comparison. `otherSpellingOf` is the looser one, for words
 * the lexicon spells another way: it has אֱלוֹהִים "elohiym" where the Bible
 * has אלהים and a student types "elohim". Both only build values to compare;
 * the stored lemma and transliteration are never changed.
 */

const FINAL_FORMS: Record<string, string> = { 'ς': 'σ', 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

/**
 * Lowercase, strip every combining mark and write final letters in their
 * usual form: "agápē" → "agape", "אָהַב" → "אהב", "λόγος" → "λογοσ". A
 * final letter is the same letter, so "λογοσ" still finds λόγος.
 */
export function foldDiacritics(s: string): string {
    return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[ςךםןףץ]/g, (c) => FINAL_FORMS[c]);
}

/** 'whole' when every word of the lemma is the query, 'part' when only one is (of a longer name, or of several forms), null when none is. */
export type SpellingTest = (entry: Pick<LexiconEntry, 'language' | 'lemma' | 'transliteration'>) => 'whole' | 'part' | null;

/** A test for entries that are the query in another spelling, or null for a query with no such rule (Greek script, a number). */
export function otherSpellingOf(query: string): SpellingTest | null {
    const folded = foldDiacritics(query);
    if (/[\p{Script=Greek}\p{N}]/u.test(folded)) return null;
    if (/[א-ת]/.test(folded)) {
        const typed = folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        return (entry) => (entry.language === 'hebrew' ? compareHebrew(typed, entry.lemma) : null);
    }
    const letters = typedLetters(query);
    if (!letters) return null;
    const hebrew = hebrewSoundPattern(letters);
    const greek = greekSounds(letters);
    return ({ language, transliteration }) => {
        const stored = latinLetters(transliteration);
        return (language === 'hebrew' ? hebrew.test(hebrewSounds(stored)) : greekSounds(stored) === greek) ? 'whole' : null;
    };
}

// ─── Hebrew script ────────────────────────────────────────

const HIRIQ = '\u05b4', HOLAM = '\u05b9', HOLAM_HASER = '\u05ba', PATAH = '\u05b7', DAGESH = '\u05bc';

interface PointedLetter {
    letter: string;
    dagesh: boolean;
    /** The vowel points under or over it, sheva included. */
    vowels: string;
}

function compareHebrew(typed: string[], lemma: string): 'whole' | 'part' | null {
    const words = lemma.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    // The first letter is never optional, which settles nearly every entry without building a pattern
    const same = (word: string, letters: string) => word[0] === letters[0] && spellingsOf(word).test(letters);
    if (typed.length > 1) return words.length === typed.length && words.every((w, i) => same(w, typed[i])) ? 'whole' : null;
    const found = words.filter((w) => same(w, typed[0])).length;
    return found === 0 ? null : found === words.length ? 'whole' : 'part';
}

/**
 * Every way to write a pointed word, as a pattern over its folded letters.
 * A vav that only carries a vowel may be missing, and so may a yod after
 * "i": אֱלוֹהִים is also אלהים, and מוֹשֶׁה is משה. The points tell such a
 * letter from a consonant, so יוֹם (day) is also ים but never ום. A yod
 * after "e" (הֵיכָל) counts as written: the Bible hardly ever drops it.
 */
function spellingsOf(word: string): RegExp {
    const letters: PointedLetter[] = [...word.normalize('NFD').matchAll(/([א-ת])(\p{M}*)/gu)].map(([, letter, points]) => ({
        letter: FINAL_FORMS[letter] ?? letter,
        dagesh: points.includes(DAGESH),
        vowels: points.replace(/[^\u05b0-\u05bb\u05c7]/g, ''),
    }));
    // The lexicon writes the furtive patah of a closing ח, ע or ה on the vowel letter before it: רוַּח, נוַֹח
    const last = letters.at(-1), bearer = letters.at(-2);
    if (bearer && 'חעה'.includes(last!.letter) && 'וי'.includes(bearer.letter)) bearer.vowels = bearer.vowels.replace(PATAH, '');

    let pattern = '';
    letters.forEach((l, i) => {
        const optional = carriesVowel(letters, i)
            // A doubled tav is stored as two: עַתּתָּה for עתה
            || (l.letter === 'ת' && l.vowels === '' && letters[i + 1]?.letter === 'ת');
        pattern += optional ? `${l.letter}?` : l.letter;
    });
    return new RegExp(`^${pattern}$`);
}

/** Whether a vav or yod stands for the vowel of the letter before it and nothing else. */
function carriesVowel(letters: PointedLetter[], i: number): boolean {
    const { letter, vowels, dagesh } = letters[i];
    const before = letters[i - 1], next = letters[i + 1];
    // The Bible rarely leaves a closing one out
    if (!before || !next) return false;
    if (letter === 'ו') return (vowels === HOLAM || vowels === HOLAM_HASER || (vowels === '' && dagesh)) && before.vowels === '' && !carriesVowel(letters, i - 1);
    // After "i", and not in צִיוֹן, where the vav is the yod's own vowel
    return letter === 'י' && vowels === '' && !dagesh && before.vowels === HIRIQ
        && !(next.letter === 'ו' && (next.dagesh || next.vowels !== ''));
}

// ─── Latin letters ────────────────────────────────────────

/** The marks scholars use for one Hebrew sound, written out: "ḥeseḏ" is chesed, "šālôm" shalom. */
const SCHOLARS_LETTERS: Record<string, string> = { 'š': 'sh', 'ṣ': 'ts', 'ḥ': 'ch', 'ə': 'e' };

const latinLetters = (s: string) => foldDiacritics(s).replace(/[^a-z]/g, '');
const typedLetters = (s: string) => latinLetters(s.normalize('NFC').toLowerCase().replace(/[šṣḥə]/g, (c) => SCHOLARS_LETTERS[c]));
const single = (s: string) => s.replace(/(.)\1+/g, '$1');

/** Doubled letters written once, and the vowels "ow", "uw", "iy", "ay" as o, u, i, ai. */
function plainVowels(s: string): string {
    return single(single(s).replace(/([ou])w(?![aeiou])/g, '$1').replace(/iy/g, 'i').replace(/(?<=[aou])y(?![aeou])/g, 'i'));
}

/**
 * One character per sound of a Hebrew word as the lexicon transliterates
 * it: S for sh, C for ts, H for ch, T for th. Strong's writes samekh as c
 * and a vowel letter as w or y ("cuwcah", "nabiy'"), and leaves out a sheva
 * ("tsdaqah").
 */
const STORED_SOUNDS: Record<string, string> = { sh: 'S', ts: 'C', ch: 'H', th: 'T', ph: 'p', c: 's', w: '' };

function hebrewSounds(letters: string): string {
    return plainVowels(letters.replace(/[stcp]h|ts|c|(?<=[ou])w/g, (x) => STORED_SOUNDS[x]))
        .replace(/ey(?![aeiou])/g, 'e').replace(/tT/g, 'T');
}

/** What a typed letter or pair is, and then what it can stand for among the sounds above. */
const TYPED_SOUNDS: Record<string, string> = { sh: 'S', ts: 'C', tz: 'C', ch: 'X', kh: 'X', teh: 'D', th: 'T', ph: 'p', f: 'p', c: 's' };
const READINGS: Record<string, string> = {
    X: '[Hk]',             // chesed, melech
    h: '[Hh]',             // hesed
    k: '[kq]',             // kadosh
    v: '[vb]', w: 'v',     // navi; a w is always vav: mitswah
    t: '[tT]', T: '[tT]',  // torah, berit
    D: '(?:T|[tT]e?[Hh])', // tehom, stored as "thowm"
    E: 'e?',               // berit and sheol, stored without the sheva: "briyth", "sh'owl"
    I: 'ei?',              // beit
};

function hebrewSoundPattern(letters: string): RegExp {
    // The lexicon gives the Name the vowels of Adonai or Elohim ("Yhovah", "Yhovih"), so no others typed for it can match
    if (/^y[aeiou]*h[aeiou]*[vw](?:[aeiou]+h?|h)$/.test(letters)) return /^yhov[ai]h$/;
    const typed = plainVowels(letters.replace(/teh(?=[aiou])|[stckp]h|t[sz]|[fc]/g, (x) => TYPED_SOUNDS[x]))
        .replace(/t([TC])/g, '$1').replace(/kX/g, 'X').replace(/sS/g, 'S');
    const pattern = typed
        .replace(/e[iy](?![aeiou])/g, 'I').replace(/(?<=[^aeiou])e(?!$)/g, 'E')
        .replace(/./g, (sound) => READINGS[sound] ?? sound);
    // A closing "h" is often left off: tora, moshe
    return new RegExp(`^${pattern}${/[aeiou]$/.test(typed) ? 'h?' : ''}$`);
}

/**
 * Greek needs no pattern, because the spellings of the academic schemes
 * come down to one: υ is u or y, χ ch or kh, φ ph or f, κ k or c, γγ ng or
 * gg, and a rough breathing may be left out. A word written as modern Greek
 * sounds (irini, ayios) is not covered.
 */
function greekSounds(letters: string): string {
    return letters.replace(/y/g, 'u').replace(/^h|(?<=r)h/g, '').replace(/kh/g, 'ch').replace(/c(?!h)/g, 'k').replace(/f/g, 'ph').replace(/n(?=[gkx]|ch)/g, 'g');
}
