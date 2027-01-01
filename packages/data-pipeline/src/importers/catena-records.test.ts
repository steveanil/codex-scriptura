import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCAN_ITEMS, recordProblems } from './catena-records.js';
import { CORRECTIONS_FILE, JOINS_FILE, LINE_CORRECTIONS_FILE, NAVIGATION_FILE, loadCorrections, loadJoins, loadLineCorrections, loadNavigationRanges } from './catena-corrections.js';
import { READER_FORMS_FILE, VERIFIED_TRANSFORMS_FILE, loadReaderForms, loadVerifiedTransforms } from './transform-log.js';
import { CATENA_SCANS, navigationRangeProblems } from '../import-catena-aurea.js';
import { QUESTIONS_FILE, loadQuestions } from '../catena-provenance.js';
import { FOOTNOTE_LINES_FILE, PAGE_REVIEWS_FILE, loadFootnoteLines, loadPageReviews } from '../catena-review-queue.js';
import { DISCREPANCIES_FILE, EXCEPTIONS_FILE, loadDiscrepancies, loadGateExceptions, loadVersificationNotes } from '../accept-catena-aurea.js';

type Loose = Record<string, unknown>;
const real = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8')) as Loose[];
const navigation = (file: string) => {
    const ranges = loadNavigationRanges(file);
    const wrong = navigationRangeProblems(ranges);
    if (wrong.length) throw new Error(`${file}: ${wrong.join()}`);
    return ranges;
};
// Every file of records, its loader, what a line about one of its records opens with, and an optional or free field of it to misspell
const FILES: [file: string, load: (file: string) => unknown[], name: string, field: string][] = [
    [CORRECTIONS_FILE, loadCorrections, 'correction', 'note'],
    [LINE_CORRECTIONS_FILE, loadLineCorrections, 'line correction', 'restores'],
    [JOINS_FILE, loadJoins, 'join', 'note'],
    [NAVIGATION_FILE, navigation, 'navigation range', 'note'],
    [QUESTIONS_FILE, loadQuestions, 'question', 'excerpt'],
    [PAGE_REVIEWS_FILE, loadPageReviews, 'page review', 'outcome'],
    [FOOTNOTE_LINES_FILE, loadFootnoteLines, 'footnote line', 'issue'],
    [VERIFIED_TRANSFORMS_FILE, loadVerifiedTransforms, 'verified transform', 'note'],
    [DISCREPANCIES_FILE, loadDiscrepancies, 'reviewed discrepancy', 'omissions'],
    [EXCEPTIONS_FILE, loadGateExceptions, 'gate exception', 'reason'],
];

let dir = '', files = 0;
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-records-')); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
// A new file each time: rewriting one that was just written waits for the disk, seconds of it on a busy machine
const written = (records: unknown): string => {
    const file = path.join(dir, `records-${++files}.json`);
    fs.writeFileSync(file, JSON.stringify(records));
    return file;
};
/** Loads one real record of a file with some of its fields changed; a field set to undefined is left out. */
const loading = (file: string, load: (file: string) => unknown[], change: object, which: (r: Loose) => boolean = () => true) => () => load(written([{ ...real(file).find(which)!, ...change }]));

describe('the records kept beside the Catena corpus', () => {
    it('name the scan parts the scan map has', () => expect([...SCAN_ITEMS].sort()).toEqual(CATENA_SCANS.map((s) => s.item).sort()));

    it.each(FILES)('%s: every record on file passes', (file, load) => {
        expect(real(file).length).toBeGreaterThan(0);
        expect(load(file)).toEqual(real(file));
    });

    it.each(FILES)('%s: a misspelt field is refused, with the file to open and the record in it', (file, load, name, field) => {
        const records = real(file), at = records.findIndex((r) => field in r);
        const { [field]: value, ...rest } = records[at];
        records[at] = { ...rest, [`${field}s`]: value };
        const broken = written(records);
        const message = (() => { try { load(broken); return 'loaded'; } catch (e) { return (e as Error).message; } })();
        expect(message).toContain(broken);
        expect(message).toContain(`${name} ${at + 1} (`);
        expect(message).toContain(`"${field}s" is not a field it can have`);
    });

    it('a field misspelt inside a record is refused too, and what is not a record', () => {
        const join = real(JOINS_FILE)[0];
        expect(() => loadJoins(written([{ ...join, first: { ...(join.first as object), verseEnds: 39 } }]))).toThrow('"first.verseEnds" is not a field it can have (chapter, verseStart, verseEnd)');
        expect(() => loadJoins(written([null]))).toThrow('join 1: not a record');
        expect(() => loadJoins(written({ joins: [] }))).toThrow('not a list of join records');
        // A name every object answers to is no field
        expect(recordProblems([{ constructor: 1 } as object], 'thing', {}, () => 'x', () => [])).toEqual(['thing 1 (x): "constructor" is not a field it can have ()']);
    });

    it('a table the reader does not have is refused, and a missing one', () => {
        const { cuts, ...rest } = JSON.parse(fs.readFileSync(READER_FORMS_FILE, 'utf-8')) as Record<string, object>;
        expect(Object.keys(loadReaderForms())).toEqual(['italic', 'cuts', 'joins', 'lostHyphen']);
        expect(() => loadReaderForms(written({ ...rest, cut: cuts }))).toThrow(/table "cut" is not one the reader has \(italic, cuts, joins, lostHyphen\)\n {2}no table "cuts"/);
    });
});

describe('a question', () => {
    const quoted = (r: Loose) => !!r.excerpt && !r.finding;
    const question = (change: object) => loading(QUESTIONS_FILE, loadQuestions, change, quoted);

    it('that says what of an excerpt is in doubt quotes the excerpt, or the reader would see no question', () => {
        for (const excerpt of [undefined, '', ' ', 5]) expect(question({ excerpt })).toThrow('quotes no excerpt, so the reader would mark none');
        // One about a page and no excerpt says neither
        expect(question({ excerpt: undefined, concerns: undefined })).not.toThrow();
        expect(question({ excerpt: '', concerns: undefined })).toThrow('quotes no excerpt');
    });

    it('states its question, which the reader is shown', () => {
        for (const text of [undefined, ' ']) expect(question({ question: text })).toThrow('no question');
    });
});

describe('a verified transform', () => {
    const verified = (change: object) => loading(VERIFIED_TRANSFORMS_FILE, loadVerifiedTransforms, change);

    it('is refused for an unknown verdict, never read as "keep"', () => {
        for (const verdict of ['Apply', 'aply', undefined]) expect(verified({ verdict })).toThrow(`verdict ${JSON.stringify(verdict)} is not one of apply, keep`);
        for (const verdict of ['apply', 'keep']) expect(verified({ verdict })).not.toThrow();
    });

    it('says which page was read, when, and what it shows', () => {
        expect(verified({ item: 'nowhere', leaf: '104' })).toThrow('item "nowhere" is not a scan part; leaf "104" is not a leaf number');
        expect(verified({ note: '', reviewed: '14 Nov 2026' })).toThrow('no note; reviewed is not a YYYY-MM-DD date');
    });
});

describe('who read a page', () => {
    it('is "ai", "human" or not said, since it decides whether the reader is told a person read it', () => {
        for (const reviewerKind of ['Human', 'person', '', null]) expect(loading(PAGE_REVIEWS_FILE, loadPageReviews, { reviewerKind })).toThrow(`reviewerKind ${JSON.stringify(reviewerKind)} is not one of ai, human`);
        for (const reviewerKind of ['ai', 'human']) expect(loading(PAGE_REVIEWS_FILE, loadPageReviews, { reviewerKind })).not.toThrow();
        expect(loading(CORRECTIONS_FILE, loadCorrections, { reviewer: 'Human' })).toThrow('reviewer "Human" is not one of ai, human');
        expect(loading(CORRECTIONS_FILE, loadCorrections, { reviewer: 'human' })).not.toThrow();
    });
});

describe('a recorded page reading', () => {
    it('names its scan, leaf, reviewer, date and note, whichever file it is in', () => {
        expect(loading(JOINS_FILE, loadJoins, { reviewer: '', reviewed: '21 Dec 2026', note: ' ' })).toThrow('no reviewer; no note; reviewed is not a YYYY-MM-DD date');
        expect(loading(JOINS_FILE, loadJoins, { item: 'nowhere', leaf: '180' })).toThrow('item "nowhere" is not a scan part; leaf "180" is not a leaf number');
        expect(loading(CORRECTIONS_FILE, loadCorrections, { leaf: undefined })).toThrow('leaf undefined is not a leaf number');
        expect(loading(LINE_CORRECTIONS_FILE, loadLineCorrections, { restores: '1200' })).toThrow('restores "1200" is not a line\'s y');
        expect(loading(FOOTNOTE_LINES_FILE, loadFootnoteLines, { y: undefined })).toThrow('y undefined is not a line\'s y');
    });

    it('of a versification note names a chapter of a Gospel and its verses', () => {
        const note = { gospel: 'Matt', chapter: 5, verses: [15, 16], item: 'catenaaureacomme00thomuoft', leaf: 185, note: 'no lemma block for verses 15-16' };
        const load = (change: object) => () => loadVersificationNotes(written([{ ...note, ...change }]));
        expect(load({})()).toEqual([note]);
        expect(load({ gospel: 'Mat' })).toThrow('versification note 1 (Mat 5): "Mat" 5 is not a chapter of a Gospel');
        expect(load({ chapter: 29 })).toThrow('"Matt" 29 is not a chapter of a Gospel');
        expect(load({ verses: '15' })).toThrow('verses is not a list of verse numbers');
        expect(load({ leaf: '185', note: '' })).toThrow('leaf "185" is not a leaf number; no note');
        expect(load({ verse: [15] })).toThrow('"verse" is not a field it can have');
    });
});
