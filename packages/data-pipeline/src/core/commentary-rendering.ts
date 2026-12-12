/**
 * Does commentary content reach the reader as its importer wrote it (issue #85)?
 *
 * An importer escapes every character of its source that the Markdown
 * subset would read as a marker (escapeCommentaryText), so in what it
 * writes an unescaped asterisk, bracket or leading ">" is always markup
 * and an escaped one is always text. intendedText reads a stored block by
 * that rule alone, without the parser; renderingProblems compares it with
 * what the parser shows. A marker left standing as text is a difference,
 * and so is an escaped character that went missing. An escaped asterisk is
 * expected on show, so a literal asterisk is never a finding by itself.
 *
 * golden-commentary.test.ts runs this over the checked-in sample and over
 * every commentary corpus the pipeline has written.
 */

import { parseCommentaryMarkdown, type CommentaryInline } from '@codex-scriptura/core';

const ESCAPABLE = new Set(['\\', '*', '[', ']', '(', ')', '>', '#']);

/** The words of one stored block when every unescaped marker is markup and every escape is the character it names. */
export function intendedText(block: string): string {
    const body = block.split('\n').map((line) => line.replace(/^(?:> ?|## )/, '')).join('\n');
    let out = '';
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === '\\' && ESCAPABLE.has(body[i + 1])) { out += body[++i]; continue; }
        if (c === '*' || c === '[') continue;
        if (c === ']') {
            // A link shows its words, not its address
            const close = body[i + 1] === '(' ? body.indexOf(')', i) : -1;
            if (close > 0) i = close;
            continue;
        }
        out += c;
    }
    return out.trim();
}

const shown = (nodes: CommentaryInline[]): string => nodes.map((n) => (n.type === 'text' ? n.text : n.type === 'break' ? '\n' : shown(n.children))).join('');

/** One line for each block the reader would see otherwise than its stored text means; empty when the content renders as written. */
export function renderingProblems(content: string): string[] {
    const stored = content.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/).filter((b) => b.trim() !== '');
    const blocks = parseCommentaryMarkdown(content);
    if (stored.length !== blocks.length) return [`${stored.length} blocks stored, ${blocks.length} shown`];
    const problems: string[] = [];
    stored.forEach((block, i) => {
        const want = intendedText(block.trim()), got = shown(blocks[i].children);
        if (got === want) return;
        let at = 0;
        while (at < got.length && got[at] === want[at]) at++;
        const from = Math.max(0, at - 24);
        problems.push(`block ${i + 1} shows "${got.slice(from, at + 16)}" where the stored text means "${want.slice(from, at + 16)}"`);
    });
    return problems;
}
