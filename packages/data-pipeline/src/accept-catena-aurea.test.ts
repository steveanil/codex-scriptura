import { describe, it, expect } from 'vitest';
import { unresolved, staleDiscrepancies, completenessProblems, deferredOmissions, gateExceptionProblems, staleFindingQuestions, emptyPassages, unjoinedChapterHeads } from './accept-catena-aurea.js';
import { findingFingerprint } from './verify-catena-oracle.js';
import { excerptProvenance, type QuestionRecord, type TracedEntry } from './catena-provenance.js';

// An entry whose k-th excerpt reads "Excerpt k of the entry.", and the corpus the import builds from it with these questions
const traced = (id: string, leaves: number[], startRef = 'Matt.15.32', leafEnd = leaves[leaves.length - 1]): TracedEntry => ({ id, startRef, endRef: startRef, item: 'scan', excerptLeaves: leaves, source: { item: 'scan', leafStart: leaves[0], leafEnd }, content: ['> And Jesus called his disciples.', ...leaves.map((_, k) => `**Chrysostom.** Excerpt ${k + 1} of the entry.`)].join('\n\n') });
const build = (entries: TracedEntry[], questions: QuestionRecord[]) => {
    const meta = excerptProvenance(entries, { reviews: [], citationCorrections: [], questions });
    return new Map(entries.map((e) => [e.id, { content: e.content, source: e.source, excerpts: meta.get(e.id) }]));
};
const ask = (finding: string, leaf: number): QuestionRecord => ({ kind: 'source fidelity', status: 'open', item: 'scan', leaf, entry: finding.split('#')[0], question: `Is a line of ${finding} missing?`, excerpt: `Excerpt ${finding.split('#')[1]} of`, concerns: 'text', finding });

describe('Catena acceptance gate (issue #85)', () => {
    const text = { id: 'catena-matt-3-5-6#3', kind: 'text', detail: 'Jerome vs Jerome: similarity 0.9; extra [a] missing [b]' };
    const author = { id: 'catena-matt-3-5-6#3', kind: 'author', detail: 'ours Jerome | oracle Aug.' };
    const other = { id: 'catena-john-1-1#2', kind: 'text', detail: 'x' };
    const reviewed = [{ id: text.id, kind: 'text', findingFingerprint: findingFingerprint(text), item: 'scan', leaf: 60, note: 'oracle carries an editorial note the page lacks', reviewed: '2026-09-28' }];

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
    const record = { id: f.id, kind: 'text', findingFingerprint: findingFingerprint(f), item: 'scan', leaf: 30, note: 'the page does not print it', reviewed: '2026-11-15' };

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
        const entry = traced('catena-matt-15-32-38', [176, 176, 177, 177, 178, 178]);
        const index = { 'catena-matt-15-32-38': { excerptLeaves: [176, 176, 177, 177, 178, 178] } };
        const question = ask('catena-matt-15-32-38#2', 176);
        const built = build([entry], [question]), plain = build([entry], []);
        const exception = { finding: open[0].id, findingFingerprint: findingFingerprint(open[0]), item: 'scan', leaf: 177, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' };
        const held = new Set(['scan#177']);
        // Excerpt 2 runs from leaf 176 on to 177, which is held out; excerpt 5 does not touch it
        expect(deferredOmissions(open, index, held, [question], [exception], built)).toEqual([open[0]]);
        // Each condition is needed: the exception, the question, and the held-out page
        expect(deferredOmissions(open, index, held, [question], [], built)).toEqual([]);
        expect(deferredOmissions(open, index, held, [], [exception], plain)).toEqual([]);
        expect(deferredOmissions(open, index, held, [{ ...question, status: 'answered' }], [exception], plain)).toEqual([]);
        expect(deferredOmissions(open, index, new Set(['other#177']), [question], [exception], built)).toEqual([]);
        // An exception approved for the finding as it was does not cover it once it has changed
        expect(deferredOmissions([{ ...open[0], detail: 'changed' }], index, held, [question], [exception], built)).toEqual([]);
        // An exception for one finding never covers another on the same page
        expect(deferredOmissions(open, index, new Set(['scan#177', 'scan#178']), [question, ask(open[1].id, 178)], [exception], build([entry], [question, ask(open[1].id, 178)]))).toEqual([open[0]]);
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
            expect(() => deferredOmissions([f], index, held, [ask(id, 177)], [exceptionFor(f)], new Map())).toThrow(id);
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
        const question = ask(f.id, 176);
        const run = (x: typeof exception) => deferredOmissions([f], index, new Set(['scan#177']), [question], [x], build([traced('catena-matt-15-32-38', [176, 176, 177, 177])], [question]));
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

describe('recorded fields of reviewed discrepancies', () => {
    const good = { id: 'catena-matt-3-5-6#3', kind: 'text', findingFingerprint: '6c6166177d979a5c', item: 'a6788682p201thomuoft', leaf: 177, note: 'the page does not print it', reviewed: '2026-11-15' };

    it('refuse a review that does not say which page was read, when, or what it shows, when the file is loaded', async () => {
        const { loadDiscrepancies } = await import('./accept-catena-aurea.js');
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-discrepancies-'));
        let files = 0;
        const load = (record: object) => {
            const file = path.join(dir, `d-${++files}.json`);
            fs.writeFileSync(file, JSON.stringify([good, record]));
            return () => loadDiscrepancies(file);
        };
        try {
            expect(load(good)()).toEqual([good, good]);
            expect(load({ ...good, leaf: undefined })).toThrow('reviewed discrepancy 2 (text catena-matt-3-5-6#3): leaf undefined is not a leaf number');
            expect(load({ ...good, leaf: '177', item: 'a6788682p201thomouft' })).toThrow('item "a6788682p201thomouft" is not a scan part; leaf "177" is not a leaf number');
            expect(load({ ...good, note: '', reviewed: '15 Nov 2026' })).toThrow('no note; reviewed is not a YYYY-MM-DD date');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        expect(loadDiscrepancies().length).toBeGreaterThan(0);
    });
});

describe('a deferred omission and the excerpt the reader warns', () => {
    // Excerpt 2 of A runs from leaf 176 on to 177, which is held out
    const A = traced('catena-matt-15-32-38', [176, 176, 177, 177]);
    const B = traced('catena-matt-15-39', [180, 181], 'Matt.15.39');
    const f = { id: `${A.id}#2`, kind: 'text', detail: 'd', item: 'scan' };
    const exception = { finding: f.id, findingFingerprint: findingFingerprint(f), item: 'scan', leaf: 177, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' };
    const good = ask(f.id, 176);
    const index = { [A.id]: { excerptLeaves: A.excerptLeaves }, [B.id]: { excerptLeaves: B.excerptLeaves } };
    const held = new Set(['scan#177']);
    // What the import marks, as "entry#excerpt", or the error it stops with
    const imported = (questions: QuestionRecord[]): string[] | string => {
        try {
            return [...build([A, B], questions)].flatMap(([id, e]) => e.excerpts!.flatMap((x, i) => (x.text ? [`${id}#${i + 1}`] : [])));
        } catch (e) { return (e as Error).message; }
    };
    // What the gate defers, judged against the corpus built from the correct question, so that it refuses a bad record by itself
    const gate = (questions: QuestionRecord[], exceptions = [exception], open = [f], generated = build([A, B], [good])): string[] | string => {
        try {
            return deferredOmissions(open, index, held, questions, exceptions, generated).map((x) => x.id);
        } catch (e) { return (e as Error).message; }
    };
    it('defers only when the open question resolves to the very excerpt the finding names, which the import marks', () => {
        const row = (q: QuestionRecord) => ({ imported: imported([q]), gate: gate([q]) });

        expect(row(good)).toEqual({ imported: [f.id], gate: [f.id] });

        const refused = (q: QuestionRecord, why: string) => {
            const got = row(q);
            expect(got.imported).toContain(why);
            expect(got.gate).toContain(why);
            expect(got.gate).toContain(`finding ${q.finding}`);
        };
        // Missing, wrong, another paragraph's, another excerpt's and ambiguous quotations
        refused({ ...good, excerpt: undefined }, 'quotes no text of the excerpt');
        refused({ ...good, excerpt: 'not in the text' }, 'which is in 0 excerpts');
        refused({ ...good, excerpt: 'And Jesus called' }, 'which is in 0 excerpts');
        refused({ ...good, excerpt: 'Excerpt 3 of' }, 'which is in excerpt 3 of catena-matt-15-32-38, not excerpt 2');
        refused({ ...good, excerpt: 'of the entry' }, 'which is in 4 excerpts');
        // The question asked of another entry, or recorded on another scan or a leaf the excerpt does not stand on
        refused({ ...good, entry: B.id }, `is asked of ${B.id}, not ${A.id}`);
        refused({ ...good, item: 'other' }, 'names scan other, but catena-matt-15-32-38 was read in scan');
        refused({ ...good, leaf: 179 }, 'is recorded on leaf 179, but excerpt 2 stands on leaves 176-177');
    });

    it('fails, naming the finding, for a wrong ordinal, an out-of-range excerpt, two questions, or a corpus that does not carry the warning', () => {
        // The question names excerpt 3 while quoting excerpt 2: the import refuses it, and no question stands for finding #2
        const wrongOrdinal = { ...good, finding: `${A.id}#3` };
        expect(imported([wrongOrdinal])).toContain('which is in excerpt 2 of catena-matt-15-32-38, not excerpt 3');
        expect(gate([wrongOrdinal])).toEqual([]);
        // An excerpt the entry does not have
        const past = { ...f, id: `${A.id}#9` };
        expect(imported([ask(past.id, 177)])).toContain('names excerpt 9, but catena-matt-15-32-38 has 4');
        expect(gate([ask(past.id, 177)], [{ ...exception, finding: past.id, findingFingerprint: findingFingerprint(past) }], [past])).toContain(`${A.id}#9 names excerpt 9`);
        expect(gate([good, { ...good, question: 'Another?' }])).toContain(`finding ${f.id} has 2 open questions`);
        expect(gate([good], [exception], [f], build([A, B], []))).toContain(`finding ${f.id}: the corpus as built does not mark excerpt 2`);
        expect(gate([good], [exception], [f], build([A, B], [{ ...good, question: 'Another?' }]))).toContain('does not mark excerpt 2');
    });

    it('is not deferred without an open question or a valid exception, which leaves the omission blocking and the exception unused', () => {
        // A closed question marks nothing and defers nothing
        expect(imported([{ ...good, status: 'answered' }])).toEqual([]);
        expect(gate([{ ...good, status: 'answered' }])).toEqual([]);
        // Without an exception the question still warns the reader, and the omission is not deferred
        expect(imported([good])).toEqual([f.id]);
        expect(gate([good], [])).toEqual([]);
        // An exception for the finding as it was before it changed covers nothing; one with a malformed field is refused on load
        expect(gate([good], [{ ...exception, findingFingerprint: '0123456789abcdef' }])).toEqual([]);
        expect(gateExceptionProblems([{ ...exception, findingFingerprint: 'not hex', item: 'a6788682p201thomuoft' }])[0]).toContain('findingFingerprint is not 16 hex digits');
        // An exception on the wrong scan or a leaf the excerpt does not stand on stops the gate
        expect(gate([good], [{ ...exception, item: 'other' }])).toContain('names other leaf 177');
        expect(gate([good], [{ ...exception, leaf: 178 }])).toContain('names scan leaf 178');
    });
});

describe('the last excerpt of an entry', () => {
    it('runs to the entry\'s end leaf, so an omission there on a held-out page is deferred and the reader links every page', () => {
        // Excerpt 3 begins on leaf 201 and the entry ends on 202, which is held out
        const C = traced('catena-matt-16-1-4', [200, 200, 201], 'Matt.16.1', 202);
        const f = { id: `${C.id}#3`, kind: 'text', detail: 'd', item: 'scan' };
        const exception = { finding: f.id, findingFingerprint: findingFingerprint(f), item: 'scan', leaf: 202, reason: 'r', approvedBy: 'maintainer', approved: '2026-11-15' };
        const question = ask(f.id, 202);
        const built = build([C], [question]);
        expect(built.get(C.id)!.excerpts![2]).toMatchObject({ leaf: 201, leafEnd: 202, text: 'possibly-incomplete' });
        expect(deferredOmissions([f], { [C.id]: { excerptLeaves: C.excerptLeaves } }, new Set(['scan#202']), [question], [exception], built)).toEqual([f]);
    });
});

describe('an open question for a gate finding', () => {
    it('is stale once its finding is no longer an open omission', () => {
        const q = ask('catena-matt-15-32-38#2', 176);
        const gone = ask('catena-matt-15-32-38#4', 177);
        const plain = { ...ask('catena-matt-15-32-38#3', 177), finding: undefined };
        expect(staleFindingQuestions([q, gone, { ...gone, status: 'answered' }, plain], [{ id: q.finding! }])).toEqual([gone]);
        expect(staleFindingQuestions([q], [{ id: q.finding! }])).toEqual([]);
    });
});

describe('a passage over a chapter end (issue #541)', () => {
    const entry = (startRef: string, endRef: string, content = '> A lemma.\n\n**Chrysostom.** An excerpt.') => ({ id: `${startRef}-${endRef}`, startRef, endRef, content, source: { item: 'x', leafStart: 1, leafEnd: 1 } }) as never;
    // Every chapter of every Gospel three verses long, Matthew 15 and 16 covered by the entries the test gives
    const rest = ['Matt', 'Mark', 'Luke', 'John'].flatMap((book) => Array.from({ length: { Matt: 28, Mark: 16, Luke: 24, John: 21 }[book]! }, (_, i) => i + 1)
        .filter((c) => !(book === 'Matt' && (c === 15 || c === 16))).map((c) => entry(`${book}.${c}.1`, `${book}.${c}.3`)));
    const counts = () => Object.fromEntries(Array.from({ length: 28 }, (_, i) => [i + 1, 3]));

    it('covers the rest of its first chapter and the start of its last', () => {
        expect(completenessProblems([...rest, entry('Matt.15.1', 'Matt.15.2'), entry('Matt.15.3', 'Matt.16.2'), entry('Matt.16.3', 'Matt.16.3')], [], counts)).toEqual([]);
        // Read as one chapter, the range would leave Matthew 16 without entries and 15:3 as the only verse covered there
        expect(completenessProblems([...rest, entry('Matt.15.1', 'Matt.15.1'), entry('Matt.15.3', 'Matt.16.1'), entry('Matt.16.3', 'Matt.16.3')], [], counts)).toEqual([
            'Matt 15: verse(s) 2 covered by no entry and explained by no versification note',
            'Matt 16: verse(s) 2 covered by no entry and explained by no versification note',
        ]);
    });

    it('is refused when a lemma has no excerpt under it, wherever it is', () => {
        expect(emptyPassages([entry('Matt.15.39', 'Matt.16.4'), entry('Matt.15.39', 'Matt.15.39', '> And he sent away the multitude.'), entry('Matt.16.5', 'Matt.16.5', '**Gloss.** No lemma printed here.')]))
            .toEqual(['Matt.15.39-Matt.15.39: a lemma with no excerpt under it']);
    });

    it('reports a chapter head the parser met inside a lemma unless a join record answers it', () => {
        const report = { scan: { chapterHeadsInLemma: [{ chapter: 15, verse: 39, leaf: 180 }] }, other: { chapterHeadsInLemma: [] } };
        const join = { item: 'scan', leaf: 180, first: { chapter: 15, verseStart: 39, verseEnd: 39 }, second: { chapter: 16, verseStart: 1, verseEnd: 4 }, reviewer: 'r', reviewed: '2026-12-21', note: 'n' };
        expect(unjoinedChapterHeads(report, [join])).toEqual([]);
        expect(unjoinedChapterHeads(report, [])).toEqual(['scan leaf 180: the lemma at 15:39 is cut by a chapter head, and no join record says where its chain is']);
        expect(unjoinedChapterHeads(report, [{ ...join, leaf: 181 }])).toHaveLength(1);
        expect(unjoinedChapterHeads(report, [{ ...join, item: 'other' }])).toHaveLength(1);
    });
});

describe('a versification note and the entries (issue #546)', () => {
    it('fails when an entry covers a verse the note says no entry covers, so the two cannot disagree', () => {
        const entry = (book: string, ch: number, from: number, to: number) => ({ id: `${book}.${ch}.${from}`, startRef: `${book}.${ch}.${from}`, endRef: `${book}.${ch}.${to}`, content: '', source: { item: 'x', leafStart: 1, leafEnd: 1 } }) as never;
        const all = ['Matt', 'Mark', 'Luke', 'John'].flatMap((book) => Array.from({ length: { Matt: 28, Mark: 16, Luke: 24, John: 21 }[book]! }, (_, i) => i + 1).filter((c) => !(book === 'Matt' && c === 5)).map((c) => entry(book, c, 1, 3)));
        const counts = () => Object.fromEntries(Array.from({ length: 28 }, (_, i) => [i + 1, 3]));
        const note = { gospel: 'Matt', chapter: 5, verses: [2, 3], leaf: 185, item: 'x', note: 'no lemma block for verses 2-3' };
        // The entry printed for verse 1 now answers for 1-3: the note is stale
        expect(completenessProblems([...all, entry('Matt', 5, 1, 3)], [note], counts)).toEqual(['Matt 5: verse(s) 2, 3 have a versification note saying no entry covers them, but an entry does']);
        expect(completenessProblems([...all, entry('Matt', 5, 1, 2)], [note], counts)).toEqual(['Matt 5: verse(s) 2 have a versification note saying no entry covers them, but an entry does']);
        expect(completenessProblems([...all, entry('Matt', 5, 1, 1)], [note], counts)).toEqual([]);
        expect(completenessProblems([...all, entry('Matt', 5, 1, 3)], [], counts)).toEqual([]);
    });
});
