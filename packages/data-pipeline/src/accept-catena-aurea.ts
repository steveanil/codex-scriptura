/**
 * Corpus acceptance gate for the Catena Aurea (issue #85), separate from
 * the diagnostic oracle command. The oracle keeps producing findings as
 * the correction workflow; this gate decides whether the corpus may be
 * registered as a resource:
 *
 *   OCR documents are the pinned archive's -> parse -> corrections ->
 *   entry validation -> unique ids -> traceable locators -> two builds
 *   agree -> completeness -> comparison with the transcription
 *
 * The comparison has three parts. Blocking: structure, identity, and
 * suspected omissions (a run of words the transcription has inside an
 * excerpt and ours does not, which may be a printed line the OCR lost),
 * each to zero unresolved. Audited: the other differences in words, of
 * which a seeded sample was read on the page (benchmark/catena/README.md).
 * Reported: every such difference, counted by shape, in the gate report.
 *
 * A reviewed discrepancy is a finding whose page image was read and judged
 * not to show an OCR error (every reading so far by an AI model, with no
 * second reader): typically editorial material the
 * transcription carries that the 1841 page does not. It is recorded in
 * corrections/catena-aurea.discrepancies.json with a note and the date,
 * never resolved by bending the scan-derived text towards the oracle.
 *
 *   pnpm run accept:catena
 */

import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './core/paths.js';
import { CATENA_SCANS, importCatena, loadProvenanceRecords, verseCountsFor } from './import-catena-aurea.js';
import type { CatenaParseReport, Gospel } from './importers/catena-aurea.js';
import { loadJoins, type BlockJoin } from './importers/catena-corrections.js';
import { verify, findingFingerprint, STRUCTURAL_KINDS, IDENTITY_KINDS, type DifferenceShape } from './verify-catena-oracle.js';
import { catenaOcrProblems, loadCatenaOcrManifest } from './core/catena-ocr-archive.js';
import { catenaOracleProblems } from './core/catena-oracle-files.js';
import { sha256String } from './core/checksums.js';
import { verseRef } from './core/verse-ref.js';
import { excerptSpan, findingQuestionProblem, type QuestionRecord } from './catena-provenance.js';
import { loadRecords, pageProblems, pageReadingProblems, recordProblems, unsaid, type Fields } from './importers/catena-records.js';
import type { RawCommentaryEntry } from '@codex-scriptura/core';

export type ReviewedDiscrepancy = {
    /** The finding's id, e.g. "catena-matt-3-5-6#3". */
    id: string;
    kind: string;
    /** findingFingerprint() of the finding as reviewed: the review covers that disagreement and no other. */
    findingFingerprint: string;
    /** The scan leaf whose image was read to decide it. */
    item: string;
    leaf: number;
    /** Why the scan text stands, in a few words. */
    note: string;
    /**
     * For a finding with suspected omissions: each run this review read the
     * page for and found the page does not print there, exactly as the
     * finding lists them. A review that does not name them clears none.
     */
    omissions?: string[];
    /** The date those runs were read, where that was after the review. */
    omissionsReviewed?: string;
    /** Who read the page, when the record says. */
    reviewer?: string;
    /** YYYY-MM-DD. */
    reviewed: string;
};

/**
 * A verse the corpus does not cover because the edition's own numbering
 * differs from the canonical one on that page, recorded with the leaf that
 * shows it. A gap without such a record fails the completeness gate.
 */
export type VersificationNote = { gospel: string; chapter: number; verses: number[]; leaf: number; item: string; note: string };

export const VERSIFICATION_FILE = path.resolve(import.meta.dirname, '..', 'corrections', 'catena-aurea.versification.json');

const GOSPEL_CHAPTERS: Record<string, number> = { Matt: 28, Mark: 16, Luke: 24, John: 21 };

const VERSIFICATION_FIELDS: Fields<VersificationNote> = { gospel: true, chapter: true, verses: true, item: true, leaf: true, note: true };

/** Recorded fields of each versification note that are missing or of the wrong type, one line per record. */
export function versificationNoteProblems(notes: VersificationNote[], items?: string[]): string[] {
    return recordProblems(notes, 'versification note', VERSIFICATION_FIELDS, (n) => `${n.gospel} ${n.chapter}`, (n) => [
        ...(Number.isInteger(n.chapter) && n.chapter >= 1 && n.chapter <= (GOSPEL_CHAPTERS[n.gospel] ?? 0) ? [] : [`${JSON.stringify(n.gospel)} ${JSON.stringify(n.chapter)} is not a chapter of a Gospel`]),
        ...(Array.isArray(n.verses) && n.verses.length && n.verses.every((v) => Number.isInteger(v) && v > 0) ? [] : ['verses is not a list of verse numbers']),
        ...pageProblems(n, items),
        ...unsaid({ note: n.note }),
    ]);
}

export function loadVersificationNotes(file: string = VERSIFICATION_FILE): VersificationNote[] {
    return loadRecords(file, versificationNoteProblems);
}

/**
 * Completeness proven from the scans themselves, not from the transcription:
 * every chapter of the four Gospels has entries, and every canonical verse no
 * entry covers (after corrections) is explained by a versification note.
 * A passage over a chapter end covers the rest of its first chapter and the
 * start of its last.
 */
export function completenessProblems(entries: RawCommentaryEntry[], notes: VersificationNote[], verseCounts: (gospel: Gospel) => Record<number, number> = verseCountsFor): string[] {
    const problems: string[] = [];
    const covered = new Map<string, Set<number>>();
    for (const e of entries) {
        const start = verseRef(e.startRef), end = verseRef(e.endRef);
        const counts = start.chapter === end.chapter ? {} : verseCounts(start.book as Gospel);
        for (let c = start.chapter; c <= end.chapter; c++) {
            const key = `${start.book}.${c}`;
            if (!covered.has(key)) covered.set(key, new Set());
            const from = c === start.chapter ? start.verse : 1, to = c === end.chapter ? end.verse : (counts[c] ?? 0);
            for (let v = from; v <= to; v++) covered.get(key)!.add(v);
        }
    }
    const explained = new Set(notes.flatMap((n) => n.verses.map((v) => `${n.gospel}.${n.chapter}.${v}`)));
    // A note explains a verse no entry covers; one whose verse an entry does cover says something the corpus contradicts
    for (const n of notes) {
        const both = n.verses.filter((v) => covered.get(`${n.gospel}.${n.chapter}`)?.has(v));
        if (both.length) problems.push(`${n.gospel} ${n.chapter}: verse(s) ${both.join(', ')} have a versification note saying no entry covers them, but an entry does`);
    }
    for (const [gospel, count] of Object.entries(GOSPEL_CHAPTERS)) {
        const missing = Array.from({ length: count }, (_, i) => i + 1).filter((c) => !covered.has(`${gospel}.${c}`));
        if (missing.length) problems.push(`${gospel}: no entries for chapter(s) ${missing.join(', ')}`);
        const counts = verseCounts(gospel as Gospel);
        for (let c = 1; c <= count; c++) {
            const have = covered.get(`${gospel}.${c}`);
            if (!have) continue;
            const open = Array.from({ length: counts[c] ?? 0 }, (_, i) => i + 1).filter((v) => !have.has(v) && !explained.has(`${gospel}.${c}.${v}`));
            if (open.length) problems.push(`${gospel} ${c}: verse(s) ${open.join(', ')} covered by no entry and explained by no versification note`);
        }
    }
    return problems;
}

/** Passages that print a lemma and hold no commentary under it: the chain was cut off from its lemma. */
export function emptyPassages(entries: RawCommentaryEntry[]): string[] {
    return entries.filter((e) => {
        const paragraphs = e.content.split(/\n[ \t]*\n+/);
        return paragraphs[0]?.startsWith('>') && !paragraphs.some((p) => p.startsWith('**'));
    }).map((e) => `${e.id}: a lemma with no excerpt under it`);
}

/** Chapter heads the parser met inside an open lemma that no join record answers: a lemma run over a chapter end, cut in two. */
export function unjoinedChapterHeads(report: Record<string, Pick<CatenaParseReport, 'chapterHeadsInLemma'>>, joins: BlockJoin[]): string[] {
    return Object.entries(report).flatMap(([item, r]) => r.chapterHeadsInLemma
        .filter((h) => !joins.some((j) => j.item === item && j.leaf === h.leaf && j.first.chapter === h.chapter && j.first.verseStart === h.verse))
        .map((h) => `${item} leaf ${h.leaf}: the lemma at ${h.chapter}:${h.verse} is cut by a chapter head, and no join record says where its chain is`));
}

export const DISCREPANCIES_FILE = path.resolve(import.meta.dirname, '..', 'corrections', 'catena-aurea.discrepancies.json');

const DISCREPANCY_FIELDS: Fields<ReviewedDiscrepancy> = { id: true, kind: true, findingFingerprint: true, item: true, leaf: true, note: true, omissions: true, omissionsReviewed: true, reviewer: true, reviewed: true };

/** Recorded fields of each reviewed discrepancy that are missing or of the wrong type, one line per record: a review that lifts a finding says which page was read, when and what it shows. */
export function discrepancyRecordProblems(reviewed: ReviewedDiscrepancy[], items?: string[]): string[] {
    return recordProblems(reviewed, 'reviewed discrepancy', DISCREPANCY_FIELDS, (d) => `${d.kind} ${d.id}`, (d) => pageReadingProblems(d, { note: d.note }, items));
}

export function loadDiscrepancies(file: string = DISCREPANCIES_FILE): ReviewedDiscrepancy[] {
    return loadRecords(file, discrepancyRecordProblems);
}

/** Findings the review has not resolved: everything the allowlist does not name by id, kind and fingerprint. */
export function unresolved<T extends { id: string; kind: string; detail: string }>(findings: T[], reviewed: ReviewedDiscrepancy[]): T[] {
    const allowed = new Set(reviewed.map((d) => `${d.kind}:${d.id}:${d.findingFingerprint}`));
    return findings.filter((f) => !allowed.has(`${f.kind}:${f.id}:${findingFingerprint(f)}`));
}

/** Reviewed discrepancies whose finding no longer exists in this form: a stale review is reported, never silently kept. */
export function staleDiscrepancies<T extends { id: string; kind: string; detail: string }>(findings: T[], reviewed: ReviewedDiscrepancy[]): ReviewedDiscrepancy[] {
    const present = new Set(findings.map((f) => `${f.kind}:${f.id}:${findingFingerprint(f)}`));
    return reviewed.filter((d) => !present.has(`${d.kind}:${d.id}:${d.findingFingerprint}`));
}

/**
 * Findings whose suspected omissions no review has cleared. Only a review
 * of that very finding which names every omitted run clears it: a page
 * read for another purpose, or a review of the finding's other
 * differences, says nothing about whether the line is on the page.
 */
export function openOmissions<T extends { id: string; kind: string; detail: string; omissions?: string[] }>(findings: T[], reviewed: ReviewedDiscrepancy[]): T[] {
    const cleared = new Map(reviewed.filter((d) => d.omissions).map((d) => [`${d.kind}:${d.id}:${d.findingFingerprint}`, JSON.stringify(d.omissions)]));
    return findings.filter((f) => f.omissions?.length && cleared.get(`${f.kind}:${f.id}:${findingFingerprint(f)}`) !== JSON.stringify(f.omissions));
}

/**
 * An approved exception to the gate: one finding, as it stood when it was
 * approved, that may stay open. It covers that finding and no other, and a
 * finding that has since changed or gone leaves it stale, which fails the gate.
 */
export type GateException = { finding: string; findingFingerprint: string; item: string; leaf: number; reason: string; approvedBy: string; approved: string };

export const EXCEPTIONS_FILE = path.resolve(import.meta.dirname, '..', 'corrections', 'catena-aurea.gate-exceptions.json');

const EXCEPTION_FIELDS: Fields<GateException> = { finding: true, findingFingerprint: true, item: true, leaf: true, reason: true, approvedBy: true, approved: true };

/** Recorded fields of each exception that are missing or of the wrong type, one line per record. */
export function gateExceptionProblems(exceptions: GateException[], items: string[] = CATENA_SCANS.map((s) => s.item)): string[] {
    return recordProblems(exceptions, 'gate exception', EXCEPTION_FIELDS, (x) => String(x.finding), (x) => {
        const wrong: string[] = [];
        if (typeof x.finding !== 'string' || !/^[^#]+#\d+$/.test(x.finding)) wrong.push('finding is not an entry id and excerpt number');
        if (typeof x.findingFingerprint !== 'string' || !/^[0-9a-f]{16}$/.test(x.findingFingerprint)) wrong.push('findingFingerprint is not 16 hex digits');
        if (!items.includes(x.item)) wrong.push(`item ${JSON.stringify(x.item)} is not a scan part`);
        if (!Number.isInteger(x.leaf) || x.leaf < 0) wrong.push(`leaf ${JSON.stringify(x.leaf)} is not a leaf number`);
        if (typeof x.reason !== 'string' || !x.reason.trim()) wrong.push('no reason');
        if (typeof x.approvedBy !== 'string' || !x.approvedBy.trim()) wrong.push('no approvedBy');
        if (typeof x.approved !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x.approved)) wrong.push('approved is not a YYYY-MM-DD date');
        return wrong;
    });
}

export function loadGateExceptions(file: string = EXCEPTIONS_FILE): GateException[] {
    return loadRecords(file, gateExceptionProblems);
}

/** Benchmark pages kept untouched to measure the pipeline: no correction or review may be written from them. */
export function heldOutLeaves(file: string = path.resolve(import.meta.dirname, '..', 'benchmark', 'catena', 'pages.json')): Set<string> {
    const pages = JSON.parse(fs.readFileSync(file, 'utf-8')) as { 'held-out': Array<{ item: string; leaf: number }> };
    return new Set(pages['held-out'].map((p) => `${p.item}#${p.leaf}`));
}

/**
 * Open omissions that cannot be read because their excerpt runs over a
 * held-out benchmark page. Such a finding is neither cleared nor waived: it
 * is deferred only while one open question stands for it and the corpus as
 * built (`generated`, by entry id) marks that very excerpt as possibly
 * incomplete with that question, and the gate lists it by id every time it
 * runs. A question bound to any other excerpt, or to none, fails the gate.
 */
export function deferredOmissions<T extends { id: string; kind: string; detail: string; item?: string }>(open: T[], index: Record<string, { excerptLeaves: number[] }>, held: Set<string>, questions: QuestionRecord[], exceptions: GateException[], generated: Map<string, Pick<RawCommentaryEntry, 'content' | 'excerpts' | 'source'>>): T[] {
    const excepted = new Set(exceptions.map((x) => `${x.finding}:${x.findingFingerprint}`));
    return open.filter((f) => {
        if (!excepted.has(`${f.id}:${findingFingerprint(f)}`)) return false;
        const [entry, n] = f.id.split('#');
        const leaves = index[entry]?.excerptLeaves;
        // An exception must name an excerpt the entry has: a number past its end would test some other excerpt's pages
        if (!leaves) throw new Error(`[accept:catena] the gate exception for ${f.id} names ${entry}, which is not in the review index`);
        const i = Number(n) - 1;
        if (!Number.isInteger(i) || i < 0 || i >= leaves.length) throw new Error(`[accept:catena] the gate exception for ${f.id} names excerpt ${n} of ${entry}, which has ${leaves.length} excerpts`);
        const built = generated.get(entry);
        if (!built) throw new Error(`[accept:catena] finding ${f.id}: the corpus as built has no entry ${entry}`);
        const [first, last] = excerptSpan(leaves, i, built.source?.leafEnd);
        // The exception names the page it was approved for: it must be the finding's scan and a leaf the excerpt stands on
        const x = exceptions.find((e) => e.finding === f.id && e.findingFingerprint === findingFingerprint(f))!;
        if (x.item !== f.item || x.leaf < first || x.leaf > last) throw new Error(`[accept:catena] the gate exception for ${f.id} names ${x.item} leaf ${x.leaf}, but the excerpt stands on ${f.item} leaves ${first}-${last}`);
        const standing = questions.filter((q) => q.status === 'open' && q.finding === f.id);
        if (!standing.length) return false;
        if (standing.length > 1) throw new Error(`[accept:catena] finding ${f.id} has ${standing.length} open questions standing for it; one question marks one excerpt`);
        const q = standing[0];
        // The same check the import placed the warning by, then what the import actually wrote
        const misplaced = findingQuestionProblem(q, { id: entry, content: built.content, item: f.item ?? '', excerptLeaves: leaves, source: built.source });
        if (misplaced) throw new Error(`[accept:catena] ${misplaced}`);
        const meta = built.excerpts?.[i];
        if (meta?.text !== 'possibly-incomplete' || meta.question !== q.question) throw new Error(`[accept:catena] finding ${f.id}: the corpus as built does not mark excerpt ${n} of ${entry} as possibly incomplete with its question`);
        for (let leaf = first; leaf <= last; leaf++) if (held.has(`${f.item}#${leaf}`)) return true;
        return false;
    });
}

/**
 * Open questions that stand for a gate finding which is no longer an open
 * omission: it was cleared by a review or a correction, or it is gone. Such
 * a question would still tell the reader that words may be missing.
 */
export function staleFindingQuestions(questions: QuestionRecord[], openOmissions: Array<{ id: string }>): QuestionRecord[] {
    const open = new Set(openOmissions.map((f) => f.id));
    return questions.filter((q) => q.status === 'open' && q.finding && !open.has(q.finding));
}

/**
 * The gate is sequential: structure first (a text corrected against the
 * wrong oracle excerpt is wasted work), then identity (who said what, and
 * where it is from), then suspected omissions. Other differences in words
 * do not block: read on the page, about half are the transcription's own,
 * so they are counted and reported, never taken for errors or waived.
 */
export function tiers(open: Array<{ id: string; kind: string; review?: string }>, omissions: unknown[] = []): { structural: number; identity: number; omissions: number; lexical: number; blocking: string | null } {
    const structural = open.filter((f) => STRUCTURAL_KINDS.includes(f.kind)).length;
    const identity = open.filter((f) => IDENTITY_KINDS.includes(f.kind)).length;
    const lexical = open.filter((f) => f.kind === 'text' && f.review !== 'benign-ocr').length;
    return { structural, identity, omissions: omissions.length, lexical, blocking: structural ? 'structural' : identity ? 'identity' : omissions.length ? 'omission' : null };
}

/** Every lexical difference by shape, over all findings whether reviewed or not. */
export function shapeCounts(findings: Array<{ shapes?: Partial<Record<DifferenceShape, number>> }>): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const f of findings) for (const [shape, n] of Object.entries(f.shapes ?? {})) counts[shape] = (counts[shape] ?? 0) + n;
    return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

export const ACCEPTANCE_FILE = path.resolve(import.meta.dirname, '..', 'catena-aurea.acceptance.json');

/** What the gate accepted: the corpus by checksum, so a later build can be shown to be the accepted one. */
export type Acceptance = {
    accepted: string;
    corpus: { sha256: string; bytes: number; entries: number };
    ocrArchive: { version: string; sha256: string };
    gate: { structural: number; identity: number; omissions: number; omissionsReviewed: number; omissionsDeferred: string[]; lexicalFindings: number; lexicalReviewed: number; differencesByShape: Record<string, number>; reviewedDiscrepancies: number };
};

export function loadAcceptance(file: string = ACCEPTANCE_FILE): Acceptance | null {
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf-8')) as Acceptance) : null;
}

if (process.argv[1] && process.argv[1].endsWith('accept-catena-aurea.ts')) {
    const fail = (why: string): never => {
        console.error(`[accept:catena] Corpus not accepted: ${why}`);
        process.exit(1);
    };
    // The records first, before the minutes the builds take; the import checks its own before it reads a page
    const notes = loadVersificationNotes(), reviewed = loadDiscrepancies(), exceptions = loadGateExceptions(), questions = loadProvenanceRecords().questions;
    // Source integrity next: a corpus built from documents nobody else can retrieve is not reproducible
    const manifest = loadCatenaOcrManifest();
    const sourceProblems = catenaOcrProblems(manifest, path.join(dataDir, 'texts', 'catena', 'ocr'));
    if (sourceProblems.length) {
        for (const p of sourceProblems) console.log(`  ${p}`);
        fail(`the OCR documents are not those of the pinned archive ${manifest.version}; pack them as a new version first.`);
    }
    const { entries, review, report } = importCatena();
    // Reproducibility is proven, not assumed: the same documents and correction files must build the same corpus twice
    const again = importCatena({ log: () => {} }).entries;
    const corpus = JSON.stringify(entries);
    if (JSON.stringify(again) !== corpus) fail('two builds from the same inputs differ.');
    const incomplete = completenessProblems(entries, notes);
    if (incomplete.length) {
        for (const p of incomplete) console.log(`  ${p}`);
        fail('the scans do not account for every Gospel chapter and verse.');
    }
    const cut = [...unjoinedChapterHeads(report, loadJoins()), ...emptyPassages(entries)];
    if (cut.length) {
        for (const p of cut) console.log(`  ${p}`);
        fail('a lemma is separated from its commentary.');
    }
    const oracleDir = path.join(dataDir, 'texts', 'catena', 'oracle');
    const unpinned = catenaOracleProblems(oracleDir);
    if (unpinned.length) {
        for (const p of unpinned) console.log(`  ${p}`);
        fail('the comparison transcription is not the pinned one the reviews were made against; run fetch:catena-oracle.');
    }
    const { findings, summary } = verify(entries, oracleDir, review);
    const stale = staleDiscrepancies(findings, reviewed);
    if (stale.length) {
        for (const d of stale) console.log(`  ${d.kind.padEnd(16)} ${d.id} (reviewed ${d.reviewed})`);
        fail('these reviewed discrepancies no longer match a finding; re-review or remove them.');
    }
    const open = unresolved(findings, reviewed);
    const unread = openOmissions(findings, reviewed);
    const lapsed = staleFindingQuestions(questions, unread);
    if (lapsed.length) {
        for (const q of lapsed) console.log(`  ${q.finding}: the question on leaf ${q.leaf} of ${q.entry}`);
        fail('these open questions stand for findings that are no longer open omissions, so the reader would mark their excerpts possibly incomplete for nothing; close them.');
    }
    const deferred = deferredOmissions(unread, review, heldOutLeaves(), questions, exceptions, new Map(entries.map((e) => [e.id, e])));
    const unused = exceptions.filter((x) => !deferred.some((f) => f.id === x.finding));
    if (unused.length) {
        for (const x of unused) console.log(`  ${x.finding} (approved ${x.approved})`);
        fail('these gate exceptions no longer cover an open finding as it was approved; remove them or have them approved again.');
    }
    const omissions = unread.filter((f) => !deferred.includes(f));
    const t = tiers(open, omissions);
    const lexical = findings.filter((f) => f.kind === 'text' && f.review === 'lexical');
    const gate = {
        structural: t.structural,
        identity: t.identity,
        omissions: t.omissions,
        omissionsReviewed: lexical.filter((f) => f.omissions?.length).length - unread.length,
        omissionsDeferred: deferred.map((f) => f.id),
        lexicalFindings: lexical.length,
        lexicalReviewed: lexical.length - t.lexical,
        differencesByShape: shapeCounts(lexical),
        reviewedDiscrepancies: reviewed.length,
    };
    const out = path.join(dataDir, 'processed', 'commentary-catena-aurea.gate-report.json');
    fs.writeFileSync(out, JSON.stringify({ summary, gate, blocking: t.blocking, openOmissions: omissions.map((f) => ({ id: f.id, item: f.item, leaf: f.leaf, fingerprint: findingFingerprint(f), omissions: f.omissions })) }, null, 1), 'utf-8');
    console.log('[accept:catena]', JSON.stringify({ ...summary, ...gate }));
    console.log(`[accept:catena] Report: ${out}`);
    for (const f of deferred) console.log(`[accept:catena] Exception, not cleared: ${f.id} has a suspected omission on a held-out benchmark page, which may not be read. Approved ${exceptions.find((x) => x.finding === f.id)!.approved}; the reader marks the excerpt as possibly incomplete.`);
    if (t.blocking) {
        const shown = t.blocking === 'omission' ? omissions : open.filter((f) => (t.blocking === 'structural' ? STRUCTURAL_KINDS : IDENTITY_KINDS).includes(f.kind));
        for (const f of shown.slice(0, 20)) console.log(`  ${f.kind.padEnd(16)} ${f.id}`);
        if (shown.length > 20) console.log(`  ... ${shown.length - 20} more`);
        fail(t.blocking === 'omission'
            ? 'the transcription has a run of words inside these excerpts that ours does not. Read each on its page image: restore a lost line with a correction, or record a review of that finding naming the runs the page does not print.'
            : `at the ${t.blocking} tier: resolve these against the page images (corrections) or record reviewed discrepancies.`);
    }
    const acceptance: Acceptance = {
        accepted: new Date().toISOString().slice(0, 10),
        corpus: { sha256: sha256String(corpus), bytes: Buffer.byteLength(corpus), entries: entries.length },
        ocrArchive: { version: manifest.version, sha256: manifest.archive.sha256 },
        gate,
    };
    const before = loadAcceptance();
    // The date moves only when what was accepted does
    if (before && JSON.stringify({ ...before, accepted: '' }) === JSON.stringify({ ...acceptance, accepted: '' })) acceptance.accepted = before.accepted;
    fs.writeFileSync(ACCEPTANCE_FILE, JSON.stringify(acceptance, null, 2) + '\n', 'utf-8');
    console.log(`[accept:catena] Corpus accepted: ${acceptance.corpus.entries} entries, sha256 ${acceptance.corpus.sha256}`);
}
