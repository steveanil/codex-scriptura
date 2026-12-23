/**
 * What a translation's Strong's numbers can answer, by how they were
 * assigned (issue #576). The dataset registry declares it per translation.
 */

/**
 * - `word`: each tagged stretch of English carries the numbers of the original it renders, so occurrences can be counted.
 * - `word-type`: each English word got one number per verse, shared by every occurrence of that word. The verse has the
 *   right numbers and its main words sit on their own, but function words carry a neighbour's and nothing can be counted.
 * - `verse`: the numbers belong to the whole verse and to none of its words.
 */
export type StrongsTagging = 'word' | 'word-type' | 'verse';

/** A translation that declares nothing is taken as tagged per word; the registry has to declare every tagged one. */
export function countsOccurrences(tagging: StrongsTagging | undefined): boolean {
    return tagging === undefined || tagging === 'word';
}

/**
 * English words whose number says nothing about them in a `word-type` tagging. Hebrew and Greek mostly express them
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

const WORD = /[\p{L}\p{N}]+(?:['’ʼ][\p{L}\p{N}]+)*/gu;

/** True for text made of function words alone: "the", "of the"; false for "the earth" and for text without a word. */
export function onlyFunctionWords(text: string): boolean {
    const words = text.toLowerCase().match(WORD);
    return words !== null && words.every((w) => FUNCTION_WORDS.has(w));
}
