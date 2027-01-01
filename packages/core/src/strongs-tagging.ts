/**
 * What a translation's Strong's numbers can answer, by how they were
 * assigned (issue #576). The dataset registry declares it per translation.
 */

/**
 * - `word`: each tagged stretch of English carries the numbers of the original it renders, so occurrences can be counted.
 *   A tagging can still leave a word out: the KJV has most particles and pronouns in few of their verses, and the
 *   posting of such a number says so (`inOriginal`, issue #599).
 * - `word-type`: each English word got one number per verse, shared by every occurrence of that word. The numbers a verse
 *   has are nearly all right (but about 1,800 Old Testament verses of the DBY carry another verse's, issue #601), many are
 *   missing, function words mostly carry a neighbour's, and nothing can be counted.
 * - `verse`: the numbers belong to the whole verse and to none of its words.
 * - `unknown`: never declared. What the app says of a tagged translation that neither it nor the record describes;
 *   nothing is counted, and marks are as careful as for `word-type`.
 */
export type StrongsTagging = 'word' | 'word-type' | 'verse' | 'unknown';

/** A translation that declares nothing is taken as tagged per word; the registry has to declare every tagged one. */
export function countsOccurrences(tagging: StrongsTagging | undefined): boolean {
    return tagging === undefined || tagging === 'word';
}

/**
 * English words whose number mostly says nothing about them in a `word-type` tagging. Hebrew and Greek mostly express them
 * inside another word (a prefix, a suffix, a verb form), so the tagger had no number of their own to give and used
 * whichever the verse offered.
 *
 * The list is closed: grammatical words only, each measured on the DBY on 2026-12-22. A word is on it when under 75% of
 * its numbers could be confirmed (the lexicon's renderings, the KJV's tag on the same word, or how the two occur
 * together), or when about 8% or more exceed the number's occurrences in the verse's original; the rest of its paradigm
 * comes with it. Left out on purpose: small words that passed ("not", "all", "this", "which", "upon", "because"), and a
 * few the references do not know but whose numbers read right ("what", "nothing", "against", "behold"). Over the words
 * listed 48% of the numbers could be confirmed, over all others 95%.
 * Display only: the data keeps every number.
 */
export const FUNCTION_WORDS: ReadonlySet<string> = new Set([
    'the a an',
    'and but or nor so then than as when while since although that',
    'of to in into with from by on at for about like along around toward during throughout according out',
    'i me my mine we us our ours ourselves you your yours yourself yourselves thou thee thy thine ye thyself',
    'he him his himself she her hers herself it its itself they them their theirs themselves',
    'who whose those such own',
    'am is are was were be been being art wast wert',
    'have has had having hast hath hadst do does did dost doth didst',
    'shall should shalt shouldest will would wilt wouldest may might mayest must let',
    'there more indeed o',
].flatMap((line) => line.split(' ')));

/**
 * The numbers a function word does render, so that the word stays marked for them: "will" in "thy will be done"
 * (G2307), "own" (G2398), "must" (G1163). Closed and measured on the DBY on 2026-12-23, the last condition again on
 * 2026-12-31. A number is here when it is no function word itself, the KJV puts it on this word alone in at least two
 * thirds of the same verses, and over its words here at most a tenth of the marks exceed its occurrences in the same
 * verse of the original (G5225 has the most, 1 of 15; verses that carry another verse's numbers, issue #601, left out).
 * Of the words with 8 or more marks for a number, all others failed one of these: G2192 "have" has 152 of 780 marks too
 * many (19.5%). Two are let in by judgement: G5108 "such" as an adjective, and G4160, which is over the limit with 37 of
 * 296 (12.5%, as in "ye do not believe").
 */
export const FUNCTION_WORD_RENDERINGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ['H14', ['would']],
    ['H1369', ['might']],
    ['H1819', ['like']],
    ['H6213', ['do', 'does', 'did']],
    ['G1163', ['must']],
    ['G2307', ['will']],
    ['G2309', ['will', 'would']],
    ['G2398', ['own']],
    ['G3664', ['like']],
    ['G4160', ['do', 'does', 'did']],
    ['G4238', ['do']],
    ['G5108', ['such']],
    ['G5225', ['being']],
].map(([id, words]) => [id as string, new Set(words)]));

/**
 * Numbers that are function words themselves ("there" H8033, "to be" G1510, "to have" G2192, the article G3588), for
 * which a `word-type` tagging marks and credits nothing, in any view. Their own English is on the list above, and of
 * what else carries them (words of a neighbour) under two thirds is right: 14 of 43 for G2192, and for G1519 "into" 94
 * of 197 are the "up" of "deliver up to". Closed, measured on the DBY on 2026-12-23 and 2026-12-31 over every such
 * number in 20 or more verses; the ones left out keep sound marks ("also" G2532, "because" G3754, "came to pass" H1961).
 */
export const UNMARKED_NUMBERS: ReadonlySet<string> = new Set([
    'H116', 'H853', 'H859', 'H4480', 'H8033',
    'G235', 'G302', 'G575', 'G846', 'G1473', 'G1510', 'G1519', 'G2192', 'G2531', 'G3588', 'G3752', 'G5620',
]);

/** A word as Word Study counts them: letters and digits, with an apostrophe inside. */
export const WORD_PATTERN = /[\p{L}\p{N}]+(?:['’ʼ][\p{L}\p{N}]+)*/gu;

/** True for text made of function words alone: "the", "of the"; false for "the earth" and for text without a word. */
export function onlyFunctionWords(text: string): boolean {
    const words = text.toLowerCase().match(WORD_PATTERN);
    return words !== null && words.every((w) => FUNCTION_WORDS.has(w));
}

/** Whether a word can be shown as the rendering of this number, which a `word-type` tagging put on it, alone or beside others. */
export function rendersNumber(surface: string, id: string): boolean {
    if (UNMARKED_NUMBERS.has(id)) return false;
    return !onlyFunctionWords(surface) || !!FUNCTION_WORD_RENDERINGS.get(id)?.has(surface.toLowerCase());
}
