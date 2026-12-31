/**
 * Manual corrections to the Catena Aurea OCR (issue #85).
 *
 * The oracle comparison points at a disagreement; a person opens the scanned
 * page the locator names, reads it, and records what the page says. Each
 * correction therefore names the leaf it was read from and replaces one
 * exact string in one excerpt (or the lemma) of one block, so a correction
 * that no longer matches, because the OCR or the parser changed, fails
 * loudly instead of silently doing nothing.
 *
 * The file lives in the repository (corrections/catena-aurea.json), unlike
 * the OCR it corrects, because it is our work and the pipeline must
 * reproduce the dataset from the scan plus this file alone.
 */

import path from 'node:path';
import { allExcerpts, type CatenaBlock, type CatenaParseReport, type LineCorrection } from './catena-aurea.js';
import { loadRecords, notAWord, pageProblems, pageReadingProblems, recordProblems, type Fields } from './catena-records.js';

export type { LineCorrection };

export type Correction = {
    /** Scan item the block was read from. */
    item: string;
    chapter: number;
    verseStart: number;
    verseEnd: number;
    /** 1-based occurrence of this exact verse range within the scan: the edition prints some verses as several lemma blocks. */
    occurrence: number;
    /** 1-based excerpt within the block, or 0 for the lemma. */
    excerpt: number;
    /** Exact text as the OCR produced it; must occur exactly once in the target. Omitted when only the range is corrected. */
    find?: string;
    /** What the page says. */
    replace?: string;
    /** The verse range the page prints for this block, when the OCR misread a verse number (excerpt must be 0). */
    setRange?: [number, number];
    /** The margin citation the page prints for the excerpt, where the OCR of the small margin type failed. */
    citation?: string;
    /** The citation as the OCR read it ("" for none): the correction stands only while the reading is unchanged. */
    citationWas?: string;
    /** The leaf the correction was read from; it must lie within the block's locator. */
    leaf: number;
    /** What was wrong, in a few words. */
    note?: string;
    /** Who read the page, where a person did; a correction without it is taken as an AI model's reading. */
    reviewer?: 'ai' | 'human';
};

export const CORRECTIONS_FILE = path.resolve(import.meta.dirname, '..', '..', 'corrections', 'catena-aurea.json');
/** Line corrections applied before parsing (see LineCorrection); the excerpt-keyed file above is for text the parser already placed. */
export const LINE_CORRECTIONS_FILE = path.resolve(import.meta.dirname, '..', '..', 'corrections', 'catena-aurea.ocr.json');

const LINE_CORRECTION_FIELDS: Fields<LineCorrection> = { item: true, leaf: true, y: true, restores: true, find: true, replace: true, removes: true, note: true };
const CORRECTION_FIELDS: Fields<Correction> = { item: true, chapter: true, verseStart: true, verseEnd: true, occurrence: true, excerpt: true, find: true, replace: true, setRange: true, citation: true, citationWas: true, leaf: true, note: true, reviewer: true };

/** Recorded fields of each line correction that are missing or of the wrong type, one line per record; that it applies exactly once is checked on the page. */
export function lineCorrectionProblems(corrections: LineCorrection[], items?: string[]): string[] {
    return recordProblems(corrections, 'line correction', LINE_CORRECTION_FIELDS, (c) => `${c.item} leaf ${c.leaf}, "${c.find}"`, (c) => [
        ...pageProblems(c, items),
        ...(['y', 'restores'] as const).filter((k) => c[k] !== undefined && !Number.isInteger(c[k])).map((k) => `${k} ${JSON.stringify(c[k])} is not a line's y`),
    ]);
}

/** Recorded fields of each excerpt correction that are missing or of the wrong type, one line per record; that it finds its block and text is checked when it is applied. */
export function correctionProblems(corrections: Correction[], items?: string[]): string[] {
    return recordProblems(corrections, 'correction', CORRECTION_FIELDS, (c) => `${c.item} ${c.chapter}:${c.verseStart}-${c.verseEnd} excerpt ${c.excerpt}`, (c) => [
        ...pageProblems(c, items),
        ...(c.reviewer === undefined ? [] : notAWord('reviewer', c.reviewer, ['ai', 'human'])),
    ]);
}

export function loadLineCorrections(file: string = LINE_CORRECTIONS_FILE): LineCorrection[] {
    return loadRecords(file, lineCorrectionProblems);
}

export function loadCorrections(file: string = CORRECTIONS_FILE): Correction[] {
    return loadRecords(file, correctionProblems);
}

/** Apply every correction for `item`; a correction whose target or text is not found throws, because a silent no-op would hide drift. */
export function applyCorrections(blocks: CatenaBlock[], corrections: Correction[], item: string): CatenaBlock[] {
    for (const c of corrections) {
        if (c.item !== item) continue;
        const where = `${c.item} ${c.chapter}:${c.verseStart}-${c.verseEnd} occurrence ${c.occurrence} excerpt ${c.excerpt}`;
        if (!Number.isInteger(c.occurrence) || c.occurrence < 1) throw new Error(`[catena] correction needs a 1-based occurrence: ${where}`);
        const block = blocks.filter((b) => b.chapter === c.chapter && b.verseStart === c.verseStart && b.verseEnd === c.verseEnd)[c.occurrence - 1];
        if (!block) throw new Error(`[catena] correction targets a block that was not parsed: ${where}`);
        if (!Number.isInteger(c.leaf)) throw new Error(`[catena] correction names no leaf it was read from (${JSON.stringify(c.leaf)}): ${where}`);
        if (block.source.leafStart > c.leaf || block.source.leafEnd < c.leaf) throw new Error(`[catena] correction read from leaf ${c.leaf}, but the block spans leaves ${block.source.leafStart}-${block.source.leafEnd}: ${where}`);
        const apply = (text: string): string => {
            const find = c.find!;
            const first = text.indexOf(find);
            if (first < 0) throw new Error(`[catena] correction text not found: ${where}: "${find}"`);
            if (text.indexOf(find, first + 1) >= 0) throw new Error(`[catena] correction text is ambiguous (occurs more than once): ${where}: "${find}"`);
            return text.slice(0, first) + c.replace + text.slice(first + find.length);
        };
        if (c.setRange) {
            if (c.excerpt !== 0) throw new Error(`[catena] a range correction targets the block (excerpt 0): ${where}`);
            if (!Number.isInteger(c.setRange[0]) || !Number.isInteger(c.setRange[1]) || c.setRange[0] < 1 || c.setRange[1] < c.setRange[0]) throw new Error(`[catena] setRange must be an ordered verse range: ${where}`);
            block.verseStart = c.setRange[0];
            block.verseEnd = c.setRange[1];
        }
        if (c.citation !== undefined) {
            if (c.excerpt < 1) throw new Error(`[catena] a citation correction targets an excerpt: ${where}`);
            if (c.citationWas === undefined) throw new Error(`[catena] a citation correction records the citation it replaces (citationWas): ${where}`);
            const e = allExcerpts(block)[c.excerpt - 1];
            if (!e) throw new Error(`[catena] correction targets excerpt ${c.excerpt} of a block with ${allExcerpts(block).length}: ${where}`);
            if ((e.citation ?? '') !== c.citationWas) throw new Error(`[catena] citation correction is stale: ${where}: the OCR now reads "${e.citation ?? ''}", not "${c.citationWas}"`);
            e.citation = c.citation;
        }
        if (c.find === undefined) { if (!c.setRange && c.citation === undefined) throw new Error(`[catena] correction does nothing: ${where}`); continue; }
        if (c.replace === undefined) throw new Error(`[catena] correction has find but no replace: ${where}`);
        if (c.excerpt === 0) block.lemma = apply(block.lemma);
        else {
            const every = allExcerpts(block);
            const e = every[c.excerpt - 1];
            if (!e) throw new Error(`[catena] correction targets excerpt ${c.excerpt} of a block with ${every.length}: ${where}`);
            e.text = apply(e.text);
        }
    }
    return blocks;
}

/**
 * A lemma the edition runs over a chapter end (issue #541). The parser
 * closes a block at every chapter head, so such a lemma comes out as two
 * blocks: the verses before the head, with no chain of their own, and the
 * verses after it with the whole chain. A join, read from the page image,
 * makes them one passage again: both lemmas as one, then the second
 * block's chain as it is. Each block is named by its chapter and verses as
 * parsed and corrected, and both begin on `leaf`. Joining after the parse
 * leaves every block, and every span id a verified record is bound to, as
 * it was.
 */
export type BlockRange = { chapter: number; verseStart: number; verseEnd: number };
export type BlockJoin = { item: string; leaf: number; first: BlockRange; second: BlockRange; reviewer: string; reviewed: string; note: string };

export const JOINS_FILE = path.resolve(import.meta.dirname, '..', '..', 'corrections', 'catena-aurea.joins.json');

export const BLOCK_RANGE_FIELDS: Fields<BlockRange> = { chapter: true, verseStart: true, verseEnd: true };
const JOIN_FIELDS: Fields<BlockJoin> = { item: true, leaf: true, first: BLOCK_RANGE_FIELDS, second: BLOCK_RANGE_FIELDS, reviewer: true, reviewed: true, note: true };

/** Recorded fields of each join that are missing or of the wrong type, one line per record. */
export function joinRecordProblems(joins: BlockJoin[], items?: string[]): string[] {
    return recordProblems(joins, 'join', JOIN_FIELDS, (j) => `${j.item} ${j.first?.chapter}:${j.first?.verseStart}`, (j) => pageReadingProblems(j, { reviewer: j.reviewer, note: j.note }, items));
}

export function loadJoins(file: string = JOINS_FILE): BlockJoin[] {
    return loadRecords(file, joinRecordProblems);
}

/**
 * Apply every join for `item`; one that does not find exactly the two blocks it describes throws. `verseCounts` are
 * the chapter lengths of the part's Gospel; `heads` are the chapter heads the parser met inside a lemma
 * (CatenaParseReport.chapterHeadsInLemma), and a join answers one of them or is refused.
 */
export function applyJoins(blocks: CatenaBlock[], joins: BlockJoin[], item: string, verseCounts: Record<number, number>, heads: CatenaParseReport['chapterHeadsInLemma']): CatenaBlock[] {
    let out = blocks;
    for (const j of joins) {
        if (j.item !== item) continue;
        const where = `${item} ${j.first.chapter}:${j.first.verseStart}-${j.first.verseEnd} into ${j.second.chapter}:${j.second.verseStart}-${j.second.verseEnd} (leaf ${j.leaf})`;
        const is = (b: CatenaBlock | undefined, r: BlockRange) => !!b && b.endChapter === undefined && b.chapter === r.chapter && b.verseStart === r.verseStart && b.verseEnd === r.verseEnd;
        const at = out.flatMap((b, i) => (is(b, j.first) ? [i] : []));
        if (at.length !== 1) throw new Error(`[catena] a join names a first block that was parsed ${at.length} times, not once: ${where}`);
        const a = out[at[0]], b = out[at[0] + 1];
        if (!a.lemma.trim() || allExcerpts(a).length || a.continuations.length) throw new Error(`[catena] a join takes a first block with a lemma and no chain of its own: ${where}`);
        if (a.verseEnd !== verseCounts[a.chapter]) throw new Error(`[catena] a join takes a first block that ends the chapter (verse ${verseCounts[a.chapter]}): ${where}`);
        if (!is(b, j.second)) throw new Error(`[catena] a join takes as its second block the next one in reading order, which is ${b ? `${b.chapter}:${b.verseStart}-${b.verseEnd}` : 'none'}: ${where}`);
        if (!b.lemma.trim()) throw new Error(`[catena] a join takes a second block with a lemma of its own: ${where}`);
        if (b.chapter !== a.chapter + 1 || b.verseStart !== 1) throw new Error(`[catena] a join takes a second block that begins at verse 1 of the next chapter: ${where}`);
        if (a.source.leafStart !== j.leaf || b.source.leafStart !== j.leaf) throw new Error(`[catena] a join takes two blocks that both begin on leaf ${j.leaf}, not ${a.source.leafStart} and ${b.source.leafStart}: ${where}`);
        if (!heads.some((h) => h.chapter === j.first.chapter && h.verse === j.first.verseStart && h.leaf === j.leaf)) throw new Error(`[catena] a join where the parser met no chapter head inside the lemma at ${j.first.chapter}:${j.first.verseStart} on leaf ${j.leaf}: ${where}`);
        // A "Verse N" heading inside the passage would not say which chapter it means
        if (allExcerpts(b).some((e) => e.verse !== undefined)) throw new Error(`[catena] a join takes a chain with no verse marker in it: ${where}`);
        const source = { item: b.source.item, leafStart: a.source.leafStart, leafEnd: b.source.leafEnd, ...(a.source.pageStart !== undefined ? { pageStart: a.source.pageStart } : {}), ...(b.source.pageEnd !== undefined ? { pageEnd: b.source.pageEnd } : {}) };
        const joined: CatenaBlock = { chapter: a.chapter, verseStart: a.verseStart, verseEnd: b.verseEnd, endChapter: b.chapter, lemma: `${a.lemma} ${b.lemma}`, excerpts: b.excerpts, continuations: b.continuations, source };
        out = [...out.slice(0, at[0]), joined, ...out.slice(at[0] + 2)];
    }
    return out;
}

/**
 * A passage whose chain comments on verses its lemma does not print
 * (issue #546): the edition quotes Matthew 5:14 alone, and the chain under
 * it goes on to 5:15 and 5:16 with no lemma of their own. The record, read
 * from the page images, widens the block's range to the verses it answers
 * for in navigation. The lemma and the chain are left exactly as printed,
 * and the entry keeps the printed verses as its lemma range. It is refused
 * unless it finds exactly the block it names with the lemma it quotes, and
 * every verse it adds is one no other block covers.
 */
export type NavigationRange = { item: string; leaf: number; block: BlockRange; lemma: string; covers: { verseStart: number; verseEnd: number }; reviewer: string; reviewed: string; note: string };

export const NAVIGATION_FILE = path.resolve(import.meta.dirname, '..', '..', 'corrections', 'catena-aurea.navigation.json');

export const NAVIGATION_FIELDS: Fields<NavigationRange> = { item: true, leaf: true, block: BLOCK_RANGE_FIELDS, lemma: true, covers: { verseStart: true, verseEnd: true }, reviewer: true, reviewed: true, note: true };

/** Checked by the import against the chapters each scan part owns (navigationRangeProblems). */
export function loadNavigationRanges(file: string = NAVIGATION_FILE): NavigationRange[] {
    return loadRecords(file, () => []);
}

/** Apply every navigation range for `item`, after joins. `verseCounts` are the chapter lengths of the part's Gospel. */
export function applyNavigationRanges(blocks: CatenaBlock[], ranges: NavigationRange[], item: string, verseCounts: Record<number, number>): CatenaBlock[] {
    for (const n of ranges) {
        if (n.item !== item) continue;
        const where = `${item} ${n.block.chapter}:${n.block.verseStart}-${n.block.verseEnd} to cover ${n.covers.verseStart}-${n.covers.verseEnd} (leaf ${n.leaf})`;
        const found = blocks.filter((b) => b.endChapter === undefined && b.lemmaVerses === undefined && b.chapter === n.block.chapter && b.verseStart === n.block.verseStart && b.verseEnd === n.block.verseEnd);
        if (found.length !== 1) throw new Error(`[catena] a navigation range names a block that was parsed ${found.length} times, not once: ${where}`);
        const b = found[0];
        if (b.source.leafStart !== n.leaf) throw new Error(`[catena] a navigation range names a block that begins on leaf ${b.source.leafStart}, not ${n.leaf}: ${where}`);
        if (b.lemma !== n.lemma) throw new Error(`[catena] a navigation range quotes the lemma "${n.lemma}", but the block's lemma is "${b.lemma}": ${where}`);
        const { verseStart: from, verseEnd: to } = n.covers;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from > b.verseStart || to < b.verseEnd || (from === b.verseStart && to === b.verseEnd)) throw new Error(`[catena] a navigation range widens the block's own verses: ${where}`);
        if (from < 1 || to > (verseCounts[b.chapter] ?? 0)) throw new Error(`[catena] a navigation range runs outside chapter ${b.chapter}: ${where}`);
        const added = Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((v) => v < b.verseStart || v > b.verseEnd);
        const covers = (o: CatenaBlock, v: number) => (o.chapter === b.chapter && v >= o.verseStart && (o.endChapter !== undefined || v <= o.verseEnd)) || (o.endChapter === b.chapter && v <= o.verseEnd);
        const taken = added.filter((v) => blocks.some((o) => o !== b && covers(o, v)));
        if (taken.length) throw new Error(`[catena] a navigation range adds verse(s) ${taken.join(', ')}, which another block covers: ${where}`);
        b.lemmaVerses = [b.verseStart, b.verseEnd];
        b.verseStart = from;
        b.verseEnd = to;
    }
    return blocks;
}
