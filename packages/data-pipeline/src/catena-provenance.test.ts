import { describe, it, expect } from 'vitest';
import { commentaryBlockKeys, commentaryEntryProblem } from '@codex-scriptura/core';
import { excerptProvenance, type ProvenanceRecords, type TracedEntry } from './catena-provenance.js';
import type { PageReview } from './catena-review-queue.js';

const content = '> And the Word was with God.\n\n**Chrysostom.** (*Chrys. Hom. iv.*) Because it is an especial attribute.\n\n**Bede.** As if to say.\n\n**Augustine.** (*Aug. Tr. i.*) Or thus.\n\n**Theophylact.** (*ixoAou- Dicy*) Observe the order.';
const entry: TracedEntry = { id: 'catena-john-1-1', startRef: 'John.1.1', endRef: 'John.1.1', content, source: { item: 'scan', leafStart: 14, leafEnd: 16 }, item: 'scan', excerptLeaves: [14, 14, 15, 16] };
const review = (leaf: number, scope: PageReview['scope'], reviewer = 'Claude (AI model) reading the page image', reviewed = '2026-11-14'): PageReview =>
    ({ item: 'scan', leaf, scope, reviewer, reviewed, image: { bundle: 'b', sha256: 'a'.repeat(64), file: 'f' }, ocr: { document: 'd', sha256: 'b'.repeat(64) }, revision: 'abc1234', corrections: [], verdicts: [], questions: [], outcome: 'read', blockers: [] });
const none: ProvenanceRecords = { reviews: [], citationCorrections: [], questions: [] };
const of = (records: Partial<ProvenanceRecords>) => excerptProvenance([entry], { ...none, ...records }).get(entry.id)!;

describe('Catena excerpt provenance (issue #85)', () => {
    it('gives every excerpt a record bound to its own text and leaf, and no citation status where none is printed', () => {
        const got = of({});
        expect(got.map((x) => x.leaf)).toEqual([14, 14, 15, 16]);
        expect(got.map((x) => x.key)).toEqual(commentaryBlockKeys(content).slice(1));
        expect(got.map((x) => x.citation)).toEqual(['unverified', undefined, 'unverified', 'unverified']);
        expect(commentaryEntryProblem({ ...entry, excerpts: got })).toBeNull();
    });

    it('marks a citation checked only when the margin of every leaf the excerpt stands on was read', () => {
        // The Chrysostom excerpt begins on leaf 14 and the next begins there too; the Augustine one runs from 15 on to 16
        expect(of({ reviews: [review(14, 'margin citations')] }).map((x) => x.citation)).toEqual(['checked', undefined, 'unverified', 'unverified']);
        expect(of({ reviews: [review(15, 'whole page')] })[2].citation).toBe('unverified');
        const both = of({ reviews: [review(15, 'whole page', undefined, '2026-11-13'), review(16, 'margin citations')] })[2];
        expect(both).toMatchObject({ citation: 'checked', reviewed: '2026-11-14', reviewer: 'ai' });
        // A reading by strips is not a reading of the margin
        expect(of({ reviews: [review(14, 'strips')] })[0].citation).toBe('unverified');
    });

    it('keeps who read the page: a person only when a person read every leaf', () => {
        const byPerson = (leaf: number): PageReview => ({ ...review(leaf, 'whole page', 'S. A. John'), reviewerKind: 'human' });
        expect(of({ reviews: [byPerson(14)] })[0]).toMatchObject({ citation: 'checked', reviewer: 'human' });
        expect(of({ reviews: [byPerson(15), review(16, 'whole page')] })[2].reviewer).toBe('ai');
    });

    it('takes a reviewer for an AI model unless the record says a person read the page, whatever the name says', () => {
        expect(of({ reviews: [review(14, 'whole page', 'S. A. John')] })[0]).toMatchObject({ citation: 'checked', reviewer: 'ai' });
        expect(of({ reviews: [review(14, 'whole page', 'a model reading the page image')] })[0].reviewer).toBe('ai');
    });

    it('takes a citation corrected from the page image as checked, by an AI model unless the record says a person', () => {
        const fix = { item: 'scan', chapter: 1, verseStart: 1, verseEnd: 1, occurrence: 1, excerpt: 3, citation: 'Aug. Tr. i.', leaf: 15, note: 'Margin read on the page image, leaf 15, 2026-09-28.' };
        expect(of({ citationCorrections: [fix] })[2]).toEqual({ key: commentaryBlockKeys(content)[3], leaf: 15, citation: 'checked', reviewed: '2026-09-28', reviewer: 'ai' });
        expect(of({ citationCorrections: [{ ...fix, reviewer: 'human' }] })[2].reviewer).toBe('human');
        // A correction of the excerpt's text, with no citation, says nothing of the citation
        expect(of({ citationCorrections: [{ ...fix, citation: undefined }] })[2].citation).toBe('unverified');
    });

    it('lets an open question override a check, and shows a question about the text without touching the citation', () => {
        const q = { kind: 'source fidelity', status: 'open', issue: 429, item: 'scan', leaf: 16, entry: entry.id, question: 'What Greek does the margin print?', excerpt: 'ixoAou- Dicy', concerns: 'citation' as const };
        const reviews = [review(16, 'whole page')];
        expect(of({ reviews })[3].citation).toBe('checked');
        expect(of({ reviews, questions: [q] })[3]).toEqual({ key: commentaryBlockKeys(content)[4], leaf: 16, citation: 'unresolved', question: q.question, issue: 429 });
        expect(of({ reviews, questions: [{ ...q, concerns: 'text' as const }] })[3]).toMatchObject({ citation: 'checked', question: q.question });
        // A question that is closed, or bound to no excerpt, marks nothing
        expect(of({ reviews, questions: [{ ...q, status: 'resolved' }] })[3].citation).toBe('checked');
        expect(of({ reviews, questions: [{ ...q, excerpt: undefined }] })[3].question).toBeUndefined();
    });

    it('marks an excerpt possibly incomplete, with every leaf it runs over, when its question stands for a gate finding', () => {
        const q = { kind: 'source fidelity', status: 'open', item: 'scan', leaf: 15, entry: entry.id, question: 'Is a line missing?', excerpt: 'Or thus', concerns: 'text' as const, finding: `${entry.id}#3` };
        const got = of({ questions: [q] });
        // The Augustine excerpt begins on leaf 15 and the next begins on 16
        expect(got[2]).toEqual({ key: commentaryBlockKeys(content)[3], leaf: 15, citation: 'unverified', question: q.question, text: 'possibly-incomplete', leafEnd: 16 });
        expect(got.filter((x) => x.text)).toHaveLength(1);
        expect(commentaryEntryProblem({ ...entry, excerpts: got })).toBeNull();
        // A question about the text that defers no finding does not claim words are missing
        expect(of({ questions: [{ ...q, finding: undefined }] })[2].text).toBeUndefined();
    });

    it('refuses a question whose excerpt is not found once, so a question never lapses silently', () => {
        const q = { kind: 'attribution', status: 'open', item: 'scan', leaf: 14, entry: entry.id, question: 'Whose?', excerpt: 'not in the text' };
        expect(() => of({ questions: [q] })).toThrow(/is in 0 excerpts/);
        expect(() => of({ questions: [{ ...q, excerpt: 'Or thus' }, { ...q, excerpt: '.' }] })).toThrow(/is in 4 excerpts/);
        expect(() => of({ questions: [{ ...q, entry: 'catena-gone' }] })).toThrow(/not an entry of the corpus/);
    });

    it('refuses two open questions on one excerpt, in either order, since its record can carry one', () => {
        const finding = { kind: 'source fidelity', status: 'open', item: 'scan', leaf: 15, entry: entry.id, question: 'Is a line missing here?', excerpt: 'Or thus', concerns: 'text' as const, finding: `${entry.id}#3` };
        const citation = { kind: 'attribution', status: 'open', item: 'scan', leaf: 16, entry: entry.id, question: 'Whose margin note is this?', excerpt: 'Aug. Tr. i.', concerns: 'citation' as const };
        for (const questions of [[finding, citation], [citation, finding]]) {
            expect(() => of({ questions })).toThrow(`${entry.id} excerpt 3 has two open questions, and its record can carry one: leaf ${questions[0].leaf}, "${questions[0].question}" and leaf ${questions[1].leaf}, "${questions[1].question}"`);
        }
    });
});

describe('question records', () => {
    it('are refused when issue or leaf is not a number, or the item is not a scan part', async () => {
        const { questionRecordProblems } = await import('./catena-provenance.js');
        const q = { kind: 'source fidelity', status: 'open', issue: 429, item: 'scan', leaf: 55, entry: 'catena-matt-1-12-15', question: 'q' };
        expect(questionRecordProblems([q, { ...q, issue: undefined }], ['scan'])).toEqual([]);
        const wrong = questionRecordProblems([{ ...q, issue: '429' as unknown as number, leaf: '55' as unknown as number }, { ...q, item: 'scna' }], ['scan']);
        expect(wrong).toEqual([
            'question 1 (catena-matt-1-12-15, leaf 55): leaf "55" is not a leaf number; issue "429" is not an issue number',
            'question 2 (catena-matt-1-12-15, leaf 55): item "scna" is not a scan part',
        ]);
    });

    it('are refused when the status is not a known word, since a mistyped "open" shows the reader an unresolved citation as checked', async () => {
        const { questionRecordProblems } = await import('./catena-provenance.js');
        const q = { kind: 'attribution', status: 'open', item: 'scan', leaf: 16, entry: entry.id, question: 'Whose margin note is this?', excerpt: 'ixoAou- Dicy', concerns: 'citation' as const };
        const shown = (status: string) => of({ reviews: [review(16, 'whole page')], questions: [{ ...q, status }] })[3].citation;
        expect([shown('open'), shown('Open')]).toEqual(['unresolved', 'checked']);
        for (const status of ['Open', 'opne', '', undefined]) expect(questionRecordProblems([{ ...q, status: status as string }], ['scan'])).toEqual([`question 1 (${entry.id}, leaf 16): status ${JSON.stringify(status)} is not one of open, answered, resolved`]);
        for (const status of ['open', 'answered', 'resolved']) expect(questionRecordProblems([{ ...q, status }], ['scan'])).toEqual([]);
        expect(questionRecordProblems([{ ...q, concerns: 'txt' as 'text' }], ['scan'])).toEqual([`question 1 (${entry.id}, leaf 16): concerns "txt" is not one of citation, attribution, text`]);
    });
});

describe('page review records', () => {
    it('are refused for an unknown scan or scope, a leaf or date of the wrong type, or no reviewer', async () => {
        const { pageReviewProblems } = await import('./catena-provenance.js');
        const good = review(14, 'margin citations');
        expect(pageReviewProblems([good, review(15, 'whole page'), review(16, 'strips')], ['scan'])).toEqual([]);
        expect(pageReviewProblems([good, { ...good, item: 'scna' }, { ...good, scope: 'margin citation' as 'margin citations' }, { ...good, leaf: '14' as unknown as number, reviewed: '14 Nov 2026', reviewer: ' ' }], ['scan'])).toEqual([
            'page review 2 (scna leaf 14): item "scna" is not a scan part',
            'page review 3 (scan leaf 14): scope "margin citation" is not one of whole page, strips, margin citations',
            'page review 4 (scan leaf 14): leaf "14" is not a leaf number; no reviewer; reviewed is not a YYYY-MM-DD date',
        ]);
    });
});

describe('references in the Catena gate and its records', () => {
    const bad = { ...entry, startRef: 'John.1.1a' };

    it('are read as strict OSIS verse ids, so a malformed one is an error rather than a wrong verse', async () => {
        const { completenessProblems } = await import('./accept-catena-aurea.js');
        const { verify } = await import('./verify-catena-oracle.js');
        expect(() => excerptProvenance([bad], none)).toThrow('John.1.1a');
        expect(() => completenessProblems([bad], [], () => ({ 1: 1 }))).toThrow('John.1.1a');
        expect(() => verify([bad], '/nonexistent')).toThrow('John.1.1a');
    });
});

describe('a passage joined over a chapter end (issue #541)', () => {
    it('takes a citation correction made on the block its excerpts were parsed in, which begins the last chapter', () => {
        const joined: TracedEntry = { id: 'catena-matt-15-39-16-4', startRef: 'Matt.15.39', endRef: 'Matt.16.4', content: '> And he sent away the multitude. The Pharisees also came.\n\n**Chrysostom.** As the Lord sent the multitudes away.\n\n**Augustine.** (*Aug. de Cons. Ev. ii. 51.*) Mark says Dalmanutha.', source: { item: 'scan', leafStart: 180, leafEnd: 181 }, item: 'scan', excerptLeaves: [180, 181] };
        const fix = { item: 'scan', chapter: 16, verseStart: 1, verseEnd: 4, occurrence: 1, excerpt: 2, citation: 'Aug. de Cons. Ev. ii. 51.', leaf: 181, note: 'Margin read on the page image, 2026-12-21.' };
        const got = excerptProvenance([joined], { ...none, citationCorrections: [fix] }).get(joined.id)!;
        expect(got[1]).toMatchObject({ leaf: 181, citation: 'checked', reviewed: '2026-12-21', reviewer: 'ai' });
        // Named by the passage's own start, the correction names no block that was parsed
        expect(excerptProvenance([joined], { ...none, citationCorrections: [{ ...fix, chapter: 15, verseStart: 39 }] }).get(joined.id)![1].citation).toBe('unverified');
    });
});

describe('the occurrence a citation correction names, beside a passage joined over a chapter end (issue #541)', () => {
    it('counts the joined passage as the first block of its second range, so a repeat of that range is the second', () => {
        const at = (id: string, startRef: string, endRef: string, leaf: number): TracedEntry => ({ id, startRef, endRef, content: `> A lemma.\n\n**Augustine.** (*Aug. Ev. ${leaf}.*) The excerpt read on leaf ${leaf}.`, source: { item: 'scan', leafStart: leaf, leafEnd: leaf }, item: 'scan', excerptLeaves: [leaf] });
        // Parsed as 15:39, 16:1-4, 16:1-4, 16:5-12; the join made the first two one passage
        const entries = [at('catena-matt-15-39-16-4', 'Matt.15.39', 'Matt.16.4', 180), at('catena-matt-16-1-4', 'Matt.16.1', 'Matt.16.4', 181), at('catena-matt-16-5-12', 'Matt.16.5', 'Matt.16.12', 182)];
        const fix = (occurrence: number, leaf: number) => ({ item: 'scan', chapter: 16, verseStart: 1, verseEnd: 4, occurrence, excerpt: 1, citation: `Aug. Ev. ${leaf}.`, leaf, note: 'Margin read on the page image, 2026-12-21.' });
        const status = (corrections: ReturnType<typeof fix>[]) => { const got = excerptProvenance(entries, { ...none, citationCorrections: corrections }); return entries.map((e) => got.get(e.id)![0].citation); };
        expect(status([fix(2, 181)])).toEqual(['unverified', 'checked', 'unverified']);
        expect(status([fix(1, 180)])).toEqual(['checked', 'unverified', 'unverified']);
    });
});

describe('a passage whose range is wider than its printed lemma (issue #546)', () => {
    it('takes a citation correction made on its block, which is named by the verses the lemma prints', () => {
        const widened: TracedEntry = { id: 'catena-matt-5-14-16', startRef: 'Matt.5.14', endRef: 'Matt.5.16', lemmaRange: { startRef: 'Matt.5.14', endRef: 'Matt.5.14' }, content: '> Ye are the light of the world.\n\n**Augustine.** (*Aug. ubi sup.*) By the world here.', source: { item: 'scan', leafStart: 185, leafEnd: 188 }, item: 'scan', excerptLeaves: [185] };
        const fix = { item: 'scan', chapter: 5, verseStart: 14, verseEnd: 14, occurrence: 1, excerpt: 1, citation: 'Aug. ubi sup.', leaf: 185, note: 'Margin read on the page image, 2026-12-21.' };
        expect(excerptProvenance([widened], { ...none, citationCorrections: [fix] }).get(widened.id)![0]).toMatchObject({ citation: 'checked', reviewed: '2026-12-21' });
        expect(excerptProvenance([widened], { ...none, citationCorrections: [{ ...fix, verseEnd: 16 }] }).get(widened.id)![0].citation).toBe('unverified');
    });
});
