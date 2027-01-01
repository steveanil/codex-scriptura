/**
 * Match highlighting for search result cards. The cards render through
 * {@html}, so verse text must be HTML-escaped: matches run against the
 * ORIGINAL text (escaping first would let query words match inside
 * entities like &amp;), then each segment is escaped as the marked-up
 * string is assembled.
 */

import { escapeHtml } from '@codex-scriptura/core';
import { STOP_WORDS } from './config';

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Word Study: wrap these ranges of the text in <mark>, escaping everything. They come in order and do not overlap. */
export function markRanges(text: string, ranges: [start: number, end: number][]): string {
    let out = '';
    let last = 0;
    for (const [start, end] of ranges) {
        out += escapeHtml(text.slice(last, start)) + `<mark>${escapeHtml(text.slice(start, end))}</mark>`;
        last = end;
    }
    return out + escapeHtml(text.slice(last));
}

/** Wrap every match of the pattern in <mark>, escaping everything. */
export function markMatches(text: string, pattern: RegExp): string {
    return markRanges(text, Array.from(text.matchAll(pattern), (m) => [m.index, m.index + m[0].length]));
}

/** Full Text: the whole phrase when the verse holds it, else each non-stop query word. */
export function highlightQuery(text: string, query: string): string {
    const q = query.trim();
    if (!q) return escapeHtml(text);
    if (text.toLowerCase().includes(q.toLowerCase())) {
        return markMatches(text, new RegExp(escapeRegExp(q), 'gi'));
    }
    const words = q.split(/\s+/).filter((w) => w.length > 1 && !STOP_WORDS.has(w.toLowerCase()));
    if (words.length === 0) return escapeHtml(text);
    return markMatches(text, new RegExp(words.map(escapeRegExp).join('|'), 'gi'));
}
