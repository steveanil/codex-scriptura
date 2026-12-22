/**
 * Commentary content (issue #83): Codex Commentary Markdown v1.
 *
 * A deliberately tiny, portable rich-text subset. Importers (#85) convert
 * upstream HTML or plain text into it, so an HTML source is made safe by
 * conversion rather than by preserving sanitized markup; the renderer
 * builds DOM from the tokens this parser returns and never interprets the
 * text as HTML. Anything outside the grammar is literal text, never an
 * error and never markup, so arbitrary content can only ever produce the
 * six node kinds below.
 *
 * Grammar
 *   blocks     separated by one or more blank lines
 *   heading    a single line starting with "## "
 *   quote      every line of the block starts with ">"
 *   paragraph  anything else; a single newline inside it is a line break
 *   **strong** *emphasis*  [text](https://...)   links are http(s) only
 *   \          escapes the next character among \ * [ ] ( ) > #
 *
 * No raw HTML, images, tables, code, lists or nesting of links.
 */

import type { CommentaryEntry, CommentaryExcerptMeta, CommentarySourceLocator, RawCommentaryEntry } from './types.js';
import { BOOKS } from './books.js';
import { compareCanonical, parseOsisId } from './refs.js';

/** The payload format a commentary dataset declares (DatasetManifestEntry.contentFormat). */
export const COMMENTARY_CONTENT_FORMAT = 'codex-commentary-markdown/1';

export type CommentaryInline =
    | { type: 'text'; text: string }
    | { type: 'strong'; children: CommentaryInline[] }
    | { type: 'em'; children: CommentaryInline[] }
    | { type: 'link'; href: string; children: CommentaryInline[] }
    | { type: 'break' };

export type CommentaryBlock =
    | { type: 'paragraph'; children: CommentaryInline[] }
    | { type: 'quote'; children: CommentaryInline[] }
    | { type: 'heading'; children: CommentaryInline[] };

const ESCAPABLE = new Set(['\\', '*', '[', ']', '(', ')', '>', '#']);
const LINK_HREF = /^https?:\/\/[^\s)]+$/i;

/** Index of `delim` at or after `from`, skipping escaped characters; -1 when absent. A lone `*` never matches half of a `**`. */
function findClose(s: string, from: number, delim: '*' | '**'): number {
    let escaped = -1;
    for (let i = from; i < s.length; i++) {
        if (s[i] === '\\') { escaped = ++i; continue; }
        if (!s.startsWith(delim, i)) continue;
        // An escaped asterisk before the marker is text, not the first half of a "**" (issue #500)
        if (delim === '*' && (s[i + 1] === '*' || (s[i - 1] === '*' && escaped !== i - 1))) continue;
        // "***" closes an inner *em* first, then the **strong** around it
        if (delim === '**' && s[i + 2] === '*') return i + 1;
        return i;
    }
    return -1;
}

/** `[text](href)` at `at`, or null when it is not a well-formed http(s) link; a failed match leaves the text literal. */
function matchLink(s: string, at: number): { text: string; href: string; end: number } | null {
    let i = at + 1;
    for (; i < s.length; i++) {
        if (s[i] === '\\') { i++; continue; }
        if (s[i] === '[' || s[i] === '\n') return null;
        if (s[i] === ']') break;
    }
    if (i >= s.length || s[i + 1] !== '(') return null;
    const text = s.slice(at + 1, i);
    const close = s.indexOf(')', i + 2);
    if (close < 0 || text.trim() === '') return null;
    const href = s.slice(i + 2, close).trim();
    if (!LINK_HREF.test(href)) return null;
    return { text, href, end: close + 1 };
}

function parseInline(s: string, allowLinks = true): CommentaryInline[] {
    const out: CommentaryInline[] = [];
    let text = '';
    const flush = () => { if (text) { out.push({ type: 'text', text }); text = ''; } };

    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (c === '\\' && i + 1 < s.length && ESCAPABLE.has(s[i + 1])) { text += s[i + 1]; i += 2; continue; }
        if (c === '\n') { flush(); out.push({ type: 'break' }); i++; continue; }
        if (s.startsWith('**', i)) {
            const end = findClose(s, i + 2, '**');
            if (end > i + 2) { flush(); out.push({ type: 'strong', children: parseInline(s.slice(i + 2, end), allowLinks) }); i = end + 2; continue; }
        }
        if (c === '*') {
            const end = findClose(s, i + 1, '*');
            if (end > i + 1 && s[i + 1] !== ' ' && s[end - 1] !== ' ') { flush(); out.push({ type: 'em', children: parseInline(s.slice(i + 1, end), allowLinks) }); i = end + 1; continue; }
        }
        if (c === '[' && allowLinks) {
            const link = matchLink(s, i);
            if (link) { flush(); out.push({ type: 'link', href: link.href, children: parseInline(link.text, false) }); i = link.end; continue; }
        }
        text += c;
        i++;
    }
    flush();
    return out;
}

/** The text of each block as the grammar divides the content, with what kind of block it is. */
function blockTexts(content: string): { type: CommentaryBlock['type']; text: string }[] {
    const out: { type: CommentaryBlock['type']; text: string }[] = [];
    for (const raw of content.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/)) {
        const lines = raw.split('\n').filter((l, idx, all) => l.trim() !== '' || (idx > 0 && idx < all.length - 1));
        if (lines.length === 0) continue;
        if (lines.length === 1 && lines[0].startsWith('## ')) out.push({ type: 'heading', text: lines[0].slice(3).trim() });
        else if (lines.every((l) => l.startsWith('>'))) out.push({ type: 'quote', text: lines.map((l) => l.replace(/^> ?/, '')).join('\n').trim() });
        else out.push({ type: 'paragraph', text: lines.join('\n').trim() });
    }
    return out;
}

/** Parse content into blocks. Never throws: unsupported syntax is literal text. Empty or whitespace input gives no blocks. */
export function parseCommentaryMarkdown(content: string): CommentaryBlock[] {
    return blockTexts(content).map((b) => ({ type: b.type, children: parseInline(b.text) }));
}

/** The plain text of an entry's lemma: its first block when that block is a quote, else null. */
export function commentaryLemma(content: string): string | null {
    const first = parseCommentaryMarkdown(content)[0];
    if (first?.type !== 'quote') return null;
    const plain = (nodes: CommentaryInline[]): string => nodes.map((n) => (n.type === 'text' ? n.text : n.type === 'break' ? ' ' : plain(n.children))).join('');
    return plain(first.children).replace(/\s+/g, ' ').trim();
}

// cyrb53: a 53-bit string hash, the same in the pipeline and the browser with no async crypto
function hash53(text: string): string {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * A key for each block of the content, in the order parseCommentaryMarkdown
 * returns them: a hash of the block's own text, with "~2", "~3" on a text
 * the entry repeats. Per-excerpt records (CommentaryExcerptMeta) name
 * their excerpt by this key, so a record made for one text never attaches
 * to another: when the text changes, the key no longer matches anything.
 */
export function commentaryBlockKeys(content: string): string[] {
    const seen = new Map<string, number>();
    return blockTexts(content).map((b) => {
        const h = hash53(`${b.type}\n${b.text}`);
        const n = (seen.get(h) ?? 0) + 1;
        seen.set(h, n);
        return n === 1 ? h : `${h}~${n}`;
    });
}

/**
 * Every chapter id a verse range touches, in canonical order: the chapters
 * between the endpoints within a book, and across books via the canon's
 * chapter counts. Both refs must be strict OSIS ids of known books with
 * start no later than end; validate first with commentaryEntryProblem.
 */
export function chaptersCovered(startRef: string, endRef: string): string[] {
    const start = parseOsisId(startRef)!;
    const end = parseOsisId(endRef)!;
    const from = BOOKS.findIndex((b) => b.osisId === start.book);
    const to = BOOKS.findIndex((b) => b.osisId === end.book);
    const chapters: string[] = [];
    for (let bi = from; bi <= to; bi++) {
        const book = BOOKS[bi];
        const first = bi === from ? start.chapter : 1;
        const last = bi === to ? end.chapter : book.chapters;
        for (let c = first; c <= last; c++) chapters.push(`${book.osisId}.${c}`);
    }
    return chapters;
}

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Why one ref of an entry is not a strict OSIS verse id of a known book, chapter and verse, or null. */
function verseRefProblem(id: unknown, key: string, ref: unknown): string | null {
    if (!nonEmptyString(ref)) return `${id}: missing ${key}`;
    const parsed = parseOsisId(ref);
    if (!parsed) return `${id}: ${key} "${ref}" is not a strict OSIS verse id`;
    const book = BOOKS.find((b) => b.osisId === parsed.book);
    if (!book) return `${id}: ${key} "${ref}" does not name a book by its OSIS id`;
    if (parsed.chapter < 1 || parsed.chapter > book.chapters) return `${id}: ${key} "${ref}" names a chapter ${book.osisId} does not have (1 to ${book.chapters})`;
    if (parsed.verse < 1) return `${id}: ${key} "${ref}" names verse 0`;
    return null;
}

/**
 * Why a wire record is not a valid commentary entry, or null when it is.
 * Refs must be strict OSIS verse ids naming a book by its exact OSIS id
 * (not a name or abbreviation, which the user-facing lookup accepts) with
 * a chapter the book has, the start no later than the end, and the content
 * must parse to at least one block. Verse maxima vary by text, so they are
 * checked against the source at import (#85), not here.
 */
export function commentaryEntryProblem(value: unknown): string | null {
    const r = value as Partial<RawCommentaryEntry> | null;
    if (!r || typeof r !== 'object') return 'not an object';
    if (!nonEmptyString(r.id)) return 'missing id';
    for (const key of ['startRef', 'endRef'] as const) {
        const problem = verseRefProblem(r.id, key, r[key]);
        if (problem) return problem;
    }
    if (compareCanonical(parseOsisId(r.startRef!)!, parseOsisId(r.endRef!)!) > 0) return `${r.id}: startRef ${r.startRef} is after endRef ${r.endRef}`;
    if (r.lemmaRange !== undefined) {
        const l = r.lemmaRange as Partial<NonNullable<RawCommentaryEntry['lemmaRange']>> | null;
        const from = l && typeof l === 'object' && nonEmptyString(l.startRef) ? parseOsisId(l.startRef) : null;
        const to = l && typeof l === 'object' && nonEmptyString(l.endRef) ? parseOsisId(l.endRef) : null;
        if (!from || !to) return `${r.id}: lemmaRange must hold two strict OSIS verse ids`;
        for (const key of ['startRef', 'endRef'] as const) {
            const problem = verseRefProblem(r.id, `lemmaRange.${key}`, l![key]);
            if (problem) return problem;
        }
        // Compared as verses, so a spelling of the entry's own range ("Matt.4.025") is the range
        const start = parseOsisId(r.startRef!)!, end = parseOsisId(r.endRef!)!;
        if (compareCanonical(from, to) > 0) return `${r.id}: lemmaRange starts after it ends`;
        if (compareCanonical(from, start) < 0 || compareCanonical(to, end) > 0) return `${r.id}: lemmaRange runs outside the entry's range`;
        if (compareCanonical(from, start) === 0 && compareCanonical(to, end) === 0) return `${r.id}: lemmaRange is present only where it differs from the entry's range`;
    }
    if (r.heading !== undefined && !nonEmptyString(r.heading)) return `${r.id}: heading must be non-empty text when present`;
    if (!nonEmptyString(r.content)) return `${r.id}: empty content`;
    if (parseCommentaryMarkdown(r.content).length === 0) return `${r.id}: content has no blocks`;
    if (r.source !== undefined) {
        const s = r.source;
        if (!s || typeof s !== 'object' || !nonEmptyString(s.item)) return `${r.id}: source must name its scan item`;
        if (!Number.isInteger(s.leafStart) || !Number.isInteger(s.leafEnd) || s.leafStart < 0 || s.leafEnd < s.leafStart) return `${r.id}: source leaves must be a non-negative ordered range`;
        if ((s.pageStart !== undefined && !nonEmptyString(s.pageStart)) || (s.pageEnd !== undefined && !nonEmptyString(s.pageEnd))) return `${r.id}: source pages must be non-empty when present`;
    }
    if (r.excerpts !== undefined) {
        if (!Array.isArray(r.excerpts)) return `${r.id}: excerpts must be a list`;
        const keys = commentaryBlockKeys(r.content);
        const named = new Set<string>();
        for (const x of r.excerpts as Partial<CommentaryExcerptMeta>[]) {
            if (!x || typeof x !== 'object' || !nonEmptyString(x.key)) return `${r.id}: an excerpt record names no excerpt`;
            if (!keys.includes(x.key)) return `${r.id}: excerpt record ${x.key} matches no block of the content`;
            if (named.has(x.key)) return `${r.id}: two excerpt records name ${x.key}`;
            named.add(x.key);
            if (!Number.isInteger(x.leaf) || x.leaf! < 0) return `${r.id}: excerpt record ${x.key} names no leaf`;
            if (x.citation !== undefined && !['checked', 'unverified', 'unresolved'].includes(x.citation)) return `${r.id}: excerpt record ${x.key} has an unknown citation status`;
            if (x.reviewer !== undefined && x.reviewer !== 'ai' && x.reviewer !== 'human') return `${r.id}: excerpt record ${x.key} has an unknown reviewer`;
            if (x.citation === 'checked' && !x.reviewer) return `${r.id}: excerpt record ${x.key} is checked and names no reviewer`;
            if (x.citation === 'unresolved' && !nonEmptyString(x.question)) return `${r.id}: excerpt record ${x.key} is unresolved and states no question`;
            if (x.text !== undefined && x.text !== 'possibly-incomplete') return `${r.id}: excerpt record ${x.key} has an unknown text status`;
            if (x.text !== undefined && !nonEmptyString(x.question)) return `${r.id}: excerpt record ${x.key} is marked possibly incomplete and states no question`;
            if (x.leafEnd !== undefined && (!Number.isInteger(x.leafEnd) || x.leafEnd < x.leaf!)) return `${r.id}: excerpt record ${x.key} ends on a leaf before it begins`;
            if (x.question !== undefined && x.citation === 'checked') return `${r.id}: excerpt record ${x.key} is checked while a question stands against it`;
        }
    }
    return null;
}

/** The scanned page a locator's first leaf lives on, as an Internet Archive reader URL. */
export function sourceLocatorUrl(source: CommentarySourceLocator): string {
    return `https://archive.org/details/${source.item}/page/n${source.leafStart}`;
}

/** The stored record for a wire entry of `resourceId`; throws the problem for an invalid one so a bad deploy never seeds. */
export function toCommentaryEntry(raw: RawCommentaryEntry, resourceId: string): CommentaryEntry {
    const problem = commentaryEntryProblem(raw);
    if (problem) throw new Error(`Invalid commentary entry: ${problem}`);
    return {
        id: raw.id,
        resourceId,
        startRef: raw.startRef,
        endRef: raw.endRef,
        ...(raw.lemmaRange ? { lemmaRange: raw.lemmaRange } : {}),
        ...(raw.heading ? { heading: raw.heading } : {}),
        content: raw.content,
        ...(raw.source ? { source: raw.source } : {}),
        ...(raw.excerpts ? { excerpts: raw.excerpts } : {}),
        chapters: chaptersCovered(raw.startRef, raw.endRef),
    };
}
