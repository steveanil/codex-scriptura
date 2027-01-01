import type { VerseRecord, Translation, ConcordanceSearchResult, LexiconEntry, AlignedSpan, LemmaGroup, LemmaSearchResult, StrongsTagging } from '@codex-scriptura/core';
import { FUNCTION_WORDS, FUNCTION_WORD_RENDERINGS, WORD_PATTERN, findBook, compareCanonical, countsOccurrences, rendersNumber, strongsIndexDatasetId } from '@codex-scriptura/core';
import { db } from './database.js';
import { getVerse } from './verses.js';

/**
 * Normalize a query that looks like a Strong's number to its canonical ID
 * ("h7225" → "H7225"), or return null when the query isn't one.
 * Leading zeros are stripped: sources write both G0026 and G26.
 */
export function parseStrongsQuery(query: string): string | null {
    const m = query.trim().match(/^([HGhg])0*(\d{1,5})$/);
    if (!m) return null;
    return `${m[1].toUpperCase()}${m[2]}`;
}

/**
 * Strong's-number concordance search - every verse in a translation whose
 * lemma tokens include the given Strong's ID.
 *
 * Answered from the translation's postings dataset (issue #166): one row
 * per Strong's ID listing its verses, built by the pipeline from the same
 * `lemmas` the verses carry. Only the listed verses are read. The postings
 * count only while their receipt stands: a translation replacement removes
 * the receipt with the old verses, and an interrupted install never writes
 * one, so rows without it are not trusted and the search yields nothing
 * until the index is installed. Untagged translations have no postings.
 *
 * `tagging` is how the translation's numbers were assigned (issue #576).
 * Where they cannot count occurrences, a result says which verse carries
 * the number and which words render it, and its hitCount is null.
 */
export async function strongsSearch(
    translationId: string,
    strongsId: string,
    testament: 'all' | 'OT' | 'NT' | 'AP' = 'all',
    tagging?: StrongsTagging
): Promise<ConcordanceSearchResult[]> {
    const id = parseStrongsQuery(strongsId);
    if (!id) return [];

    if (!(await db.datasets.get(strongsIndexDatasetId(translationId)))) return [];
    const posting = await db.strongsPostings.get([translationId, id]);
    if (!posting) return [];

    const osisIds = testament === 'all'
        ? posting.osisIds
        : posting.osisIds.filter(o => findBook(o.slice(0, o.indexOf('.')))?.testament === testament);
    const verses = await db.verses.bulkGet(osisIds.map(o => `${translationId}.${o}`).sort());

    const results: ConcordanceSearchResult[] = [];
    for (const verse of verses) {
        if (!verse?.lemmas) continue;
        let count = 0;
        for (const token of verse.lemmas.split(' ')) {
            if (token === id) count++;
        }
        if (count === 0) continue;

        // With word alignment, report the actual English renderings and the
        // true occurrence count (the verse-level lemma bag is deduplicated,
        // so `count` under-reports repeats within a verse).
        const counted = countsOccurrences(tagging);
        const spans = renderingSpans(verse, tagging).filter(s => s.strongs.includes(id));
        if (spans.length > 0 || !counted) {
            const surfaceMap = new Map<string, number>();
            for (const s of spans) {
                const surface = verse.text.slice(s.start, s.end).toLowerCase();
                surfaceMap.set(surface, (surfaceMap.get(surface) ?? 0) + 1);
            }
            results.push({
                verse,
                matches: Array.from(surfaceMap.entries()).map(([surface, c]) => ({ surface, count: c })),
                hitCount: counted ? spans.length : null,
            });
        } else {
            // No alignment for this verse (untagged rendering such as an
            // unexpressed particle, or alignment dropped by the importer's
            // verification) - the ID itself stands in as the surface.
            results.push({
                verse,
                matches: [{ surface: id, count }],
                hitCount: count,
            });
        }
    }
    return results;
}

// ─── Word-Aligned Lemma Search (issue #27) ─────────────────

/**
 * Function words whose Strong's number rides on a content word's span (the Greek article, the Hebrew object marker).
 * Add an entry only with a measurement of the alignment data behind it.
 * Each maps to the English words that render it, so a query for one of those words inside such a span goes to the rider.
 */
export const RIDER_RENDERINGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ['G3588', new Set(['the'])],
    // The object marker is not translated
    ['H853', new Set<string>()],
]);

/**
 * The IDs one occurrence (matched text starting at `start`) is credited to.
 * Each covering span is judged on the words of the occurrence inside it: a
 * span of riders only keeps them all when one of those words is covered by
 * rider-only spans alone; otherwise a rider counts when one of those words
 * renders it, and the span's other IDs count when one of those
 * words is not a rendering of a rider on the span. Span order is kept.
 */
function creditedIds(text: string, start: number, covering: AlignedSpan[]): string[] {
    const words = Array.from(text.matchAll(WORD_PATTERN), w => ({
        start: start + (w.index ?? 0),
        end: start + (w.index ?? 0) + w[0].length,
        word: w[0].toLowerCase(),
    }));
    const overlaps = (w: { start: number; end: number }, s: AlignedSpan) => w.start < s.end && w.end > s.start;
    const ridersOnly = (s: AlignedSpan) => s.strongs.every(sid => RIDER_RENDERINGS.has(sid));
    const ids = new Set<string>();
    for (const span of covering) {
        if (ridersOnly(span)) {
            // Only for a word nothing else covers: "another’s" split as "another" (G3588) + "s" (G2962) is not the article
            const alone = words.some(w => overlaps(w, span) && covering.every(s => !overlaps(w, s) || ridersOnly(s)));
            if (alone) for (const sid of span.strongs) ids.add(sid);
            continue;
        }
        const inSpan = words.filter(w => overlaps(w, span)).map(w => w.word);
        const renders = (sid: string) => inSpan.some(w => RIDER_RENDERINGS.get(sid)?.has(w));
        const riders = span.strongs.filter(sid => RIDER_RENDERINGS.has(sid));
        const content = inSpan.some(w => !riders.some(sid => RIDER_RENDERINGS.get(sid)?.has(w)));
        for (const sid of span.strongs) {
            if (RIDER_RENDERINGS.has(sid) ? renders(sid) : content) ids.add(sid);
        }
    }
    return [...ids];
}

/**
 * Parse a VerseRecord.align JSON string into typed spans.
 * Returns an empty array for absent or malformed alignment.
 */
export function parseAlignment(align: string | undefined): AlignedSpan[] {
    if (!align) return [];
    try {
        const raw = JSON.parse(align) as [number, number, string][];
        return raw.map(([start, end, strongs]) => ({ start, end, strongs: strongs.split(' ') }));
    } catch {
        return [];
    }
}

/** What an installed index holds for a number: its verses, and the original's where the tagging falls far short of them (issue #599). */
export type StrongsReach = { verses: number; inOriginal?: number };

/** The reach of these numbers in one translation; empty until its index is installed, without the numbers it has no row for. */
export async function strongsReach(translationId: string, strongsIds: string[]): Promise<Map<string, StrongsReach>> {
    if (strongsIds.length === 0 || !(await db.datasets.get(strongsIndexDatasetId(translationId)))) return new Map();
    const rows = await db.strongsPostings.bulkGet(strongsIds.map((id): [string, string] => [translationId, id]));
    return new Map(rows.flatMap((row) => (row ? [[row.strongsId, { verses: row.osisIds.length, inOriginal: row.inOriginal }] as const] : [])));
}

/**
 * The alignment spans that may be shown as renderings of their numbers, each
 * with those numbers only. A tagging per word is returned as the verse has
 * it. A `word-type` tagging (issue #576) puts a neighbour's number on most
 * function words, and the number of a function word on its neighbours; both
 * are left out here, where the number search, Word Study and the comparison
 * all read, so that for such a tagging none shows what another leaves out.
 */
export function renderingSpans(verse: Pick<VerseRecord, 'text' | 'align'>, tagging: StrongsTagging | undefined): AlignedSpan[] {
    const spans = parseAlignment(verse.align);
    if (countsOccurrences(tagging)) return spans;
    return spans.flatMap(s => {
        const strongs = s.strongs.filter(id => rendersNumber(verse.text.slice(s.start, s.end), id));
        return strongs.length > 0 ? [{ ...s, strongs }] : [];
    });
}

/**
 * Words of a KJV phrase that do not show its original, beside FUNCTION_WORDS. The KJV puts one number on a phrase, and
 * English adds to it what Hebrew or Greek has in the form of the word ("had been brought", "caused to hear"), has as
 * another word, or does not have ("the sea side"). Closed, and measured on the KJV alone, on 2027-01-01.
 */
const PHRASE_WORDS: ReadonlySet<string> = new Set([
    'which whom whoso whosoever whatsoever whomsoever what this these same very another one ones every all both any none no nothing',
    'thing things part side sake sakes company person sort manner whole instead stead soever myself',
    'unto upon before after among against between betwixt through under over above beneath beside besides within concerning because without',
    'therein thereof thereto thereunto thereon thereby thereupon wherein whereof whereto whereunto whereon whereby whereupon wherewith hereby herein withal',
    'here hence henceforth hither thence thither where wheresoever whither whithersoever until till ere whilst whiles',
    'if lest though except else otherwise whether either whereas therefore wherefore thus moreover furthermore nevertheless notwithstanding howbeit forasmuch likewise',
    'now again yet even also neither long ought behold lo oh yea nay not never too only how why soon save seeing afterward afterwards peradventure',
    'belong make contained can canst cannot could couldest mightest cause caused causeth causest began become became becometh',
].flatMap((line) => line.split(' ')));

/**
 * The numbers such a word, or one of FUNCTION_WORDS, does render, beside FUNCTION_WORD_RENDERINGS: "brought again", "went
 * out", "every man", the "are" of "are ye", the "save" of "I will save". Closed: numbers with many phrases in which no
 * other word shows them. Each word, or the verb it is a form of, is in Strong's own list for the number or is tagged
 * alone with it in the KJV.
 */
const PHRASE_RENDERINGS: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
    H7725: 'again', H3318: 'out', G1831: 'out', H5674: 'over', H5437: 'about',
    H376: 'every any one whosoever none', G1538: 'every one', H259: 'one another', H310: 'after afterward afterwards', H6440: 'before from',
    G1510: 'am art is are was were be been being', G1096: 'is are was were be been being become became',
    G2192: 'have hath hast had having', H3201: 'can cannot canst could may might', G1410: 'can cannot canst could may might',
    H6213: 'make', H7760: 'make', H5414: 'make', H3772: 'make', G4160: 'make cause caused causeth', H3467: 'save', G4982: 'save',
    H1697: 'thing things', H2506: 'part', H6951: 'company', H4941: 'manner cause', H312: 'another', H8147: 'both', H3254: 'more again yet', H3966: 'very',
}).map(([id, words]) => [id, new Set(words.split(' '))]));

/** The Greek personal, demonstrative and relative pronouns. English says their case with a preposition: "unto them" is one word, and "them" shows it. */
const PRONOUNS: ReadonlySet<string> = new Set(['G846', 'G1473', 'G4771', 'G1565', 'G3739', 'G3778']);
const PREPOSITIONS: ReadonlySet<string> = new Set('unto to of for in into with from by on upon at and but as'.split(' '));

/** Words the KJV has for the Greek article itself: "them that hate", "this way", "his disciples", "ye Gentiles". */
const ARTICLE_WORDS: ReadonlySet<string> = new Set('the that which who whom whose whoso they them those these this such ye his her their thing things'.split(' '));

/** Set phrases that share the number of the words after them: "it came to pass, that Cain" is H7014, Cain. */
const SET_PHRASES = /\b(?:c[ao]me to pass|(?:pray|beseech) (?:thee|you))\b/g;

/**
 * The original the comparison names for a clicked stretch of a verse, or none (issue #630): that of the first phrase
 * it touches of which a main word was clicked. A small word names an original only where it is the article ("the church",
 * "them that hate"), or where the verse has no better word for the number ("upon"; but not the "hath" of "hath not
 * appointed"). Word Study is less strict and credits every word of a phrase (`creditedIds`).
 */
export function originalBehind(verse: Pick<VerseRecord, 'text' | 'align'>, start: number, end: number, tagging: StrongsTagging | undefined): string | undefined {
    const spans = renderingSpans(verse, tagging);
    // A `word-type` tagging numbers single words, and renderingSpans has judged each
    if (!countsOccurrences(tagging)) return spans.find(s => s.start < end && s.end > start)?.strongs[0];
    const text = verse.text.toLowerCase().replace(SET_PHRASES, (m) => ' '.repeat(m.length));
    const words = (from: number, to: number) => text.slice(from, Math.max(from, to)).match(WORD_PATTERN) ?? [];
    const shows = (word: string, id: string) =>
        !(FUNCTION_WORDS.has(word) || PHRASE_WORDS.has(word)) || !!FUNCTION_WORD_RENDERINGS.get(id)?.has(word) || !!PHRASE_RENDERINGS.get(id)?.has(word)
        || (PRONOUNS.has(id) && !PREPOSITIONS.has(word));
    for (const span of spans) {
        if (span.start >= end || span.end <= start) continue;
        const numbers = span.strongs.join();
        const phrase = spans.filter(s => s.strongs.join() === numbers);
        const clicked = phrase.flatMap(s => words(Math.max(start, s.start), Math.min(end, s.end)));
        const own = span.strongs.filter(id => !RIDER_RENDERINGS.has(id));
        const shown = own.find(id => clicked.some(w => shows(w, id)));
        if (shown) return shown;
        if (span.strongs.includes('G3588') && clicked.some(w => ARTICLE_WORDS.has(w))) return 'G3588';
        if (!phrase.some(s => words(s.start, s.end).some(w => span.strongs.some(id => shows(w, id))))) return own[0] ?? span.strongs[0];
    }
    return undefined;
}

/**
 * Lemma-grouped word study search - the Strong's Exhaustive Concordance
 * workflow. Finds every occurrence of an English word (or its inflected
 * variants), then uses word-aligned Strong's spans to attribute each
 * occurrence to its underlying lemma: "love" groups into agapao (G25),
 * phileo (G5368), ahab (H157)…, each carrying its lexicon entry.
 *
 * Occurrences not covered by any span (translator-supplied words, untagged
 * stretches) collect in a trailing group with strongsId null. Otherwise each
 * covering span is judged on the words of the occurrence that fall inside
 * it (see creditedIds), and the occurrence counts for every ID any span
 * credits. For a single word this gives three cases with riders
 * (RIDER_RENDERINGS):
 *   1. Only riders are on the span ("the" under G3588): it counts for them.
 *   2. The word renders a rider on the span ("the" under G3588 G26): it
 *      counts for that rider only.
 *   3. Otherwise ("love" under G3588 G26): it counts for the other IDs only.
 * A phrase is credited the same way word by word, so "the Word" counts for
 * the article and the noun whether the translation aligns them as one span
 * or as two. Any other English word of a mixed span (a preposition, say)
 * goes to the content word, because a span does not say which English word
 * answers to which ID.
 *
 * An occurrence still covered by several IDs (a real compound such as
 * "twelve", H8147 H6240) is attributed to each of them. totalHits counts
 * it once; sharedHits counts the occurrences attributed to more than one
 * group.
 *
 * Like wordSearch this reads only the candidate verses the caller found.
 * Their order decides ties between equally large groups, so pass them
 * sorted. Untagged translations yield only the null group. With a
 * `word-type` tagging, occurrences on function words join it too.
 */
export async function lemmaGroupSearch(
    verseIds: string[],
    pattern: RegExp,
    tagging?: StrongsTagging
): Promise<LemmaSearchResult> {

    const candidates = await db.verses.bulkGet(verseIds);

    type Acc = {
        hitCount: number;
        surfaces: Map<string, number>;
        verses: Map<string, { verse: VerseRecord; surfaces: Map<string, number> }>;
    };
    const groups = new Map<string | null, Acc>();
    const bump = (key: string | null, verse: VerseRecord, surface: string) => {
        let acc = groups.get(key);
        if (!acc) {
            acc = { hitCount: 0, surfaces: new Map(), verses: new Map() };
            groups.set(key, acc);
        }
        acc.hitCount++;
        acc.surfaces.set(surface, (acc.surfaces.get(surface) ?? 0) + 1);
        let entry = acc.verses.get(verse.id);
        if (!entry) {
            entry = { verse, surfaces: new Map() };
            acc.verses.set(verse.id, entry);
        }
        entry.surfaces.set(surface, (entry.surfaces.get(surface) ?? 0) + 1);
    };

    let totalHits = 0;
    let totalVerses = 0;
    let sharedHits = 0;

    for (const verse of candidates) {
        if (!verse) continue;
        const re = new RegExp(pattern.source, pattern.flags);
        let spans: AlignedSpan[] | null = null;
        let verseHit = false;
        for (const m of verse.text.matchAll(re)) {
            const start = m.index ?? 0;
            const end = start + m[0].length;
            const surface = m[0].toLowerCase();
            totalHits++;
            verseHit = true;
            if (spans === null) spans = renderingSpans(verse, tagging);
            const covering = spans.filter(s => s.start < end && s.end > start);
            if (covering.length === 0) {
                bump(null, verse, surface);
            } else {
                const credited = creditedIds(m[0], start, covering);
                if (credited.length === 0) bump(null, verse, surface);
                if (credited.length > 1) sharedHits++;
                for (const sid of credited) bump(sid, verse, surface);
            }
        }
        if (verseHit) totalVerses++;
    }

    const ids = Array.from(groups.keys()).filter((k): k is string => k !== null);
    const entries = await db.lexicon.bulkGet(ids);
    const entryMap = new Map(ids.map((sid, i) => [sid, entries[i] ?? null]));

    const result: LemmaGroup[] = Array.from(groups.entries()).map(([key, acc]) => ({
        strongsId: key,
        entry: key ? entryMap.get(key) ?? null : null,
        hitCount: acc.hitCount,
        surfaces: Array.from(acc.surfaces.entries())
            .map(([surface, count]) => ({ surface, count }))
            .sort((a, b) => b.count - a.count),
        results: Array.from(acc.verses.values())
            .map(({ verse, surfaces }) => ({
                verse,
                matches: Array.from(surfaces.entries()).map(([surface, count]) => ({ surface, count })),
                hitCount: Array.from(surfaces.values()).reduce((s, c) => s + c, 0),
            }))
            .sort((a, b) => compareCanonical(a.verse, b.verse)),
    }));

    // Largest groups first; the untagged bucket always sinks to the end.
    result.sort((a, b) =>
        (a.strongsId === null ? 1 : 0) - (b.strongsId === null ? 1 : 0) ||
        b.hitCount - a.hitCount
    );

    return { groups: result, totalHits, totalVerses, sharedHits };
}

/**
 * Get all lexicon entries whose Strong's numbers appear in a given verse.
 * Returns an empty array for verses of untagged translations.
 */
export async function getStrongsForVerse(
    translationId: string,
    osisId: string
): Promise<LexiconEntry[]> {
    const verse = await getVerse(translationId, osisId);
    if (!verse?.lemmas) return [];
    const ids = [...new Set(verse.lemmas.split(' ').filter(Boolean))];
    const entries = await db.lexicon.bulkGet(ids);
    return entries.filter((e): e is LexiconEntry => Boolean(e));
}
