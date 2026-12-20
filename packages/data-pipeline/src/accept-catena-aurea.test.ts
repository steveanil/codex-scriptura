import { describe, it, expect } from 'vitest';
import { unresolved, staleDiscrepancies, completenessProblems } from './accept-catena-aurea.js';
import { findingFingerprint } from './verify-catena-oracle.js';

describe('Catena acceptance gate (issue #85)', () => {
    const text = { id: 'catena-matt-3-5-6#3', kind: 'text', detail: 'Jerome vs Jerome: similarity 0.9; extra [a] missing [b]' };
    const author = { id: 'catena-matt-3-5-6#3', kind: 'author', detail: 'ours Jerome | oracle Aug.' };
    const other = { id: 'catena-john-1-1#2', kind: 'text', detail: 'x' };
    const reviewed = [{ id: text.id, kind: 'text', findingFingerprint: findingFingerprint(text), note: 'oracle carries an editorial note the page lacks', reviewed: '2026-09-28' }];

    it('lets only the reviewed finding through, bound to its kind, id and disagreement', () => {
        expect(unresolved([text, author, other], reviewed)).toEqual([author, other]);
        expect(unresolved([], [])).toEqual([]);
    });

    it('fails a review whose finding has changed under the same id', () => {
        const changed = { ...text, detail: 'Jerome vs Jerome: similarity 0.5; extra [c] missing [d]' };
        expect(unresolved([changed], reviewed)).toEqual([changed]);
        expect(staleDiscrepancies([changed], reviewed)).toEqual(reviewed);
        expect(staleDiscrepancies([text], reviewed)).toEqual([]);
    });

    it('binds a review to the whole compared text and its page, not the shortened detail', () => {
        // The detail lists the first twelve differing words; a thirteenth change leaves it as it was
        const before = { ...text, compared: 'Jerome: w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12 w13\nJerome: v1 v2 v3 v4 v5 v6 v7 v8 v9 v10 v11 v12 v13', item: 'i', leaf: 4 };
        const after = { ...before, compared: before.compared.replace('w13', 'x13') };
        expect(findingFingerprint(after)).not.toBe(findingFingerprint(before));
        expect(findingFingerprint({ ...before, leaf: 5 })).not.toBe(findingFingerprint(before));
        const review = [{ ...reviewed[0], findingFingerprint: findingFingerprint(before) }];
        expect(unresolved([after], review)).toEqual([after]);
    });

    it('proves completeness from the scans: every chapter present, every uncovered verse explained', () => {
        const entry = (book: string, ch: number, from: number, to: number) => ({ id: `${book}.${ch}.${from}`, startRef: `${book}.${ch}.${from}`, endRef: `${book}.${ch}.${to}`, content: '', source: { item: 'x', leafStart: 1, leafEnd: 1 } }) as never;
        const all = (book: string, n: number) => Array.from({ length: n }, (_, i) => entry(book, i + 1, 1, 3));
        const entries = [...all('Matt', 28), ...all('Mark', 16), ...all('Luke', 23), entry('Luke', 24, 1, 2)];
        const counts = () => Object.fromEntries(Array.from({ length: 28 }, (_, i) => [i + 1, 3]));
        expect(completenessProblems([...entries, ...all('John', 21)], [], counts)).toEqual(['Luke 24: verse(s) 3 covered by no entry and explained by no versification note']);
        expect(completenessProblems([...entries, ...all('John', 21)], [{ gospel: 'Luke', chapter: 24, verses: [3], leaf: 77, item: 'x', note: 'edition prints no verse 3' }], counts)).toEqual([]);
        expect(completenessProblems([...entries, ...all('John', 20)], [], counts)).toEqual(['Luke 24: verse(s) 3 covered by no entry and explained by no versification note', 'John: no entries for chapter(s) 21']);
    });
});

describe('sequential tiers', () => {
    it('blocks on structure, then identity, then suspected omissions, and reports other lexical text without blocking', async () => {
        const { tiers } = await import('./accept-catena-aurea.js');
        expect(tiers([{ id: 'a', kind: 'missing-excerpt' }, { id: 'b', kind: 'author' }, { id: 'c', kind: 'text', review: 'lexical' }]).blocking).toBe('structural');
        expect(tiers([{ id: 'b', kind: 'author' }, { id: 'c', kind: 'text', review: 'lexical' }]).blocking).toBe('identity');
        expect(tiers([{ id: 'c', kind: 'text', review: 'lexical' }]).blocking).toBeNull();
        expect(tiers([{ id: 'c', kind: 'text', review: 'lexical' }], [{}])).toMatchObject({ blocking: 'omission', omissions: 1, lexical: 1 });
        expect(tiers([{ id: 'b', kind: 'author' }], [{}]).blocking).toBe('identity');
        expect(tiers([{ id: 'c', kind: 'text', review: 'benign-ocr' }]).blocking).toBeNull();
    });
});

describe('suspected omissions', () => {
    const f = { id: 'catena-mark-2-1-12#4', kind: 'text', detail: 'd', compared: 'Bede: a b\nBede: a w x y z b', omissions: ['w x y z'] };
    const record = { id: f.id, kind: 'text', findingFingerprint: findingFingerprint(f), note: 'the page does not print it', reviewed: '2026-11-15' };

    it('are cleared only by a review of that finding naming every omitted run', async () => {
        const { openOmissions } = await import('./accept-catena-aurea.js');
        expect(openOmissions([f, { ...f, id: 'other', omissions: undefined }], [])).toEqual([f]);
        // A review of the finding that does not speak to the omission clears nothing
        expect(openOmissions([f], [record])).toEqual([f]);
        expect(openOmissions([f], [{ ...record, omissions: ['w x y'] }])).toEqual([f]);
        expect(openOmissions([f], [{ ...record, omissions: ['w x y z'] }])).toEqual([]);
        const two = { ...f, omissions: ['w x y z', 'p q r s'] };
        expect(openOmissions([two], [{ ...record, omissions: ['w x y z'] }])).toEqual([two]);
    });

    it('open again when the finding changes under the review', async () => {
        const { openOmissions } = await import('./accept-catena-aurea.js');
        const changed = { ...f, compared: 'Bede: a c\nBede: a w x y z b' };
        expect(openOmissions([changed], [{ ...record, omissions: ['w x y z'] }])).toEqual([changed]);
    });

    it('count differences by shape over every finding', async () => {
        const { shapeCounts } = await import('./accept-catena-aurea.js');
        expect(shapeCounts([{ shapes: { word: 2, spacing: 1 } }, { shapes: { word: 1 } }, {}])).toEqual({ word: 3, spacing: 1 });
    });

    it('leaves open, by an approved exception, only an omission on a held-out page that an open question marks', async () => {
        const { deferredOmissions } = await import('./accept-catena-aurea.js');
        const open = [{ id: 'catena-matt-15-32-38#2', kind: 'text', detail: 'd', item: 'scan' }, { id: 'catena-matt-15-32-38#5', kind: 'text', detail: 'd', item: 'scan' }];
        const index = { 'catena-matt-15-32-38': { excerptLeaves: [176, 176, 177, 177, 178, 178] } };
        const question = { status: 'open', finding: 'catena-matt-15-32-38#2' };
        const exception = { finding: open[0].id, findingFingerprint: findingFingerprint(open[0]), item: 'scan', leaf: 177, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' };
        const held = new Set(['scan#177']);
        // Excerpt 2 runs from leaf 176 on to 177, which is held out; excerpt 5 does not touch it
        expect(deferredOmissions(open, index, held, [question], [exception])).toEqual([open[0]]);
        // Each condition is needed: the exception, the question, and the held-out page
        expect(deferredOmissions(open, index, held, [question], [])).toEqual([]);
        expect(deferredOmissions(open, index, held, [], [exception])).toEqual([]);
        expect(deferredOmissions(open, index, held, [{ ...question, status: 'answered' }], [exception])).toEqual([]);
        expect(deferredOmissions(open, index, new Set(['other#177']), [question], [exception])).toEqual([]);
        // An exception approved for the finding as it was does not cover it once it has changed
        expect(deferredOmissions([{ ...open[0], detail: 'changed' }], index, held, [question], [exception])).toEqual([]);
        // An exception for one finding never covers another on the same page
        expect(deferredOmissions(open, index, new Set(['scan#177', 'scan#178']), [question, { status: 'open', finding: open[1].id }], [exception])).toEqual([open[0]]);
    });
});

describe('gate exceptions', () => {
    it('refuse an excerpt number the entry does not have, naming the finding', async () => {
        const { deferredOmissions } = await import('./accept-catena-aurea.js');
        const index = { 'catena-matt-15-32-38': { excerptLeaves: [176, 176, 177, 177, 178, 178] } };
        const held = new Set(['scan#177']);
        const exceptionFor = (f: { id: string; kind: string; detail: string }) => ({ finding: f.id, findingFingerprint: findingFingerprint(f), item: 'scan', leaf: 177, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' });
        for (const id of ['catena-matt-15-32-38#9', 'catena-matt-15-32-38#0', 'catena-matt-15-32-38#oracle2', 'catena-matt-99-1#1']) {
            const f = { id, kind: 'text', detail: 'd', item: 'scan' };
            expect(() => deferredOmissions([f], index, held, [{ status: 'open', finding: id }], [exceptionFor(f)])).toThrow(id);
        }
    });
});

describe('recorded fields of gate exceptions and questions', () => {
    const good = { finding: 'catena-matt-15-32-38#2', findingFingerprint: '6c6166177d979a5c', item: 'a6788682p201thomuoft', leaf: 177, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' };

    it('refuse an exception whose leaf, item or other field is not of its type', async () => {
        const { gateExceptionProblems } = await import('./accept-catena-aurea.js');
        expect(gateExceptionProblems([good])).toEqual([]);
        expect(gateExceptionProblems([{ ...good, leaf: '177' as unknown as number }])[0]).toContain('leaf "177" is not a leaf number');
        expect(gateExceptionProblems([{ ...good, item: 'a6788682p201thomouft' }])[0]).toContain('is not a scan part');
        expect(gateExceptionProblems([{ ...good, approved: '15 Nov 2026', reason: '' }])[0]).toContain('no reason; approved is not a YYYY-MM-DD date');
    });

    it('refuse an exception whose item and leaf are not the page of the excerpt it covers', async () => {
        const { deferredOmissions } = await import('./accept-catena-aurea.js');
        const f = { id: 'catena-matt-15-32-38#2', kind: 'text', detail: 'd', item: 'scan' };
        const index = { 'catena-matt-15-32-38': { excerptLeaves: [176, 176, 177, 177] } };
        const exception = { ...good, findingFingerprint: findingFingerprint(f), item: 'scan', leaf: 177 };
        const run = (x: typeof exception) => deferredOmissions([f], index, new Set(['scan#177']), [{ status: 'open', finding: f.id }], [x]);
        expect(run(exception)).toEqual([f]);
        expect(() => run({ ...exception, leaf: 178 })).toThrow('names scan leaf 178');
        expect(() => run({ ...exception, item: 'other' })).toThrow('names other leaf 177');
    });

    it('hold for the real gate exceptions and questions', async () => {
        const { gateExceptionProblems, loadGateExceptions } = await import('./accept-catena-aurea.js');
        const { questionRecordProblems } = await import('./catena-provenance.js');
        const { CATENA_SCANS } = await import('./import-catena-aurea.js');
        const fs = await import('node:fs');
        const path = await import('node:path');
        const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'corrections', 'catena-aurea.gate-exceptions.json'), 'utf-8'));
        expect(gateExceptionProblems(raw)).toEqual([]);
        expect(loadGateExceptions()).toEqual(raw);
        const questions = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'corrections', 'catena-aurea.questions.json'), 'utf-8'));
        expect(questions.length).toBeGreaterThan(0);
        expect(questionRecordProblems(questions, CATENA_SCANS.map((s) => s.item))).toEqual([]);
    });
});
