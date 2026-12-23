/**
 * Per-excerpt provenance for the Catena Aurea (issue #85): where each
 * excerpt was read, and what is known of its margin citation. Nothing is
 * decided here; the status is derived from records that already exist:
 *
 *   the page-review log      a whole-page or margin-citations reading of every leaf the excerpt stands on
 *   citation corrections     a citation set from the page image
 *   open questions           a question bound to the excerpt, which overrides any check
 *
 * An excerpt with a citation and none of these is the OCR's reading, unverified.
 */

import { commentaryBlockKeys, type CommentaryExcerptMeta, type RawCommentaryEntry } from '@codex-scriptura/core';
import type { PageReview } from './catena-review-queue.js';
import { verseRef } from './core/verse-ref.js';

export type CitationCorrectionRecord = { item: string; chapter: number; verseStart: number; verseEnd: number; occurrence?: number; excerpt: number; citation?: string; leaf?: number; note?: string; reviewer?: 'ai' | 'human' };
/** `excerpt` is text found once in the excerpt the question is about; `concerns` says what of it is in doubt. */
export type QuestionRecord = { kind: string; status: string; issue?: number; item: string; leaf: number; entry: string; question: string; excerpt?: string; concerns?: 'citation' | 'attribution' | 'text'; /** The gate finding the question stands for, when it defers one. */ finding?: string };
export type ProvenanceRecords = { reviews: PageReview[]; citationCorrections: CitationCorrectionRecord[]; questions: QuestionRecord[] };
export type TracedEntry = RawCommentaryEntry & { item: string; excerptLeaves: number[] };

/**
 * What is missing or of the wrong type in what a record says of its own
 * page reading: the scan and leaf read, the date, and each text in `said`
 * by its field name.
 */
export function pageReadingProblems(r: { item?: unknown; leaf?: unknown; reviewed?: unknown }, items: string[], said: Record<string, unknown>): string[] {
    const wrong: string[] = [];
    if (!items.includes(r.item as string)) wrong.push(`item ${JSON.stringify(r.item)} is not a scan part`);
    if (!Number.isInteger(r.leaf) || (r.leaf as number) < 0) wrong.push(`leaf ${JSON.stringify(r.leaf)} is not a leaf number`);
    for (const [field, text] of Object.entries(said)) if (typeof text !== 'string' || !text.trim()) wrong.push(`no ${field}`);
    if (typeof r.reviewed !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.reviewed)) wrong.push('reviewed is not a YYYY-MM-DD date');
    return wrong;
}

const REVIEW_SCOPES: string[] = ['whole page', 'strips', 'margin citations'] satisfies PageReview['scope'][];

/** Recorded fields of each page review that are missing or of the wrong type, one line per record: a review of an unknown scope would count for nothing, and its date is shipped to the reader. */
export function pageReviewProblems(reviews: PageReview[], items: string[]): string[] {
    return reviews.flatMap((r, at) => {
        const wrong = pageReadingProblems(r, items, { reviewer: r.reviewer });
        if (!REVIEW_SCOPES.includes(r.scope)) wrong.push(`scope ${JSON.stringify(r.scope)} is not one of ${REVIEW_SCOPES.join(', ')}`);
        return wrong.length ? [`page review ${at + 1} (${String(r.item)} leaf ${String(r.leaf)}): ${wrong.join('; ')}`] : [];
    });
}

/** Only an open question marks its excerpt; the other two words say it is settled. */
const QUESTION_STATUSES = ['open', 'answered', 'resolved'];
const QUESTION_CONCERNS = ['citation', 'attribution', 'text'];

/**
 * Recorded fields of each question that are missing or of the wrong type,
 * one line per record. `issue` is shipped to the reader as it stands, and
 * a status that is not one of the known words is refused: read as closed,
 * a mistyped "open" would show the reader the unresolved citation as checked.
 */
export function questionRecordProblems(questions: QuestionRecord[], items: string[]): string[] {
    const problems: string[] = [];
    questions.forEach((q, at) => {
        const wrong: string[] = [];
        if (!QUESTION_STATUSES.includes(q.status)) wrong.push(`status ${JSON.stringify(q.status)} is not one of ${QUESTION_STATUSES.join(', ')}`);
        if (q.concerns !== undefined && !QUESTION_CONCERNS.includes(q.concerns)) wrong.push(`concerns ${JSON.stringify(q.concerns)} is not one of ${QUESTION_CONCERNS.join(', ')}`);
        if (typeof q.entry !== 'string' || !q.entry) wrong.push('no entry');
        if (!items.includes(q.item)) wrong.push(`item ${JSON.stringify(q.item)} is not a scan part`);
        if (!Number.isInteger(q.leaf) || q.leaf < 0) wrong.push(`leaf ${JSON.stringify(q.leaf)} is not a leaf number`);
        if (q.issue !== undefined && (!Number.isInteger(q.issue) || q.issue < 1)) wrong.push(`issue ${JSON.stringify(q.issue)} is not an issue number`);
        if (wrong.length) problems.push(`question ${at + 1} (${String(q.entry)}, leaf ${String(q.leaf)}): ${wrong.join('; ')}`);
    });
    return problems;
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1');
const paragraphsOf = (content: string) => content.split(/\n[ \t]*\n+/).filter((p) => p.trim() !== '');

/** The excerpts of an entry whose text holds `text`, by their index among its excerpts. */
export function excerptsHolding(content: string, text: string): number[] {
    return paragraphsOf(content).filter((p) => p.startsWith('**')).flatMap((p, i) => (unescape(p).includes(text) ? [i] : []));
}

/** The leaves an excerpt stands on: its own, through the one the next excerpt begins on, or for the last excerpt the entry's end leaf. */
export function excerptSpan(excerptLeaves: number[], i: number, entryEnd?: number): [number, number] {
    return [excerptLeaves[i], excerptLeaves[i + 1] ?? Math.max(excerptLeaves[i], entryEnd ?? excerptLeaves[i])];
}

/**
 * Why an open question that stands for a gate finding does not mark the
 * excerpt that finding names, or null. The import places the reader's
 * warning only where this allows, and the gate defers the finding only
 * where this allows, so the two cannot settle on different excerpts.
 */
export function findingQuestionProblem(q: QuestionRecord, entry: { id: string; content: string; item: string; excerptLeaves: number[]; source?: { leafEnd: number } }): string | null {
    const named = /^([^#]+)#(\d+)$/.exec(q.finding ?? '');
    const at = `finding ${q.finding}: its open question`;
    if (!named) return `${at} does not name an entry and excerpt number`;
    const [, id, n] = named;
    const i = Number(n) - 1;
    if (q.entry !== id) return `${at} is asked of ${q.entry}, not ${id}`;
    if (entry.id !== id) return `${at} was checked against ${entry.id}, not ${id}`;
    if (q.item !== entry.item) return `${at} names scan ${q.item}, but ${id} was read in ${entry.item}`;
    if (i < 0 || i >= entry.excerptLeaves.length) return `${at} names excerpt ${n}, but ${id} has ${entry.excerptLeaves.length}`;
    if (!q.excerpt) return `${at} quotes no text of the excerpt, so the reader would mark none`;
    const hits = excerptsHolding(entry.content, q.excerpt);
    if (hits.length !== 1) return `${at} quotes "${q.excerpt}", which is in ${hits.length} excerpts of ${id}`;
    if (hits[0] !== i) return `${at} quotes "${q.excerpt}", which is in excerpt ${hits[0] + 1} of ${id}, not excerpt ${n}`;
    const [from, to] = excerptSpan(entry.excerptLeaves, i, entry.source?.leafEnd);
    if (q.leaf < from || q.leaf > to) return `${at} is recorded on leaf ${q.leaf}, but excerpt ${n} stands on leaves ${from}-${to}`;
    return null;
}
// A reading counts as a person's only when its record says so; the reviewer's name is never taken as evidence
const reviewerKind = (r: PageReview): 'ai' | 'human' => (r.reviewerKind === 'human' ? 'human' : 'ai');

/** The excerpt records of every entry, by entry id. Throws on a question that names an excerpt it cannot find. */
export function excerptProvenance(entries: TracedEntry[], records: ProvenanceRecords, opts: { partial?: boolean } = {}): Map<string, CommentaryExcerptMeta[]> {
    // The margin of a leaf was read when a whole-page or a margin-citations review of it is logged; the latest such reading stands for it
    const margin = new Map<string, { reviewed: string; reviewer: 'ai' | 'human' }>();
    for (const r of records.reviews) {
        if (r.scope !== 'whole page' && r.scope !== 'margin citations') continue;
        const key = `${r.item}#${r.leaf}`, was = margin.get(key);
        if (!was || r.reviewed > was.reviewed) margin.set(key, { reviewed: r.reviewed, reviewer: reviewerKind(r) });
    }
    const corrected = new Map(records.citationCorrections.filter((c) => c.citation !== undefined).map((c) => [`${c.item}|${c.chapter}|${c.verseStart}|${c.verseEnd}|${c.occurrence ?? 1}|${c.excerpt}`, c]));
    // A question that stands for a gate finding is kept even without a quotation, so that it is refused rather than marking nothing
    const open = records.questions.filter((q) => q.status === 'open' && (q.excerpt || q.finding));
    const ids = new Set(entries.map((e) => e.id));
    for (const q of open) if (!ids.has(q.entry) && !opts.partial) throw new Error(`[catena] an open question names an excerpt of ${q.entry}, which is not an entry of the corpus`);
    const seenRange = new Map<string, number>();
    const out = new Map<string, CommentaryExcerptMeta[]>();
    for (const e of entries) {
        // Corrections name the block an excerpt was parsed in, by the verses its lemma prints; in a passage joined over a
        // chapter end every excerpt is the second block's, which begins at verse 1 of the last chapter (BlockJoin). The
        // occurrence is counted over those block ranges too, so a later block of the same range is the second, as corrections count it
        const start = verseRef((e.lemmaRange ?? e).startRef), end = verseRef((e.lemmaRange ?? e).endRef);
        const crosses = start.chapter !== end.chapter;
        const chapter = crosses ? end.chapter : start.chapter, verseStart = crosses ? 1 : start.verse, verseEnd = end.verse;
        const range = `${e.item}|${chapter}|${verseStart}|${verseEnd}`;
        const occurrence = (seenRange.get(range) ?? 0) + 1;
        seenRange.set(range, occurrence);
        const keys = commentaryBlockKeys(e.content);
        const paragraphs = paragraphsOf(e.content);
        if (paragraphs.length !== keys.length) throw new Error(`[catena] ${e.id}: the content does not divide into the blocks its keys were made for`);
        const excerpts = paragraphs.map((text, at) => ({ text, key: keys[at] })).filter((p) => p.text.startsWith('**'));
        if (excerpts.length !== e.excerptLeaves.length) throw new Error(`[catena] ${e.id}: ${excerpts.length} excerpts in the content, ${e.excerptLeaves.length} traced to a leaf`);
        const questions = open.filter((q) => q.entry === e.id);
        const asked = new Map<number, QuestionRecord>();
        for (const q of questions) {
            const misplaced = q.finding ? findingQuestionProblem(q, e) : null;
            if (misplaced) throw new Error(`[catena] ${misplaced}`);
            const hits = excerptsHolding(e.content, q.excerpt!);
            if (hits.length !== 1) throw new Error(`[catena] the open question on leaf ${q.leaf} of ${q.item} names an excerpt of ${e.id} by "${q.excerpt}", which is in ${hits.length} excerpts`);
            // An excerpt record carries one question, so a second one would silently replace the first and whatever it marks
            const before = asked.get(hits[0]);
            const words = (x: QuestionRecord) => `leaf ${x.leaf}, "${x.question.split(/\s+/).slice(0, 8).join(' ')}"`;
            if (before) throw new Error(`[catena] ${e.id} excerpt ${hits[0] + 1} has two open questions, and its record can carry one: ${words(before)} and ${words(q)}`);
            asked.set(hits[0], q);
        }
        out.set(e.id, excerpts.map((x, i): CommentaryExcerptMeta => {
            const leaf = e.excerptLeaves[i];
            const meta: CommentaryExcerptMeta = { key: x.key, leaf };
            const cited = /^\*\*[^*]*\*\* \(\*/.test(x.text);
            const q = asked.get(i);
            if (q) { meta.question = q.question; if (q.issue !== undefined) meta.issue = q.issue; }
            // A question that stands for a gate finding asks whether words are missing: the reader is told, and given every page
            if (q?.finding) {
                meta.text = 'possibly-incomplete';
                const end = excerptSpan(e.excerptLeaves, i, e.source?.leafEnd)[1];
                if (end > leaf) meta.leafEnd = end;
            }
            if (!cited) return meta;
            if (q && q.concerns !== 'text') return { ...meta, citation: 'unresolved' };
            // Checked by a correction made from the page image, or by a reading of the margin of every leaf it stands on
            const fix = corrected.get(`${e.item}|${chapter}|${verseStart}|${verseEnd}|${occurrence}|${i + 1}`);
            const last = excerptSpan(e.excerptLeaves, i, e.source?.leafEnd)[1];
            const read = Array.from({ length: Math.max(1, last - leaf + 1) }, (_, k) => margin.get(`${e.item}#${leaf + k}`));
            if (read.every((r) => r)) {
                const all = read as { reviewed: string; reviewer: 'ai' | 'human' }[];
                return { ...meta, citation: 'checked', reviewed: all.map((r) => r.reviewed).sort().at(-1)!, reviewer: all.every((r) => r.reviewer === 'human') ? 'human' : 'ai' };
            }
            if (fix) {
                const on = margin.get(`${e.item}#${fix.leaf ?? leaf}`);
                const reviewed = on?.reviewed ?? /\d{4}-\d{2}-\d{2}/.exec(fix.note ?? '')?.[0];
                // Every citation correction so far was read by an AI model; a record says so itself when a person read it
                return { ...meta, citation: 'checked', ...(reviewed ? { reviewed } : {}), reviewer: fix.reviewer ?? 'ai' };
            }
            return { ...meta, citation: 'unverified' };
        }));
    }
    return out;
}
