// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { commentaryBlockKeys, type CommentaryExcerptMeta, type CommentarySourceLocator } from '@codex-scriptura/core';
import CommentaryContent from './CommentaryContent.svelte';

afterEach(cleanup);

describe('CommentaryContent (issue #83)', () => {
    it('renders the supported subset as elements', () => {
        const { container } = render(CommentaryContent, { content: '## Head\n\n> a quote\n\nThe **strong** and *em* [link](https://example.org)\nnext line' });
        expect(container.querySelector('h4')?.textContent).toBe('Head');
        expect(container.querySelector('blockquote')?.textContent).toBe('a quote');
        const p = container.querySelector('p')!;
        expect(p.querySelector('strong')?.textContent).toBe('strong');
        expect(p.querySelector('em')?.textContent).toBe('em');
        const a = p.querySelector('a')!;
        expect(a.getAttribute('href')).toBe('https://example.org');
        expect(a.getAttribute('rel')).toContain('noopener');
        expect(p.querySelector('br')).not.toBeNull();
    });

    it('never turns stored text into arbitrary DOM', () => {
        const content = '<script>alert(1)</script><img src=x onerror="alert(1)"><iframe src="https://x"></iframe> [x](javascript:alert(1)) <a href="https://x">y</a>';
        const { container } = render(CommentaryContent, { content });
        for (const tag of ['script', 'img', 'iframe', 'a']) expect(container.querySelector(tag), tag).toBeNull();
        expect(container.querySelector('p')?.textContent).toBe(content);
        expect([...container.querySelectorAll('*')].map((e) => e.tagName.toLowerCase()).sort()).toEqual(['div', 'p']);
    });
});

describe('CommentaryContent excerpt provenance (issue #85)', () => {
    const content = '> In the beginning was the Word.\n\n**Chrysostom.** (*Chrys. Hom. iv.*) Because it is an especial attribute.\n\n**Bede.** As if to say.\n\n**Augustine.** (*Aug. Tr. i.*) Or thus.\n\n**Theophylact.** (*ixoAou- Dicy*) Observe the order.';
    const keys = commentaryBlockKeys(content);
    const source = { item: 'catenaaureacomme04thomuoft', leafStart: 14, leafEnd: 16 };
    const excerpts = [
        { key: keys[1], leaf: 14, citation: 'checked' as const, reviewed: '2026-11-14', reviewer: 'ai' as const },
        { key: keys[2], leaf: 14 },
        { key: keys[3], leaf: 15, citation: 'unverified' as const },
        { key: keys[4], leaf: 16, citation: 'unresolved' as const, question: 'What Greek does the margin print?', issue: 429 },
    ];

    it('says of each citation whether it was checked, is the OCR reading, or is in question', () => {
        const { container } = render(CommentaryContent, { content, excerpts, source });
        const metas = [...container.querySelectorAll('.excerpt-meta')];
        expect(metas.map((m) => m.getAttribute('data-citation'))).toEqual(['checked', 'none', 'unverified', 'unresolved']);
        expect(metas[0].textContent).toContain('Citation checked against the page');
        // An AI reading is never passed off as a person's
        expect(metas[0].textContent).toContain('by an AI reading, not yet read by a person, 2026-11-14');
        expect(metas[1].querySelector('.status')).toBeNull();
        expect(metas[2].textContent).toContain('Citation unverified (OCR reading)');
        expect(metas[3].textContent).toContain('Citation unresolved');
        expect(metas[3].textContent).toContain('Open question (#429): What Greek does the margin print?');
    });

    it('says when an excerpt may be incomplete and links every page it runs over', () => {
        const marked = excerpts.map((x, i) => (i === 2 ? { ...x, question: 'Is a line of this excerpt missing?', text: 'possibly-incomplete' as const, leafEnd: 16 } : x));
        const { container } = render(CommentaryContent, { content, excerpts: marked, source });
        const meta = [...container.querySelectorAll('.excerpt-meta')][2];
        expect(meta.querySelector('.status.incomplete')?.textContent).toBe('This excerpt may be incomplete');
        expect(meta.textContent).toContain('Open question: Is a line of this excerpt missing?');
        expect([...meta.querySelectorAll('.page-link')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
            ['Scanned page', 'https://archive.org/details/catenaaureacomme04thomuoft/page/n15'],
            ['next page', 'https://archive.org/details/catenaaureacomme04thomuoft/page/n16'],
        ]);
        expect(container.querySelectorAll('.status.incomplete')).toHaveLength(1);
    });

    it('links each excerpt to its own scanned leaf and never links the citation itself', () => {
        const { container } = render(CommentaryContent, { content, excerpts, source });
        const links = [...container.querySelectorAll('a')];
        expect(links.map((a) => a.getAttribute('href'))).toEqual([14, 14, 15, 16].map((leaf) => `https://archive.org/details/catenaaureacomme04thomuoft/page/n${leaf}`));
        expect(links.every((a) => a.classList.contains('page-link') && a.getAttribute('rel')!.includes('noopener'))).toBe(true);
        // The citation is emphasis text, as stored, whatever its status
        expect([...container.querySelectorAll('p > em')].map((e) => e.textContent)).toEqual(['Chrys. Hom. iv.', 'Aug. Tr. i.', 'ixoAou- Dicy']);
        expect(container.querySelector('p a, em a')).toBeNull();
    });

    it('renders only the blocks from `from` up to `to`, each record still under its own block', () => {
        // Blocks 1 and 3 have the same text, so cutting the string would renumber the second one's key
        const repeated = '> The lemma.\n\n**Gloss.** The same words.\n\n**Bede.** Between them.\n\n**Gloss.** The same words.';
        const k = commentaryBlockKeys(repeated);
        expect(k[3]).toBe(`${k[1]}~2`);
        const records = [{ key: k[1], leaf: 1, citation: 'checked' as const, reviewer: 'human' as const }, { key: k[3], leaf: 3, citation: 'unverified' as const }];
        const blockTags = (c: HTMLElement) => [...c.querySelector('.commentary')!.children].filter((el) => !el.classList.contains('excerpt-meta')).map((el) => el.textContent);
        const rest = render(CommentaryContent, { content: repeated, excerpts: records, source, from: 1 }).container;
        expect(blockTags(rest)).toEqual(['Gloss. The same words.', 'Bede. Between them.', 'Gloss. The same words.']);
        expect(rest.querySelector('blockquote')).toBeNull();
        expect([...rest.querySelectorAll('.excerpt-meta')].map((m) => [m.getAttribute('data-citation'), m.querySelector('.page-link')!.getAttribute('href')!.split('/page/')[1]])).toEqual([['checked', 'n1'], ['unverified', 'n3']]);
        cleanup();
        const middle = render(CommentaryContent, { content: repeated, excerpts: records, source, from: 2, to: 4 }).container;
        expect(blockTags(middle)).toEqual(['Bede. Between them.', 'Gloss. The same words.']);
        expect([...middle.querySelectorAll('.excerpt-meta')].map((m) => m.getAttribute('data-citation'))).toEqual(['unverified']);
        cleanup();
        expect(blockTags(render(CommentaryContent, { content: repeated, from: 0, to: 1 }).container)).toEqual(['The lemma.']);
    });

    it('shows no status for a record made for another reading of the text', () => {
        const stale = [{ ...excerpts[0], key: commentaryBlockKeys(content.replace('Hom. iv.', 'Hom. v.'))[1] }];
        const { container } = render(CommentaryContent, { content, excerpts: stale, source });
        expect(container.querySelector('.excerpt-meta')).toBeNull();
        // And none at all without records: the plain renderer is unchanged
        expect(render(CommentaryContent, { content }).container.querySelector('.excerpt-meta')).toBeNull();
    });
});

/**
 * The golden test of issue #85: real text of the accepted Catena Aurea
 * corpus, rendered, with no raw markup left as text. The sample holds every
 * kind of escaped character the corpus has, in every position beside a
 * marker, so an asterisk on show is checked against the stored text rather
 * than forbidden. golden-commentary.test.ts keeps the sample tied to the
 * corpus and runs the same check over every entry.
 */
describe('CommentaryContent on real Catena Aurea excerpts (issue #85)', () => {
    type Run = [kind: string, text: string];
    type Sample = { entry: string; source: CommentarySourceLocator; blocks: { markdown: string; tag: string; runs: Run[]; record?: CommentaryExcerptMeta }[] };
    const { samples } = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../tests/fixtures/catena-aurea-sample.json'), 'utf8')) as { samples: Sample[] };
    const count = (text: string, part: string) => text.split(part).length - 1;
    /** The children of a rendered block as [kind, text] runs, without the comment anchors the framework leaves */
    const runsOf = (el: Element): Run[] => {
        const runs: Run[] = [];
        for (const node of el.childNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) runs.push([(node as Element).tagName.toLowerCase(), node.textContent ?? '']);
            else if (node.nodeType === Node.TEXT_NODE && node.textContent) {
                const last = runs.at(-1);
                if (last?.[0] === 'text') last[1] += node.textContent;
                else runs.push(['text', node.textContent]);
            }
        }
        return runs;
    };
    const renderSample = (s: Sample) => {
        const { container } = render(CommentaryContent, { content: s.blocks.map((b) => b.markdown).join('\n\n'), excerpts: s.blocks.flatMap((b) => (b.record ? [b.record] : [])), source: s.source });
        const children = [...container.querySelector('.commentary')!.children];
        return { blocks: children.filter((el) => !el.classList.contains('excerpt-meta')), children };
    };

    it('covers the four Gospels, every kind of block and every citation status', () => {
        expect([...new Set(samples.map((s) => s.entry.split('-')[1]))]).toEqual(['matt', 'mark', 'luke', 'john']);
        const blocks = samples.flatMap((s) => s.blocks);
        expect([...new Set(blocks.map((b) => b.tag))].sort()).toEqual(['blockquote', 'h4', 'p']);
        expect([...new Set(blocks.map((b) => b.record?.citation ?? 'none'))].sort()).toEqual(['checked', 'none', 'unresolved', 'unverified']);
        for (const escape of ['\\*', '\\[', '\\]', '\\>']) expect(blocks.some((b) => b.markdown.includes(escape)), escape).toBe(true);
    });

    it.each(samples.map((s) => [s.entry, s] as const))('%s renders as its golden reading, with no markup left as text', (_entry, s) => {
        const { blocks } = renderSample(s);
        expect(blocks.map((el) => ({ tag: el.tagName.toLowerCase(), runs: runsOf(el) }))).toEqual(s.blocks.map((b) => ({ tag: b.tag, runs: b.runs })));
        s.blocks.forEach((b, i) => {
            // Markers never reach the reader and escaped characters always do: what shows of each is what the stored text escaped
            for (const c of ['*', '[', ']']) expect(count(blocks[i].textContent ?? '', c), `block ${i + 1}: "${c}" on show`).toBe(count(b.markdown, `\\${c}`));
        });
    });

    it('sets the two citations of issue #500 in italics, the asterisk the OCR read still on show', () => {
        const cited = (entry: string) => renderSample(samples.find((s) => s.entry === entry)!).blocks.flatMap((el) => [...el.querySelectorAll('em')].map((em) => [em.textContent, el.textContent!.slice(0, 44)]));
        expect(cited('catena-matt-6-25')).toEqual([['Aug. Mont. ii. 15. 4ox*', 'Augustine. (Aug. Mont. ii. 15. 4ox*) The Lor']]);
        expect(cited('catena-john-17-9-13')).toEqual([['Chrys. Hom. lxxxi.1. &gx*', 'Chrysostom. (Chrys. Hom. lxxxi.1. &gx*) He o']]);
    });

    it('puts each real excerpt record under its own block, with its status and its scanned page', () => {
        for (const s of samples) {
            const { children } = renderSample(s);
            let at = 0;
            for (const b of s.blocks) {
                at++;
                if (!b.record) continue;
                const meta = children[at++];
                expect(meta.classList.contains('excerpt-meta'), `${s.entry}: a status line follows the block`).toBe(true);
                expect(meta.getAttribute('data-citation')).toBe(b.record.citation ?? 'none');
                expect(meta.querySelector('.page-link')?.getAttribute('href')).toBe(`https://archive.org/details/${s.source.item}/page/n${b.record.leaf}`);
            }
            expect(children).toHaveLength(at);
            cleanup();
        }
        const status = (entry: string) => renderSample(samples.find((s) => s.entry === entry)!).children.find((el) => el.classList.contains('excerpt-meta'))!.textContent!.replace(/\s+/g, ' ').trim();
        // An AI reading says so, dated when its date is on record and undated when it is not
        expect(status('catena-john-9-18-23')).toBe('Citation checked against the page (by an AI reading, not yet read by a person, 2026-11-14) Scanned page');
        expect(status('catena-matt-26-14-16')).toBe('Citation checked against the page (by an AI reading, not yet read by a person) Scanned page');
        expect(status('catena-mark-14-3-9')).toMatch(/^Citation unresolved Scanned page Open question \(#430\): Does the margin reference/);
        expect(status('catena-matt-6-25')).toBe('Citation unverified (OCR reading) Scanned page');
    });
});
