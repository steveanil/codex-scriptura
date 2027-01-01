import fs from 'node:fs';
import path from 'node:path';
import { recordImportRun } from '../core/import-runs.js';
import { countElements, markElements, removeElements, MARKER_BASE, MARKER_RE } from '../core/xml.js';
import { NoteCollector, parseNoteBody, settleOffsets, type DraftNote, type NoteTagRule } from '../core/notes.js';

/**
 * USFX (Unified Standard Format XML) importer.
 *
 * USFX structure:
 *   <book id="GEN"> ... <c id="1"/> ... <v id="1"/>...text...<ve/> ...
 *
 * Book IDs are USFM codes (GEN, EXO, etc.) which must be mapped to OSIS IDs.
 */

import { extractLemmas, findBook, normalizeStrongsToken, toOsisId, type RawVerse } from '@codex-scriptura/core';
import { dropForeignNumbers, type StrongsNumbering } from './strongs-numbering.js';

/** eBible USFX carries Strong's in s="H7225" alongside OSIS-style lemma="strong:H7225". */
const LEMMA_ATTRS = ['lemma', 's'] as const;

/**
 * USFX note elements whose CONTENT must be removed before text extraction:
 * <f> footnotes, <fe> endnotes, <x> cross-reference notes. Stripping only
 * the tags (as the generic pass does) would leak translator notes into
 * scripture text - e.g. WEB Gen 1:1 gained "The Hebrew word rendered
 * "God" is …" from its footnote.
 *
 * <d> (descriptive title) is deliberately NOT here. Psalm superscriptions
 * precede the verse marker in every eBible source, so they never enter a
 * verse slice; the one <d> that does sit inside a verse is the Habakkuk
 * 3:19 subscription, which printed ASV and KJV editions carry as verse
 * text. A Psalm title inside verse 1 would fail validation (issue #321,
 * psalm-title-text) rather than be silently dropped here.
 */
const NOTE_TAGS = ['f', 'fe', 'x'];

/**
 * USFX character-level wrapper tags whose content IS scripture text and
 * whose tags sit flush against punctuation in eBible sources - ASV alone
 * has 882 <add> tags directly followed by punctuation (<add>said she</add>,
 * God). Replacing these tags with a space detaches the punctuation
 * ("said she , God" - issue #175), so like <w> they are removed with NO
 * replacement. Structural tags (paragraphs, poetry lines, titles) still
 * become spaces via the generic pass.
 *
 * Note <wj> belongs here too: the <w> strip regex's \b does not match it,
 * so WEB's "</wj>?" produced " ?" before this list existed.
 *
 * Used by all three parallel text chains (regex chain in importUsfx,
 * extractWjRanges, extractTextAndAlignment) - they must stay in sync.
 */
const WRAPPER_TAGS = [
    'add', 'wj', 'nd', 'bdit', 'bd', 'it', 'sc', 'no', 'k', 'ord',
    'pn', 'qt', 'sig', 'sls', 'tl', 'bk', 'dc', 'em', 'ref',
];
const WRAPPER_RE = new RegExp(`</?(?:${WRAPPER_TAGS.join('|')})\\b[^>]*>`, 'g');
/** Tests the inside of a tag (between < and >), open or closing form. */
const WRAPPER_TAG_BODY_RE = new RegExp(`^/?(?:${WRAPPER_TAGS.join('|')})\\b`);

/**
 * Extract character offset ranges for <wj>...</wj> (words of Jesus) from
 * a raw XML verse slice. The offsets correspond to the final plain-text
 * produced by the same pipeline: strip tags → decode entities → collapse whitespace → trim.
 *
 * Returns an empty array when no <wj> tags are present.
 */
function extractWjRanges(rawSlice: string): number[][] {
    // Step 1: Replace all XML tags with spaces, but track which characters were inside <wj>
    // We build a parallel array: for each char in "tags-replaced" string, is it inside wj?
    const ranges: number[][] = [];
    let tagsReplaced = '';
    let inWjFlags: boolean[] = [];
    let inWj = false;
    let i = 0;

    while (i < rawSlice.length) {
        if (rawSlice.startsWith('<wj>', i) || rawSlice.startsWith('<wj ', i)) {
            // Opening wj tag - skip the tag itself
            const end = rawSlice.indexOf('>', i);
            if (end !== -1) {
                i = end + 1;
            } else {
                i += 4;
            }
            inWj = true;
        } else if (rawSlice.startsWith('</wj>', i)) {
            inWj = false;
            i += 5;
        } else if (rawSlice.startsWith('<w ', i) || rawSlice.startsWith('<w>', i) || rawSlice.startsWith('</w>', i)) {
            // <w> word wrappers are removed with NO replacement - must
            // mirror the main pipeline's `.replace(/<\/?w\b[^>]*>/g, '')`
            // exactly or wj offsets drift on sources with both markups.
            const end = rawSlice.indexOf('>', i);
            i = end !== -1 ? end + 1 : i + 1;
        } else if (rawSlice[i] === '<') {
            const end = rawSlice.indexOf('>', i);
            if (end !== -1) {
                // Wrapper tags: removed with NO replacement (mirrors the
                // main pipeline's WRAPPER_RE strip). Other tags: replace
                // with space (matching /<[^>]+>/g → ' ').
                if (!WRAPPER_TAG_BODY_RE.test(rawSlice.slice(i + 1, end))) {
                    tagsReplaced += ' ';
                    inWjFlags.push(inWj);
                }
                i = end + 1;
            } else {
                tagsReplaced += rawSlice[i];
                inWjFlags.push(inWj);
                i++;
            }
        } else {
            tagsReplaced += rawSlice[i];
            inWjFlags.push(inWj);
            i++;
        }
    }

    // Step 2: Decode entities - this can change string length.
    // We need to map from decoded positions back to wj flags.
    const entityStrs = ['&amp;', '&lt;', '&gt;', '&apos;', '&quot;'];
    const entityReplacements = ['&', '<', '>', "'", '"'];

    let decoded = '';
    let decodedWjFlags: boolean[] = [];
    let j = 0;
    while (j < tagsReplaced.length) {
        let matched = false;
        for (let e = 0; e < entityStrs.length; e++) {
            if (tagsReplaced.startsWith(entityStrs[e], j)) {
                decoded += entityReplacements[e];
                decodedWjFlags.push(inWjFlags[j]);
                j += entityStrs[e].length;
                matched = true;
                break;
            }
        }
        if (!matched) {
            decoded += tagsReplaced[j];
            decodedWjFlags.push(inWjFlags[j]);
            j++;
        }
    }

    // Step 3: Collapse whitespace and trim - matching .replace(/\s+/g, ' ').trim()
    let final = '';
    let finalWjFlags: boolean[] = [];
    let prevSpace = true; // start true to trim leading whitespace
    for (let k = 0; k < decoded.length; k++) {
        if (/\s/.test(decoded[k])) {
            if (!prevSpace) {
                final += ' ';
                finalWjFlags.push(decodedWjFlags[k]);
                prevSpace = true;
            }
        } else {
            final += decoded[k];
            finalWjFlags.push(decodedWjFlags[k]);
            prevSpace = false;
        }
    }
    // Trim trailing space
    if (final.endsWith(' ')) {
        final = final.slice(0, -1);
        finalWjFlags.pop();
    }

    // Step 4: Extract contiguous wj ranges from the flags
    let wjStart = -1;
    for (let k = 0; k <= finalWjFlags.length; k++) {
        const isWj = k < finalWjFlags.length && finalWjFlags[k];
        if (isWj && wjStart === -1) {
            wjStart = k;
        } else if (!isWj && wjStart !== -1) {
            ranges.push([wjStart, k]);
            wjStart = -1;
        }
    }

    return ranges;
}

/** [start, end, space-separated Strong's IDs] - char range of the final verse text. */
type AlignSpan = [number, number, string];

const ENTITIES: Array<[string, string]> = [
    ['&amp;', '&'], ['&lt;', '<'], ['&gt;', '>'], ['&apos;', "'"], ['&quot;', '"'],
];

/**
 * Single-pass walk of a raw USFX verse slice producing the final plain text
 * AND word-alignment spans: which [start, end) ranges of that text came from
 * which <w s="…"> (or lemma="…") element.
 *
 * Mirrors the regex text chain in importUsfx exactly (<w> and WRAPPER_TAGS
 * stripped with no replacement, all other tags become spaces, entities decoded, whitespace
 * collapsed, trimmed). The caller verifies the walk's text against the regex
 * chain's and drops alignment on any drift, so a walk bug can only lose
 * alignment, never corrupt text or misattach a Strong's number.
 */
function extractTextAndAlignment(rawSlice: string, withMarkers = false): { text: string; align: AlignSpan[]; marks: Map<number, number> } {
    let out = '';
    const lem: string[] = [];
    const wStack: string[] = [];
    const markIds: number[] = [];
    const markPositions: number[] = [];

    const push = (ch: string) => {
        out += ch;
        lem.push(wStack.length > 0 ? wStack[wStack.length - 1] : '');
    };

    let i = 0;
    while (i < rawSlice.length) {
        if (rawSlice[i] === '<') {
            const end = rawSlice.indexOf('>', i);
            if (end === -1) { push(rawSlice[i]); i++; continue; }
            const tag = rawSlice.slice(i + 1, end);
            const selfClosing = tag.endsWith('/');
            if (/^w\b/.test(tag)) {
                if (!selfClosing) {
                    const attr = /\b(?:lemma|s)="([^"]*)"/.exec(tag);
                    const tokens = (attr?.[1] ?? '').split(/\s+/)
                        .map(normalizeStrongsToken)
                        .filter((t): t is string => t !== null);
                    wStack.push(tokens.join(' '));
                }
            } else if (/^\/w\s*$/.test(tag)) {
                wStack.pop();
            } else if (WRAPPER_TAG_BODY_RE.test(tag)) {
                // wrapper tags removed with no replacement (mirrors WRAPPER_RE)
            } else {
                // all other tags become a space (mirrors /<[^>]+>/g → ' ')
                out += ' ';
                lem.push(wStack.length > 0 ? wStack[wStack.length - 1] : '');
            }
            i = end + 1;
        } else if (withMarkers && rawSlice.charCodeAt(i) >= MARKER_BASE && rawSlice.charCodeAt(i) <= 0xf8ff) {
            // A removed note's marker (markElements): zero width, position recorded.
            markIds.push(rawSlice.charCodeAt(i) - MARKER_BASE);
            markPositions.push(out.length);
            i++;
        } else {
            let matched = false;
            for (const [entity, replacement] of ENTITIES) {
                if (rawSlice.startsWith(entity, i)) {
                    push(replacement);
                    i += entity.length;
                    matched = true;
                    break;
                }
            }
            if (!matched) { push(rawSlice[i]); i++; }
        }
    }

    // Collapse whitespace and trim, carrying the parallel lemma flags.
    let text = '';
    const flags: string[] = [];
    let prevSpace = true;
    for (let k = 0; k < out.length; k++) {
        if (/\s/.test(out[k])) {
            if (!prevSpace) { text += ' '; flags.push(lem[k]); prevSpace = true; }
        } else {
            text += out[k];
            flags.push(lem[k]);
            prevSpace = false;
        }
    }
    if (text.endsWith(' ')) { text = text.slice(0, -1); flags.pop(); }

    // Contiguous runs of the same lemma value become spans; spaces at run
    // edges are shaved off so surfaces slice cleanly.
    const align: AlignSpan[] = [];
    let runStart = -1;
    let runLem = '';
    const pushRun = (endExclusive: number) => {
        let s = runStart, e = endExclusive;
        while (s < e && text[s] === ' ') s++;
        while (e > s && text[e - 1] === ' ') e--;
        if (e > s) align.push([s, e, runLem]);
    };
    for (let k = 0; k <= flags.length; k++) {
        const f = k < flags.length ? flags[k] : '';
        if (f !== runLem) {
            if (runLem) pushRun(k);
            runStart = k;
            runLem = f;
        }
    }

    const offsets = settleOffsets(out, text, markPositions);
    return { text, align, marks: new Map(markIds.map((id, k) => [id, offsets[k]])) };
}

/**
 * How USFX note content becomes runs. <fr>/<xo> repeat the verse's own
 * reference; <fq> quotes the annotated words; <fqa> gives an alternative
 * rendering. Everything else (<ft>, <xt>, and WEB's 47 <fl> labels, which
 * in Greek Esther tag words like "Greek" and "Hebrew" inside the note's
 * sentence) reads as plain text.
 */
function usfxNoteRule(name: string, attrs: string): NoteTagRule {
    switch (name) {
        case 'fr':
        case 'xo':
            return 'drop';
        case 'fq':
            return 'catch';
        case 'fqa':
            return 'alt';
        case 'ref':
            return { ref: usfxTarget(/\btgt="([^"]*)"/.exec(attrs)?.[1] ?? '') };
        default:
            return 'plain';
    }
}

/** A <ref tgt="EXO.30.12"> target as a canonical OSIS verse id, or undefined when it names no real book, chapter and verse. */
function usfxTarget(tgt: string): string | undefined {
    const m = /^([1-4A-Z][A-Z0-9]{2})\.(\d+)\.(\d+)$/.exec(tgt);
    if (!m) return undefined;
    const book = findBook(USFM_TO_OSIS[m[1]] ?? '');
    const chapter = parseInt(m[2], 10);
    const verse = parseInt(m[3], 10);
    if (!book || book.osisId !== USFM_TO_OSIS[m[1]] || chapter < 1 || chapter > book.chapters || verse < 1) return undefined;
    return toOsisId({ book: book.osisId, chapter, verse });
}

// USFM → OSIS book ID mapping
/** USFM book codes to OSIS ids. Every target must exist in core BOOKS, or the client cannot reach the book (issue #177). */
export const USFM_TO_OSIS: Record<string, string> = {
    GEN: 'Gen', EXO: 'Exod', LEV: 'Lev', NUM: 'Num', DEU: 'Deut',
    JOS: 'Josh', JDG: 'Judg', RUT: 'Ruth',
    '1SA': '1Sam', '2SA': '2Sam', '1KI': '1Kgs', '2KI': '2Kgs',
    '1CH': '1Chr', '2CH': '2Chr', EZR: 'Ezra', NEH: 'Neh', EST: 'Esth',
    JOB: 'Job', PSA: 'Ps', PRO: 'Prov', ECC: 'Eccl', SNG: 'Song',
    ISA: 'Isa', JER: 'Jer', LAM: 'Lam', EZK: 'Ezek', DAN: 'Dan',
    HOS: 'Hos', JOL: 'Joel', AMO: 'Amos', OBA: 'Obad', JON: 'Jonah',
    MIC: 'Mic', NAM: 'Nah', HAB: 'Hab', ZEP: 'Zeph', HAG: 'Hag',
    ZEC: 'Zech', MAL: 'Mal',
    // Apocrypha
    TOB: 'Tob', JDT: 'Jdt', ESG: 'AddEsth', WIS: 'Wis', SIR: 'Sir',
    BAR: 'Bar', LJE: 'EpJer', S3Y: 'PrAzar', SUS: 'Sus', BEL: 'Bel',
    '1MA': '1Macc', '2MA': '2Macc', '1ES': '1Esd', MAN: 'PrMan',
    PS2: 'AddPs', '3MA': '3Macc', '4MA': '4Macc',
    // NT
    MAT: 'Matt', MRK: 'Mark', LUK: 'Luke', JHN: 'John', ACT: 'Acts',
    ROM: 'Rom', '1CO': '1Cor', '2CO': '2Cor', GAL: 'Gal', EPH: 'Eph',
    PHP: 'Phil', COL: 'Col', '1TH': '1Thess', '2TH': '2Thess',
    '1TI': '1Tim', '2TI': '2Tim', TIT: 'Titus', PHM: 'Phlm',
    HEB: 'Heb', JAS: 'Jas', '1PE': '1Pet', '2PE': '2Pet',
    '1JN': '1John', '2JN': '2John', '3JN': '3John', JUD: 'Jude',
    REV: 'Rev',
};

// Books to skip (front/back matter)
const SKIP_BOOKS = new Set(['FRT', 'INT', 'BAK', 'OTH', 'XXA', 'XXB', 'XXC', 'XXD', 'XXE', 'XXF', 'XXG']);

export function importUsfx(
    xmlPath: string,
    translationId: string,
    outputPath: string,
    { notes: importNotes = true, strongs: importStrongs = true, numbering }: { notes?: boolean; strongs?: boolean; numbering?: StrongsNumbering } = {},
): void {
    const xml = fs.readFileSync(xmlPath, 'utf-8');
    const verses: RawVerse[] = [];
    let alignMismatches = 0;
    const notes = new NoteCollector<RawVerse>();
    if (importNotes) notes.stats.source = countElements(xml, NOTE_TAGS);
    let notesInVerses = 0;

    // State machine: track current book and chapter as we scan
    let currentBook = '';
    let currentOsisBook = '';
    let currentChapter = 0;

    // Regex to find structural markers: <book id="...">, <c id="...">, <v id="..."/>, <ve/>
    // <v id> may be a single verse ("15"), a bridge ("15-16") - bridged
    // entries carry the combined text under the first verse number - or a
    // lettered segment ("15a"); segments of the same verse are merged into
    // one record below.
    const tokenRe = /<book\s+id="([^"]+)"|<c\s+id="(\d+)"|<v\s+id="(\d+)[a-zA-Z]?(?:-(\d+)[a-zA-Z]?)?"[^/]*\/>|<ve\s*\/>/g;

    let verseStart = -1;
    let verseNum = 0;
    let verseEndNum: number | undefined;

    let tok: RegExpExecArray | null;
    while ((tok = tokenRe.exec(xml)) !== null) {
        if (tok[1] !== undefined) {
            // <book id="...">
            currentBook = tok[1];
            currentOsisBook = USFM_TO_OSIS[currentBook] ?? '';
            currentChapter = 0;
            verseStart = -1;
        } else if (tok[2] !== undefined) {
            // <c id="N">
            currentChapter = parseInt(tok[2], 10);
            verseStart = -1;
        } else if (tok[3] !== undefined) {
            // <v id="N"/> or <v id="N-M"/> - verse start
            verseNum = parseInt(tok[3], 10);
            verseEndNum = tok[4] !== undefined ? parseInt(tok[4], 10) : undefined;
            if (verseEndNum !== undefined && verseEndNum <= verseNum) verseEndNum = undefined;
            verseStart = tok.index + tok[0].length;
        } else if (verseStart !== -1 && tok[0].startsWith('<ve')) {
            // <ve/> - verse end
            if (SKIP_BOOKS.has(currentBook) || !currentOsisBook || currentChapter === 0) {
                if (importNotes) notes.stats.inSkippedBooks += countElements(xml.slice(verseStart, tok.index), NOTE_TAGS);
                verseStart = -1;
                continue;
            }

            // Remove note elements (with their content) FIRST so footnote
            // text never reaches lemma extraction, wj offsets, or verse text.
            const sourceSlice = xml.slice(verseStart, tok.index);
            const rawSlice = removeElements(sourceSlice, NOTE_TAGS);

            // Extract lemma identifiers BEFORE stripping tags. Without them no alignment is built either.
            const lemmas = importStrongs ? extractLemmas(rawSlice, LEMMA_ATTRS) : '';

            // Extract words-of-Jesus ranges BEFORE stripping tags.
            const wjRanges = extractWjRanges(rawSlice);

            // Strip tags, decode entities. <w> word wrappers and the
            // character-level WRAPPER_TAGS are removed with no replacement:
            // the source has real spaces between words, and replacing them
            // with a space would detach punctuation ("earth ." instead of
            // "earth.", "said she , God" instead of "said she, God").
            // Remaining structural tags become a space as before.
            const text = rawSlice
                .replace(/<\/?w\b[^>]*>/g, '')
                .replace(WRAPPER_RE, '')
                .replace(/<[^>]+>/g, ' ')
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&apos;/g, "'")
                .replace(/&quot;/g, '"')
                .replace(/\s+/g, ' ')
                .trim();

            const verseNotes = importNotes ? locateNotes(sourceSlice, rawSlice, text) : [];
            notesInVerses += verseNotes.length;
            if (verseNotes.length > 0 && verseNotes[0].at === -1) {
                notes.stats.offsetFallbacks++;
                for (const n of verseNotes) n.at = text.length;
            }

            if (!text && verseNotes.length > 0) {
                // A verse with nothing but a note (ASV's omitted verses:
                // "Many authorities insert v. 21") hangs it on the end of
                // the verse before it.
                const prev = verses[verses.length - 1];
                if (prev && prev.book === currentOsisBook && prev.chapter === currentChapter) {
                    // A later empty segment of the same verse (15b after 15a) is not an omitted verse
                    const omitted = verseNum > (prev.verseEnd ?? prev.verse) ? verseNum : undefined;
                    for (const n of verseNotes) {
                        n.at = prev.text.length;
                        if (omitted !== undefined) n.verse = omitted;
                    }
                    notes.add(prev, verseNotes);
                    notes.stats.attachedToPrevious += verseNotes.length;
                } else {
                    notes.stats.droppedNoPrevious += verseNotes.length;
                }
            }

            if (text) {
                // Word-alignment spans from the mirror walk, verified against
                // the regex chain's text. On drift the alignment is dropped
                // (verse-level lemmas above are unaffected).
                let alignSpans: AlignSpan[] = [];
                if (lemmas) {
                    const walked = extractTextAndAlignment(rawSlice);
                    if (walked.text === text) {
                        alignSpans = walked.align;
                    } else {
                        alignMismatches++;
                    }
                }

                const osisId = `${currentOsisBook}.${currentChapter}.${verseNum}`;
                const prev = verses[verses.length - 1];
                if (prev && prev.osisId === osisId) {
                    // Lettered segments (<v id="15a"/>, <v id="15b"/>) share a
                    // verse number: append to the existing record instead of
                    // emitting a duplicate.
                    const offset = prev.text.length + 1;
                    prev.text += ' ' + text;
                    if (lemmas) {
                        prev.lemmas = prev.lemmas
                            ? Array.from(new Set(`${prev.lemmas} ${lemmas}`.split(' '))).join(' ')
                            : lemmas;
                    }
                    if (alignSpans.length > 0) {
                        const merged: AlignSpan[] = prev.align ? JSON.parse(prev.align) : [];
                        for (const [s, e, l] of alignSpans) merged.push([s + offset, e + offset, l]);
                        prev.align = JSON.stringify(merged);
                    }
                    if (wjRanges.length > 0) {
                        const merged: number[][] = prev.wj ? JSON.parse(prev.wj) : [];
                        for (const [s, e] of wjRanges) merged.push([s + offset, e + offset]);
                        prev.wj = JSON.stringify(merged);
                    }
                    if (verseEndNum !== undefined) {
                        prev.verseEnd = Math.max(prev.verseEnd ?? verseNum, verseEndNum);
                    }
                    for (const n of verseNotes) n.at += offset;
                    notes.add(prev, verseNotes);
                } else {
                    verses.push({
                        translation: translationId,
                        book: currentOsisBook,
                        chapter: currentChapter,
                        verse: verseNum,
                        ...(verseEndNum !== undefined ? { verseEnd: verseEndNum } : {}),
                        osisId,
                        text,
                        ...(lemmas ? { lemmas } : {}),
                        ...(alignSpans.length > 0 ? { align: JSON.stringify(alignSpans) } : {}),
                        ...(wjRanges.length > 0 ? { wj: JSON.stringify(wjRanges) } : {}),
                    });
                    notes.add(verses[verses.length - 1], verseNotes);
                }
            }

            verseStart = -1;
        }
    }

    if (alignMismatches > 0) {
        console.warn(`[${translationId}] Alignment walk diverged from text chain in ${alignMismatches} verses - alignment dropped there (lemmas kept).`);
    }
    if (numbering) {
        const { emptied, trimmed } = dropForeignNumbers(verses, numbering.foreign);
        console.log(`[${translationId}] Strong's numbers of another verse: dropped from ${emptied} verses, those of a Psalm title from ${trimmed} more`);
    }
    if (importNotes) {
        notes.stats.outsideVerse = notes.stats.source - notesInVerses;
        notes.finish(verses);
        console.log(notes.report(translationId));
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(verses), 'utf-8');
    recordImportRun(path.join(path.dirname(outputPath), '_metadata'), {
        sourceIds: [`${translationId.toLowerCase()}-text`, ...(numbering ? [numbering.sourceId] : [])],
        inputFiles: [xmlPath, ...(numbering?.inputFiles ?? [])],
        stats: { created: verses.length, updated: 0, skipped: 0, conflicts: 0 },
    });
    console.log(`[${translationId}] Imported ${verses.length} verses to ${outputPath}`);

    if (verses.length > 0) {
        const first = verses[0];
        console.log(`  First: ${first.osisId} - "${first.text.slice(0, 60)}…"`);
        const last = verses[verses.length - 1];
        console.log(`  Last:  ${last.osisId} - "${last.text.slice(0, 60)}…"`);
    }
}

/**
 * The notes of one verse slice with their offsets into `text`. Offsets
 * come from the mirror walk over a copy of the slice in which every
 * removed note left a marker; they are trusted only when that copy, minus
 * its markers, is the exact slice the text chain used AND the walk
 * rebuilds the chain's text. Otherwise every note gets at = -1 and the
 * caller puts them at the end of the verse.
 */
function locateNotes(sourceSlice: string, rawSlice: string, text: string): DraftNote[] {
    const { marked, removed } = markElements(sourceSlice, NOTE_TAGS);
    if (removed.length === 0) return [];
    const walked = marked.replace(MARKER_RE, '') === rawSlice ? extractTextAndAlignment(marked, true) : undefined;
    const trusted = walked !== undefined && walked.text === text && walked.marks.size === removed.length;
    return removed.map((el, i) => ({
        at: trusted ? walked.marks.get(i)! : -1,
        ...(/^<x[\s>]/.test(el) ? { kind: 'xref' as const } : {}),
        runs: parseNoteBody(el, usfxNoteRule),
    }));
}
