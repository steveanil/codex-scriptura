/**
 * Error-detection oracle for the Catena Aurea import (issue #85).
 *
 * Compares the entries produced from the 1841 scans with the Dominican
 * House of Studies transcription (data/texts/catena/oracle/CA<Gospel>.htm,
 * never redistributed and never copied from): the same lemma blocks should
 * exist with the same excerpts in the same order, and each excerpt's text
 * should match closely. Every disagreement is a candidate OCR error to be
 * resolved against the page image and entered as a correction. The report
 * names the scanned page for each one.
 *
 *   pnpm run verify:catena -- data/processed/_samples/commentary-catena-aurea.sample.json
 */

import fs from 'node:fs';
import path from 'node:path';
import type { RawCommentaryEntry } from '@codex-scriptura/core';
import { sourceLocatorUrl } from '@codex-scriptura/core';
import { dataDir } from './core/paths.js';
import { sha256String } from './core/checksums.js';
import { verseRef } from './core/verse-ref.js';
import { WORD_VARIANTS } from './verify-catena-variants.js';
import { resolveAuthor, type Gospel } from './importers/catena-aurea.js';
import { verseCountsFor } from './import-catena-aurea.js';

type OracleExcerpt = { author: string; text: string; citation?: string };
/** `divided` is set on blocks of one range merged for comparison: how many excerpts each of them has. */
type OracleBlock = { chapter: number; verseStart: number; verseEnd: number; excerpts: OracleExcerpt[]; divided?: number[] };

const GOSPEL_FILE: Record<string, string> = { Matt: 'CAMatthew.htm', Mark: 'CAMark.htm', Luke: 'CALuke.htm', John: 'CAJohn.htm' };

function decodeHtml(s: string): string {
    return s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#\d+;/g, '').replace(/\uFFFD/g, "'").replace(/\s+/g, ' ').trim();
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 };
const fromRoman = (r: string) => [...r].reduce((t, c, i, a) => t + ((ROMAN[a[i + 1]] ?? 0) > ROMAN[c] ? -ROMAN[c] : ROMAN[c]), 0);

/**
 * The transcription's blocks for one chapter. The files come in two
 * layouts: Matthew's marks chapters "Gospel of Matthew, Chapter N", lemma
 * verses in red spans and authors in blue spans followed by a colon;
 * John's marks chapters with an anchor and "CHAPTER I", lemma verses in
 * #ff0000 spans ("1a. In the beginning") and authors in bold ("<b>CHRYS</b>.").
 */
export function oracleBlocks(html: string, chapter: number): OracleBlock[] {
    // Matthew/Mark: "Gospel of Mark, Chapter 4</span>" (Mark's chapter 4 has broken markup and no closing span);
    // John: a bold "CHAPTER I"
    const heads = [...html.matchAll(/(?:Chapter (\d+)\s*<\/span>|Gospel of \w+, Chapter (\d+)(?!\d)(?!\s*<\/span>)|<span style="font-weight: bold">CHAPTER ([IVXL]+)<\/span>)/g)]
        .map((m) => ({ chapter: m[1] ? Number(m[1]) : m[2] ? Number(m[2]) : fromRoman(m[3]), index: m.index! }));
    const at = heads.findIndex((h) => h.chapter === chapter);
    if (at < 0) return [];
    const section = html.slice(heads[at].index, heads[at + 1]?.index ?? html.length);
    const paras = [...section.matchAll(/<p[^>]*>([\s\S]*?)(?=<p|<hr|$)/g)].map((m) => m[1]);
    const blocks: OracleBlock[] = [];
    let current: OracleBlock | null = null;
    let inLemma = false;
    // The transcription carries the 1841 editor's footnotes inline as "[ed. note: ...]", sometimes over several
    // paragraphs; they are not part of the chain
    let inNote = false;
    for (const p of paras) {
        let text = decodeHtml(p);
        if (inNote) { if (text.includes(']')) inNote = false; continue; }
        if (text.startsWith('[ed. note')) { if (!text.includes(']')) inNote = true; continue; }
        text = text.replace(/\[ed\. note[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
        if (!text || text.startsWith('[p.') || /^CHAPTER [IVXL]+$/.test(text) || p.includes('color:green')) continue;
        // Mark's layout has no colours: a lemma is a paragraph opening "Ver. 1:" or "3-6.", an author a leading
        // Arial span followed by ":" or ", citation:"
        const plainLemma = !p.includes('color') && /^<span[^>]*>\s*(?:Ver\.\s*)?\d+(?:-\d+)?[a-z]?\s*[.:]/.test(p.trim());
        // A lemma paragraph is red from its start; a scripture quotation set red inside an excerpt is not a lemma
        const redAt = p.search(/<span[^>]*color:\s*(?:red|#ff0000)[^>]*>/);
        const redLemma = redAt >= 0 && p.slice(0, redAt).replace(/<[^>]*>/g, '').trim() === '';
        if (redLemma || plainLemma) {
            // "Ver. 1.", "Ver. 1:", "3-6.", "1a.", or an unnumbered continuation of the previous verse
            // The dash between two verse numbers may reach us as any glyph the transcription's encoding made of it
            const n = /^(?:Ver\.\s*)?(\d+)(?:[^\d\s.:]{1,4}(\d+))?[a-z]?\s*[.:]/.exec(text);
            const from = n ? Number(n[1]) : NaN;
            const to = n ? Number(n[2] ?? n[1]) : NaN;
            if (!inLemma) {
                // An unnumbered opening lemma continues the previous block's verse, or is verse 1 at the chapter's start
                const prev = blocks[blocks.length - 1];
                const start = Number.isNaN(from) ? (prev?.verseEnd ?? 1) : from;
                current = { chapter, verseStart: start, verseEnd: Number.isNaN(to) ? start : to, excerpts: [] };
                blocks.push(current); inLemma = true;
            } else if (current && !Number.isNaN(to)) current.verseEnd = Math.max(current.verseEnd, to);
            continue;
        }
        inLemma = false;
        if (!current) continue;
        // "Chrys</span>.:", "Chrys</span>., Hom. in Matt., 44:", "Bede</span>:" all open an excerpt
        const plainAuthor = !p.includes('color') && /^<span[^>]*>\s*[A-Z][A-Za-z.\- ]{1,40}<\/span>\s*\.?\s*[,:]/.test(p.trim());
        // The transcription leaves some attributions unmarked ("Cassian, Collat. ix, 35: Also we should"): a paragraph
        // opening with a name the edition uses, then a colon, is an excerpt all the same
        const unmarkedName = /^([A-Z][A-Za-z.\- ]{1,30}?)(?:,[^:]{0,80})?:\s/.exec(text)?.[1];
        // "The Council of Ephesus: Herein we must beware": the article is the edition's, the name is the token's
        const unmarkedAuthor = !!unmarkedName && !!resolveAuthor(unmarkedName.trim().replace(/\.$/, '').replace(/^The /, '').toUpperCase());
        if (p.includes('color:blue') || plainAuthor || unmarkedAuthor) {
            // "Aug., de Cons. Evan., ii, 6: Luke describes..." - the reference after the name is kept as a verification signal
            const m = /^([^:]{1,60}?)(?:,\s*([^:]*))?:\s*(.*)$/.exec(text);
            // A blue paragraph with no label before its first colon ("I suppose that in using such language...",
            // "To which Augustine replies 8] But...") is an excerpt whose attribution the transcription dropped:
            // the page decides its author, so it is compared on its text alone (see sameAuthor)
            const label = m?.[1].trim() ?? '';
            const isLabel = !!m && label.split(/\s+/).length <= 4 && !/[[\]\d]/.test(label) && !/\b(?:is|says|replies|adds|answers|which|that|whence|the)\b/i.test(label);
            if (isLabel) current.excerpts.push({ author: label, text: m![3], ...(m![2]?.trim() ? { citation: m![2].trim() } : {}) });
            else current.excerpts.push({ author: '?', text });
        } else if (/<b>[A-Z][A-Za-z.\- ]{2,}<\/b>/.test(p)) {
            // John's layout runs several Fathers inline in one paragraph, each opened by a bold token
            const parts = p.split(/<b>([A-Z][A-Za-z.\- ]{2,})<\/b>[.;:]?/);
            if (parts[0].trim() && current.excerpts.length) current.excerpts[current.excerpts.length - 1].text += ' ' + decodeHtml(parts[0]);
            for (let k = 1; k < parts.length; k += 2) current.excerpts.push({ author: parts[k].trim(), text: decodeHtml(parts[k + 1] ?? '') });
        } else if (current.excerpts.length) {
            current.excerpts[current.excerpts.length - 1].text += ' ' + text;
        }
    }
    // The transcription sometimes runs a Father on inside the paragraph before, with only his label in capitals to show
    // it ("... nine months. GREEK EX. But since ..."): that is an excerpt of its own, and ID. is the last author's
    for (const b of blocks) b.excerpts = b.excerpts.flatMap((x, i, all) => splitInlineLabels(x, all[i - 1]?.author));
    return blocks;
}

// In capitals with a period ("GREEK EX. But since"), or in the Mark layout's own form, a name and a colon inside the
// paragraph ("Chrys ostom: For Christ offered"); the transcription's closing quote reaches us as a mojibake ending in ½
const INLINE_LABEL = /(?<=[.;:?!,)\]"'\u201d\u00bd]\s)(?:((?:PSEUDO-)?[A-Z]{2,}(?:\.? [A-Z]{2,5})?)\.\s(?=[A-Z"'\u201c(\[])|((?:Pseudo-)?[A-Z][a-z]+(?: [a-z]{2,6})?):\s(?=[A-Z"'\u201c(\[]))/g;

/** An oracle excerpt split at every author label the transcription left inline in capitals. */
export function splitInlineLabels(x: OracleExcerpt, previousAuthor?: string): OracleExcerpt[] {
    const out: OracleExcerpt[] = [];
    let from = 0, author = x.author, last = previousAuthor;
    for (const m of x.text.matchAll(INLINE_LABEL)) {
        const label = (m[1] ?? m[2]).toUpperCase();
        // "CHRYS OSTOM": the transcription's own break inside a name
        const named = label === 'ID' ? (author === '?' ? last : author) : (resolveAuthor(label) ?? resolveAuthor(label.replace(/ /g, '')))?.name;
        if (!named) continue;
        out.push({ ...x, author, text: x.text.slice(from, m.index).trim() });
        last = author; author = named; from = m.index! + m[0].length;
    }
    out.push(from ? { author, text: x.text.slice(from).trim() } : x);
    return out.filter((e) => e.text);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/** Word-level similarity in [0, 1]: length of the longest common subsequence over the longer text. */
export function similarity(a: string, b: string): number {
    return similarityOfWords(norm(a), norm(b));
}

export function similarityOfWords(x: string[], y: string[]): number {
    if (x.length === 0 && y.length === 0) return 1;
    const dp = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) {
        dp[i][j] = x[i - 1] === y[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
    return dp[x.length][y.length] / Math.max(x.length, y.length);
}

/** Words of `ours` that the oracle lacks and vice versa, for a quick look at what the OCR got wrong. */
function wordDiff(a: string[], b: string[]): { extra: string[]; missing: string[] } {
    const bc = new Map<string, number>(); for (const w of b) bc.set(w, (bc.get(w) ?? 0) + 1);
    const ac = new Map<string, number>(); for (const w of a) ac.set(w, (ac.get(w) ?? 0) + 1);
    const extra = a.filter((w) => { const n = bc.get(w) ?? 0; if (n > 0) { bc.set(w, n - 1); return false; } return true; });
    const missing = b.filter((w) => { const n = ac.get(w) ?? 0; if (n > 0) { ac.set(w, n - 1); return false; } return true; });
    return { extra, missing };
}

export type TextReview = 'exact' | 'benign-ocr' | 'lexical';

export type Finding = {
    id: string;
    page: string;
    kind: string;
    detail: string;
    /** Scan item and leaf the finding sits on, for page-by-page review. */
    item?: string;
    leaf?: number;
    /** For text findings: whether the difference is mechanically benign or a real difference in words. */
    review?: TextReview;
    /** Everything the finding compared, in full, where `detail` shows only a shortened view of it. */
    compared?: string;
    /** For lexical findings: how many of its differences have each shape. */
    shapes?: Partial<Record<DifferenceShape, number>>;
    /** For lexical findings: each run of words the comparison has inside the excerpt and ours does not, which may be a printed line the OCR lost. */
    omissions?: string[];
};

/**
 * What a reviewed discrepancy binds itself to: the kind, the id, the page
 * it sits on and the disagreement itself in full, so that a later change
 * producing a different disagreement under the same id fails the gate
 * again instead of hiding behind an old review. `detail` is shortened for
 * display, so a change past its cut would not show in it; `compared` is not.
 */
export function findingFingerprint(f: { kind: string; id: string; detail: string; compared?: string; item?: string; leaf?: number }): string {
    return sha256String(`${f.kind}\n${f.id}\n${f.item ?? ''}#${f.leaf ?? ''}\n${(f.compared ?? f.detail).replace(/\s+/g, ' ').trim()}`).slice(0, 16);
}

/** Where each excerpt of an entry was read, as the importer writes it beside the corpus. */
export type ReviewIndex = Record<string, { item: string; excerptLeaves: number[] }>;

// The transcription modernises Newman's English (ye -> you, hath -> has, shew -> show); both sides are reduced to the
// modern form so that only a change of word counts as a lexical difference. Only archaic forms no modern word shares
// are reduced here: "saith", "art" and "bare" are also, or close to, modern words and hold only as pairs (WORD_VARIANTS)
const MODERN: Record<string, string> = {
    ye: 'you', thou: 'you', thee: 'you', thy: 'your', thyself: 'yourself', hath: 'has', hast: 'have', doth: 'does', doest: 'do', dost: 'do',
    wast: 'were', wert: 'were', wilt: 'will', shalt: 'shall', canst: 'can', mayest: 'may', wouldest: 'would', shouldest: 'should',
    couldest: 'could', sayest: 'say', spake: 'spoke', shew: 'show', shews: 'shows', shewed: 'showed',
    shewing: 'showing', shewn: 'shown', unto: 'to', whither: 'where', wherefore: 'why', yea: 'yes', nay: 'no', hither: 'here',
    fulness: 'fullness', connexion: 'connection', strowed: 'strewed', strown: 'strewn', whence: 'where', thence: 'there',
};
// Where the transcription's own reading or modernising slipped, reliably: "tile" for "the", "strewn" for "shewn", "cost" for "dost"
const ORACLE_ERRATA: Record<string, string> = { tile: 'the', strewn: 'shown', strewing: 'showing', strews: 'shows', strew: 'show', cost: 'do' };
// The edition sets these as two words or hyphenated; the transcription as one
const COMPOUNDS = ['only begotten', 'co eternal', 'co equal', 'cock crow', 'seventy two', 'anti christ', 'before hand', 'a loud', 'a new', 'a right', 'be set', 'can not', 'some time', 'some where', 'mean time', 'a while', 'to day', 'to morrow', 'to night', 'for ever', 'any thing', 'every thing', 'some thing', 'no thing', 'every one', 'any one', 'some one', 'every where', 'any where', 'mean while', 'in most', 'forth with', 'may be', 'a fire', 'with out', 'him self', 'her self', 'them selves', 'it self', 'your selves', 'our selves', 'my self', 'thy self', 'to gether', 'al ready', 'al though', 'al ways', 'in deed', 'in stead', 'where fore', 'there fore', 'not withstanding', 'never theless', 'like wise', 'other wise', 'good will', 'sun rise', 'sun set', 'birth day', 'house hold', 'straight way', 'else where', 'mid night', 'noon day', 'life time', 'day time', 'life giving', 'every body', 'any body', 'no body', 'some body', 'where by', 'where in', 'where of', 'there in', 'there of', 'there by', 'here in', 'here by', 'here after', 'there after', 'after wards', 'to wards', 'up on', 'un to', 'in to', 'with in', 'through out', 'where as', 'here upon', 'there upon', 'where upon', 'over throw', 'over come', 'under stand', 'with draw', 'fore tell', 'fore told', 'fore know', 'ful fil', 'sun day', 'fire brand', 'first born', 'high priest', 'hus band', 'hus bandman'];
/**
 * Reduce a text to the words a reader would take from it, undoing only what
 * OCR and typesetting do without changing a word: case, punctuation and
 * quotes, ligatures and the long s, a word broken over a line, spacing,
 * and, on the oracle side, its page markers and bracketed editorial notes;
 * then the transcription's modernisation, on both sides.
 */
export function canonicalWords(text: string, side: 'ours' | 'oracle'): string[] {
    let t = text;
    if (side === 'oracle') {
        t = t.replace(/\[p\.\s*\d+\]/g, ' ').replace(/\[ed\. note[^\]]*\]/gi, ' ').replace(/\[[^\]]{0,80}\]/g, ' ');
        // A chapter head the transcription's layout let into an excerpt, and its footnote letters set as words
        t = t.replace(/Gospel of \w+,(?: Chapter \d+)?/g, ' ').replace(/(^|\s)[b-hj-np-z](?=\s|$)/g, '$1');
        // The transcription's markup breaks "daughter", "Cleophas" and "congregation" around an author's abbreviation
        t = t.replace(/(?<=[a-z]) ?aug ?(?=[a-z]{2,})/gi, 'aug').replace(/\bze bede e\b/gi, 'zebedee')
            .replace(/\b(?!(?:the|and|for|but|not|his|her|him|you|all|one|who|has|had|may|can|our|two|now|see|let|yet|nor|own|way|day|man|men|god|son|are|was|its|did|out|how|any|say|thy|thou|to|of|in|is|it|as|at|by|so|no|on|or|if|be|he|we|us|an|my|me|do|up)\b)([a-z]{1,3}) (leo|greg|bede|orig|chrys|hil|remig|raban|cyril|basil|athan|euseb|ambrose) ([a-z]{1,6})\b/gi, '$1$2$3');
    }
    t = t.replace(/\uFB01/g, 'fi').replace(/\uFB02/g, 'fl').replace(/\u00E6/g, 'ae').replace(/\u0153/g, 'oe').replace(/\u017F/g, 's');
    t = t.replace(/(\w)- (\w)/g, '$1$2');
    // The transcription's encoding turned curly apostrophes into three-byte sequences; a possessive is one word either way
    t = t.replace(/(\w)[^\w\s]{1,3}s\b/g, '$1s');
    t = t.replace(/\bi\.\s?e\./gi, 'ie').replace(/\b(believ\w*) on\b/gi, '$1 in');
    t = t.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    // Modernised first, so that "canst not" meets "cannot" as the compound it is
    t = t.trim().split(' ').filter(Boolean).map((w) => MODERN[w] ?? w).join(' ');
    for (const c of COMPOUNDS) t = t.replace(new RegExp(`\\b${c}\\b`, 'g'), c.replace(' ', ''));
    const words = t.split(' ').filter(Boolean);
    return side === 'oracle' ? words.map((w) => ORACLE_ERRATA[w] ?? w) : words;
}

/**
 * Whether two canonical words are the same word in different dress: the
 * same letters, or a pair the comparison has checked (WORD_VARIANTS). Any
 * other difference ("thing" and "things", "of" and "off", "four" and
 * "for") is a different word, which only the page can decide.
 */
export function sameWord(a: string, b: string): boolean {
    return a === b || WORD_VARIANTS.has(`${a} ${b}`);
}

/** Classify a text disagreement: the same words after canonicalisation, word for word, is benign; any other difference is lexical and stays open. */
export function classifyText(ours: string, oracle: string): TextReview {
    if (ours === oracle) return 'exact';
    const a = canonicalWords(ours, 'ours');
    const b = canonicalWords(oracle, 'oracle');
    return a.length === b.length && a.every((w, i) => sameWord(w, b[i])) ? 'benign-ocr' : 'lexical';
}

/** One place where the two texts part: the words each side has there, and where in each side's canonical words it starts. */
export type TextDifference = { at: number; bt: number; ours: string[]; oracle: string[] };

/** Every place two canonical word lists differ, from their longest common alignment. */
export function textDifferences(a: string[], b: string[]): TextDifference[] {
    const n = a.length, m = b.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = sameWord(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out: TextDifference[] = [];
    let i = 0, j = 0, cur: TextDifference | null = null;
    while (i < n || j < m) {
        if (i < n && j < m && sameWord(a[i], b[j])) { cur = null; i++; j++; continue; }
        if (!cur) { cur = { at: i, bt: j, ours: [], oracle: [] }; out.push(cur); }
        if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) cur.oracle.push(b[j++]); else cur.ours.push(a[i++]);
    }
    return out;
}

/** A run this long is a line or more of print, not a slip of a word. */
export const RUN_WORDS = 4;

export type DifferenceShape = 'suspected-omission' | 'boundary' | 'run-only-in-ours' | 'reworded-run' | 'spacing' | 'reference' | 'words-only-in-comparison' | 'words-only-in-ours' | 'word';

/**
 * What kind of difference this is, from its shape alone. Only one shape
 * says text may be missing from ours: a run of words the comparison has
 * and ours does not, inside the excerpt. The same run at the excerpt's
 * edge is the two dividing excerpts differently, which the structural
 * tier settles.
 */
export function differenceShape(d: TextDifference, n: number, m: number): DifferenceShape {
    if (d.ours.join('') === d.oracle.join('')) return 'spacing';
    if (d.ours.length + d.oracle.length <= 6 && [...d.ours, ...d.oracle].some((w) => /\d/.test(w))) return 'reference';
    if (Math.max(d.ours.length, d.oracle.length) >= RUN_WORDS) {
        const edge = (d.at === 0 && d.bt === 0) || (d.at + d.ours.length >= n && d.bt + d.oracle.length >= m);
        if (edge) return 'boundary';
        if (!d.ours.length) return 'suspected-omission';
        return d.oracle.length ? 'reworded-run' : 'run-only-in-ours';
    }
    if (!d.ours.length) return 'words-only-in-comparison';
    if (!d.oracle.length) return 'words-only-in-ours';
    return 'word';
}

export const STRUCTURAL_KINDS = ['block-boundaries', 'no-oracle-block', 'missing-excerpt', 'extra-excerpt'];
export const IDENTITY_KINDS = ['author', 'citation'];

export type PageGroup = { item: string; leaf: number; url: string; structural: Finding[]; author: Finding[]; citation: Finding[]; text: Finding[]; minSimilarity: number | null };

/**
 * Findings grouped by scan leaf and ordered for review: pages with
 * structural findings first, then by the lowest text similarity on the
 * page, then pages with attribution findings, then citations, then the
 * rest. One page open resolves everything on it.
 */
export function reviewQueue(findings: Finding[]): PageGroup[] {
    const groups = new Map<string, PageGroup>();
    for (const f of findings) {
        if (!f.item || f.leaf === undefined || f.leaf < 0) continue;
        const key = `${f.item}#${f.leaf}`;
        let g = groups.get(key);
        if (!g) { g = { item: f.item, leaf: f.leaf, url: `https://archive.org/details/${f.item}/page/n${f.leaf}`, structural: [], author: [], citation: [], text: [], minSimilarity: null }; groups.set(key, g); }
        if (STRUCTURAL_KINDS.includes(f.kind)) g.structural.push(f);
        else if (f.kind === 'author') g.author.push(f);
        else if (f.kind === 'citation') g.citation.push(f);
        else if (f.kind === 'text') {
            g.text.push(f);
            const s = Number(/similarity ([0-9.]+)/.exec(f.detail)?.[1] ?? '1');
            g.minSimilarity = g.minSimilarity === null ? s : Math.min(g.minSimilarity, s);
        }
    }
    // structural, then pages with a badly wrong excerpt (below 0.8), then attribution, then citations, then the rest by similarity
    const rank = (g: PageGroup): number[] => [g.structural.length ? 0 : 1, g.minSimilarity !== null && g.minSimilarity < 0.8 ? g.minSimilarity : 1, g.author.length ? 0 : 1, g.citation.length ? 0 : 1, g.minSimilarity ?? 2];
    return [...groups.values()].sort((a, b) => { const ra = rank(a), rb = rank(b); for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]; return a.item.localeCompare(b.item) || a.leaf - b.leaf; });
}

/**
 * Align our excerpts with the oracle's in order, so one missed or extra
 * token does not shift every later comparison. Standard sequence
 * alignment: a pair scores by text similarity (with a bonus when the
 * authors agree), a gap costs a little. Returns index pairs with -1 for
 * a gap on either side.
 */
/** Index pairs, with -1 for a gap on either side; a third element counts ours merged before the pair's, a fourth the oracle's paragraphs absorbed after its. */
export function alignExcerpts(ours: OracleExcerpt[], oracle: OracleExcerpt[]): Array<[number, number] | [number, number, number] | [number, number, number, number]> {
    const n = ours.length, m = oracle.length;
    const score = (i: number, j: number) => {
        const s = similarity(ours[i].text, oracle[j].text);
        const sameAuthor = norm(ours[i].author).join(' ').slice(0, 4) === norm(oracle[j].author).join(' ').slice(0, 4);
        return s * 2 - 0.6 + (sameAuthor ? 0.3 : 0);
    };
    // The transcription breaks a long excerpt into paragraphs and labels only the first; the later ones reach us
    // as author '?'. One of ours may absorb the '?' paragraph after the oracle excerpt it matches, scored on the
    // joined text, so that neither half is reported alone
    const merged = (i: number, j: number, k: number) => {
        const s = similarity(ours[i].text, oracle.slice(j, j + k + 1).map((o) => o.text).join(' '));
        const sameAuthor = norm(ours[i].author).join(' ').slice(0, 4) === norm(oracle[j].author).join(' ').slice(0, 4);
        return s * 2 - 0.6 + (sameAuthor ? 0.3 : 0);
    };
    // The reverse: the transcription runs an ID. excerpt on inside the one before, so two of ours under one Father
    // are one of the oracle's, scored on their joined text
    const mergedOurs = (i: number, k: number, j: number) => {
        for (let x = i - k; x < i; x++) if (norm(ours[x].author).join(' ') !== norm(ours[i].author).join(' ')) return -Infinity;
        const s = similarity(ours.slice(i - k, i + 1).map((o) => o.text).join(' '), oracle[j].text);
        const sameAuthor = norm(ours[i].author).join(' ').slice(0, 4) === norm(oracle[j].author).join(' ').slice(0, 4);
        return s * 2 - 0.6 + (sameAuthor ? 0.3 : 0);
    };
    const GAP = -0.25;
    const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const back = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
    const absorbedAt = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
    for (let i = 1; i <= n; i++) { dp[i][0] = i * GAP; back[i][0] = 1; }
    for (let j = 1; j <= m; j++) { dp[0][j] = j * GAP; back[0][j] = 2; }
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
        const diag = dp[i - 1][j - 1] + score(i - 1, j - 1);
        const up = dp[i - 1][j] + GAP;
        const left = dp[i][j - 1] + GAP;
        // Up to three unlabelled paragraphs in a row may be absorbed (the Helvidius passage in Matt 27); a labelled
        // one never is, since an author token ours lost must show as a missing excerpt
        let absorb = -Infinity, absorbed = 0;
        for (let k = 1; k <= 3 && j - k >= 1 && oracle[j - k].author === '?'; k++) {
            const v = dp[i - 1][j - k - 1] + merged(i - 1, j - k - 1, k);
            if (v > absorb) { absorb = v; absorbed = k; }
        }
        let absorbOurs = -Infinity, absorbedOurs = 0;
        for (let k = 1; k <= 2 && i - k >= 1; k++) {
            const v = dp[i - k - 1][j - 1] + mergedOurs(i - 1, k, j - 1);
            if (v > absorbOurs) { absorbOurs = v; absorbedOurs = k; }
        }
        if (absorbOurs > diag && absorbOurs > absorb && absorbOurs >= up && absorbOurs >= left) { dp[i][j] = absorbOurs; back[i][j] = 4; absorbedAt[i][j] = absorbedOurs; }
        else if (absorb > diag && absorb >= up && absorb >= left) { dp[i][j] = absorb; back[i][j] = 3; absorbedAt[i][j] = absorbed; }
        else if (diag >= up && diag >= left) { dp[i][j] = diag; back[i][j] = 0; }
        else if (up >= left) { dp[i][j] = up; back[i][j] = 1; }
        else { dp[i][j] = left; back[i][j] = 2; }
    }
    const pairs: Array<[number, number] | [number, number, number] | [number, number, number, number]> = [];
    let i = n, j = m;
    while (i > 0 || j > 0) {
        const b = i === 0 ? 2 : j === 0 ? 1 : back[i][j];
        if (b === 0) { pairs.push([i - 1, j - 1]); i--; j--; }
        else if (b === 3) { const k = absorbedAt[i][j]; pairs.push([i - 1, j - k - 1, 0, k]); i--; j -= k + 1; }
        else if (b === 4) { const k = absorbedAt[i][j]; pairs.push([i - 1, j - 1, k]); i -= k + 1; j--; }
        else if (b === 1) { pairs.push([i - 1, -1]); i--; }
        else { pairs.push([-1, j - 1]); j--; }
    }
    return pairs.reverse();
}

/** Our excerpts as (author, citation, text) read back from the Markdown we emit. */
function ourExcerpts(entry: RawCommentaryEntry): OracleExcerpt[] {
    return entry.content.split('\n\n').filter((p) => p.startsWith('**')).map((p) => {
        const m = /^\*\*(.+?)\.\*\*(?: \(\*(.*?)\*\))? (.*)$/s.exec(p);
        return { author: m ? m[1] : '?', text: m ? m[3] : p, ...(m?.[2] ? { citation: m[2].replace(/\\(.)/g, '$1') } : {}) };
    });
}

/**
 * Whether two author labels name the same Father. The oracle abbreviates
 * ("Pseudo-Chrys.", "Gloss. interlin.", "Aug. Serm."); ours is the
 * display name. Both are reduced through the same token table, so the
 * comparison is on identity, not spelling.
 */
export function sameAuthor(ours: string, oracle: string): boolean {
    if (oracle === '?') return true;
    // The whole label first ("GREG. NYSS", "ISIDORE PELEUS", "Pseudo-Chrys."), then its first word
    const whole = oracle.replace(/[,;].*$/, '').replace(/\.$/, '').replace(/^The /, '').trim().toUpperCase();
    const head = oracle.replace(/[.,;].*$/, '').replace(/^The /, '').trim();
    const resolved = resolveAuthor(whole)?.name ?? resolveAuthor(head.toUpperCase() + '.')?.name ?? resolveAuthor(head.toUpperCase())?.name;
    const target = resolved ?? head;
    // The edition prints a bare ISIDORE for both Isidores; the transcription names the one it means
    if (ours === 'Isidore' && /^isidore/.test(norm(target).join(' '))) return true;
    return norm(ours).join(' ') === norm(target).join(' ');
}

/** Citations are compared loosely: the same author-work-place tokens in any spelling, ignoring punctuation and case. */
export function citationAgrees(ours: string | undefined, oracle: string | undefined): boolean | null {
    if (!oracle) return null;
    if (!ours) return false;
    const a = new Set(norm(ours).filter((w) => w.length > 1));
    const b = norm(oracle).filter((w) => w.length > 1);
    if (b.length === 0) return null;
    const hit = b.filter((w) => a.has(w)).length;
    if (hit / b.length >= 0.5) return true;
    // The two set spaces and line-end hyphens differently ("nonocc." / "non occ.", "Chryso- logus" / "Chrys ologus"):
    // the transcription's letters read unbroken inside ours are the same reference
    const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (compact(oracle).length >= 5 && compact(ours).includes(compact(oracle))) return true;
    // The transcription expands and modernises the references ("City of God, book xx, ch. 5" for "Civ. Dei xx. 5"):
    // the numbers, in either numeral, are what the two must share
    const na = citationNumbers(ours), nb = citationNumbers(oracle);
    return nb.size > 0 && [...nb].filter((n) => na.has(n)).length / nb.size >= 0.5;
}

const ROMAN_DIGIT: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
function citationNumbers(s: string): Set<number> {
    const out = new Set<number>();
    for (const m of s.toLowerCase().matchAll(/(?<![a-z])([ivxlcdm]{1,7})(?![a-z])/g)) {
        let t = 0; const r = m[1];
        for (let i = 0; i < r.length; i++) { const v = ROMAN_DIGIT[r[i]]; if (i + 1 < r.length && ROMAN_DIGIT[r[i + 1]] > v) t -= v; else t += v; }
        if (t > 0) out.add(t);
    }
    for (const m of s.matchAll(/\d+/g)) out.add(Number(m[0]));
    return out;
}

/** One excerpt compared with the oracle's, whatever the result: what the review tools audit. */
export type ComparedPair = { id: string; item?: string; leaf?: number; kind: TextReview; author: string; oracleAuthor: string; ours: string; oracle: string };

export function verify(entries: RawCommentaryEntry[], oracleDir: string, review: ReviewIndex = {}, onPair?: (p: ComparedPair) => void, verseCounts: (gospel: Gospel) => Record<number, number> = verseCountsFor): { findings: Finding[]; summary: Record<string, unknown> } {
    const findings: Finding[] = [];
    let compared = 0, close = 0, benign = 0, lexical = 0;
    const where = (e: RawCommentaryEntry, excerpt?: number) => ({
        ...(e.source ? { item: e.source.item, leaf: excerpt !== undefined ? (review[e.id]?.excerptLeaves[excerpt] ?? e.source.leafStart) : e.source.leafStart } : {}),
    });
    const pageOf = (e: RawCommentaryEntry) => (e.source ? `${sourceLocatorUrl(e.source)} (p. ${e.source.pageStart ?? '?'}-${e.source.pageEnd ?? '?'})` : '');
    const byGospel = new Map<string, RawCommentaryEntry[]>();
    for (const e of entries) { const g = verseRef(e.startRef).book; byGospel.set(g, [...(byGospel.get(g) ?? []), e]); }
    for (const [gospel, ours] of byGospel) {
        const html = fs.readFileSync(path.join(oracleDir, GOSPEL_FILE[gospel]), 'latin1');
        // Read once for the Gospel, and only when a passage runs over a chapter end
        let chapterLengths: Record<number, number> | undefined;
        // The part of each chapter an entry's lemma prints, as the transcription sets it: a passage over a chapter end
        // has one in each chapter it touches, and a range widened for navigation is compared by its printed verses
        const spans = (e: RawCommentaryEntry): Array<{ chapter: number; range: string }> => {
            const a = verseRef((e.lemmaRange ?? e).startRef), b = verseRef((e.lemmaRange ?? e).endRef);
            if (a.chapter === b.chapter) return [{ chapter: a.chapter, range: `${a.verse}-${b.verse}` }];
            const counts = (chapterLengths ??= verseCounts(gospel as Gospel));
            return Array.from({ length: b.chapter - a.chapter + 1 }, (_, k) => a.chapter + k).map((c) => ({ chapter: c, range: `${c === a.chapter ? a.verse : 1}-${c === b.chapter ? b.verse : counts[c]}` }));
        };
        const chapters = new Set(ours.flatMap((e) => spans(e).map((s) => s.chapter)));
        const blocksIn = new Map<number, OracleBlock[]>();
        const oracleIn = (ch: number): OracleBlock[] => blocksIn.get(ch) ?? blocksIn.set(ch, oracleBlocks(html, ch)).get(ch)!;
        // The transcription's blocks still unpaired in each chapter, by range, read once
        const pendingIn = new Map<number, Map<string, OracleBlock[]>>();
        const pendingFor = (ch: number): Map<string, OracleBlock[]> => {
            let pending = pendingIn.get(ch);
            if (pending) return pending;
            // The transcription sometimes splits one verse range over consecutive blocks; ours keep such a range in
            // one entry, so the oracle's consecutive same-range blocks are merged before pairing
            const merged: OracleBlock[] = [];
            for (const b of oracleIn(ch)) {
                const last = merged[merged.length - 1];
                if (last && last.verseStart === b.verseStart && last.verseEnd === b.verseEnd) { last.excerpts.push(...b.excerpts); last.divided!.push(b.excerpts.length); }
                else merged.push({ ...b, excerpts: [...b.excerpts], divided: [b.excerpts.length] });
            }
            pending = new Map();
            for (const b of merged) { const k = `${b.verseStart}-${b.verseEnd}`; pending.set(k, [...(pending.get(k) ?? []), b]); }
            pendingIn.set(ch, pending);
            return pending;
        };
        for (const ch of chapters) {
            const oracle = oracleIn(ch);
            // Where the edition numbers both halves of a split verse (John 1:14 twice), ours are two entries and the
            // transcription one block or two; both sides are compared as one range. Each excerpt keeps the entry it
            // was read in and its number there, so a finding names that entry and that excerpt's leaf
            const raw = ours.filter((e) => spans(e).some((s) => s.chapter === ch));
            const mine: Array<{ e: RawCommentaryEntry; parts: Array<{ entry: RawCommentaryEntry; at: number }> }> = [];
            for (const e of raw) {
                const parts = ourExcerpts(e).map((_, at) => ({ entry: e, at }));
                const last = mine[mine.length - 1];
                if (last && last.e.startRef === e.startRef && last.e.endRef === e.endRef) mine[mine.length - 1] = { e: { ...last.e, content: `${last.e.content}\n\n${e.content}` }, parts: [...last.parts, ...parts] };
                else mine.push({ e, parts });
            }
            const oracleRanges = oracle.map((b) => `${b.verseStart}-${b.verseEnd}`).filter((r, i, all) => i === 0 || all[i - 1] !== r);
            const mineRanges = mine.map(({ e }) => spans(e).find((s) => s.chapter === ch)!.range);
            if (oracleRanges.join(' ') !== mineRanges.join(' ')) {
                const first = mine[0]?.e;
                findings.push({ id: `${gospel}.${ch}`, page: '', kind: 'block-boundaries', detail: `ours ${mineRanges.join(' ')} | oracle ${oracleRanges.join(' ')}`, ...(first ? where(first) : {}) });
            }
            for (const { e, parts } of mine) {
                // A passage over a chapter end is compared once, in its first chapter, with the transcription's
                // blocks for it in every chapter it touches, in order
                if (spans(e)[0].chapter !== ch) continue;
                const found = spans(e).map((s) => pendingFor(s.chapter).get(s.range)?.shift());
                const ob = found.every((b) => b) ? { ...found[0]!, excerpts: found.flatMap((b) => b!.excerpts) } : undefined;
                const page = pageOf(e);
                if (!ob) { findings.push({ id: e.id, page, kind: 'no-oracle-block', detail: '', ...where(e) }); continue; }
                const oe = ourExcerpts(e);
                if (oe.length !== parts.length) throw new Error(`[catena-oracle] ${e.id}: ${oe.length} excerpts after merging, ${parts.length} before`);
                const idOf = (i: number) => `${parts[i].entry.id}#${parts[i].at + 1}`;
                const whereOf = (i: number) => where(parts[i].entry, parts[i].at);
                // The page is that of the entry the excerpt was read in, as its id and leaf are
                const pageAt = (i: number) => pageOf(parts[i].entry);
                const pairs = alignExcerpts(oe, ob.excerpts);
                // An excerpt ours lacks has no place of its own. Where the transcription divides the range into as many blocks
                // as the edition, it is filed under the block it stands in there, else under that of the excerpt before it
                const inRange = [...new Set(parts.map((p) => p.entry))];
                const lackedBy = ob.divided?.length === inRange.length ? ob.divided.flatMap((n, k) => Array.from({ length: n }, () => inRange[k])) : [];
                let before = e;
                for (const [last, j, merged = 0, absorbed = 0] of pairs) {
                    if (last < 0) {
                        const from = lackedBy[j] ?? before;
                        findings.push({ id: `${from.id}#oracle${j + 1}`, page: pageOf(from), kind: 'missing-excerpt', detail: `oracle has ${ob.excerpts[j].author}: ${ob.excerpts[j].text.slice(0, 90)}`, compared: `${ob.excerpts[j].author}: ${ob.excerpts[j].text}`, ...where(from) });
                        continue;
                    }
                    before = parts[last].entry;
                    if (j < 0) { findings.push({ id: idOf(last), page: pageAt(last), kind: 'extra-excerpt', detail: `ours has ${oe[last].author}: ${oe[last].text.slice(0, 90)}`, compared: `${oe[last].author}: ${oe[last].text}`, ...whereOf(last) }); continue; }
                    // Two of ours the transcription ran together are compared as one, under the first's number; and the
                    // paragraphs the transcription split off an excerpt are compared as part of it
                    const i = last - merged;
                    const mine = merged ? { ...oe[i], text: oe.slice(i, last + 1).map((x) => x.text).join(' ') } : oe[i];
                    const theirs = absorbed ? { ...ob.excerpts[j], text: ob.excerpts.slice(j, j + absorbed + 1).map((x) => x.text).join(' ') } : ob.excerpts[j];
                    compared++;
                    // Attribution is checked on its own: a perfect text under the wrong Father is the worse error
                    if (!sameAuthor(oe[i].author, theirs.author)) {
                        findings.push({ id: idOf(i), page: pageAt(i), kind: 'author', detail: `ours ${oe[i].author} | oracle ${theirs.author}`, ...whereOf(i) });
                    }
                    const cite = citationAgrees(oe[i].citation, theirs.citation);
                    if (cite === false) findings.push({ id: idOf(i), page: pageAt(i), kind: 'citation', detail: `ours ${oe[i].citation ?? '(none)'} | oracle ${theirs.citation}`, ...whereOf(i) });
                    const kind = classifyText(mine.text, theirs.text);
                    onPair?.({ id: idOf(i), ...whereOf(i), kind, author: oe[i].author, oracleAuthor: theirs.author, ours: mine.text, oracle: theirs.text });
                    if (kind === 'exact') { close++; continue; }
                    if (kind === 'benign-ocr') { benign++; continue; }
                    lexical++;
                    // Measured on the canonical words, so the transcription's markers and modernised forms do not count against ours
                    const a = canonicalWords(mine.text, 'ours'), b = canonicalWords(theirs.text, 'oracle');
                    const s = similarityOfWords(a, b);
                    const d = wordDiff(a, b);
                    const differences = textDifferences(a, b);
                    const shapes: Partial<Record<DifferenceShape, number>> = {};
                    const omissions: string[] = [];
                    for (const x of differences) {
                        const shape = differenceShape(x, a.length, b.length);
                        shapes[shape] = (shapes[shape] ?? 0) + 1;
                        if (shape === 'suspected-omission') omissions.push(x.oracle.join(' '));
                    }
                    findings.push({ id: idOf(i), page: pageAt(i), kind: 'text', review: kind, shapes, ...(omissions.length ? { omissions } : {}), detail: `${oe[i].author} vs ${theirs.author}: similarity ${s.toFixed(3)}; extra [${d.extra.slice(0, 12).join(' ')}] missing [${d.missing.slice(0, 12).join(' ')}]`, compared: `${oe[i].author}: ${mine.text}\n${theirs.author}: ${theirs.text}`, ...whereOf(i) });
                }
            }
        }
    }
    return { findings, summary: { entries: entries.length, excerptsCompared: compared, exact: close, benignOcr: benign, lexical, findings: findings.length } };
}

if (process.argv[1] && process.argv[1].endsWith('verify-catena-oracle.ts')) {
    const file = process.argv[2] ?? path.join(dataDir, 'processed', 'commentary-catena-aurea.json');
    const entries = JSON.parse(fs.readFileSync(file, 'utf-8')) as RawCommentaryEntry[];
    const indexFile = file.replace(/\.json$/, '.review-index.json');
    const review = fs.existsSync(indexFile) ? (JSON.parse(fs.readFileSync(indexFile, 'utf-8')) as ReviewIndex) : {};
    const { findings, summary } = verify(entries, path.join(dataDir, 'texts', 'catena', 'oracle'), review);
    const out = file.replace(/\.json$/, '.oracle-report.json');
    fs.writeFileSync(out, JSON.stringify({ summary, findings: findings.map((f) => ({ ...f, fingerprint: findingFingerprint(f) })) }, null, 2), 'utf-8');
    const queue = reviewQueue(findings);
    fs.writeFileSync(file.replace(/\.json$/, '.review-queue.json'), JSON.stringify(queue, null, 1), 'utf-8');
    console.log('[catena-oracle]', JSON.stringify(summary), `| ${queue.length} pages to review`);
    for (const g of queue.slice(0, 15)) console.log(`  ${g.item.padEnd(28)} leaf ${String(g.leaf).padEnd(4)} structural ${String(g.structural.length).padEnd(3)} text ${String(g.text.length).padEnd(3)} (min ${g.minSimilarity?.toFixed(2) ?? '-'}) author ${String(g.author.length).padEnd(3)} citation ${g.citation.length}`);
    if (queue.length > 15) console.log(`  ... ${queue.length - 15} more pages in the review queue`);
}
