import { describe, it, expect } from 'vitest';
import type { RawCommentaryEntry } from '@codex-scriptura/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CATENA_SCANS, scanMapProblem, assignUniqueIds, readScanPages, scanSourceKey, inSample } from './import-catena-aurea.js';
import { SOURCE_CHECKSUMS } from './core/source-checksums.js';
import { RAPIDOCR_FORMAT } from './importers/rapidocr-json.js';

const entry = (id: string, item: string): RawCommentaryEntry & { item: string } =>
    ({ id, item, startRef: 'John.1.14', endRef: 'John.1.14', content: 'x' });

describe('Catena scan map and corpus ids (issue #85)', () => {
    it('gives every chapter exactly one owning scan', () => {
        expect(scanMapProblem()).toBeNull();
        expect(scanMapProblem([...CATENA_SCANS, { item: 'dup', gospel: 'John', chapters: [10, 12], end: { leaf: 1 } }])).toMatch(/John.10 is owned by both/);
        const chapters = new Map<string, number>();
        for (const s of CATENA_SCANS) chapters.set(s.gospel, Math.max(chapters.get(s.gospel) ?? 0, s.chapters[1]));
        expect(Object.fromEntries(chapters)).toEqual({ Matt: 28, Mark: 16, Luke: 24, John: 21 });
    });

    it('suffixes only consecutive repeats of one scan, and refuses the same id from two places', () => {
        const ok = [entry('catena-john-1-13', 'a'), entry('catena-john-1-14', 'a'), entry('catena-john-1-14', 'a'), entry('catena-john-1-15', 'a')];
        assignUniqueIds(ok);
        expect(ok.map((e) => e.id)).toEqual(['catena-john-1-13', 'catena-john-1-14', 'catena-john-1-14_2', 'catena-john-1-15']);
        expect(() => assignUniqueIds([entry('catena-john-1-14', 'a'), entry('catena-john-1-14', 'b')])).toThrow(/duplicate entry catena-john-1-14: a and b/);
        expect(() => assignUniqueIds([entry('catena-john-1-14', 'a'), entry('catena-john-1-15', 'a'), entry('catena-john-1-14', 'a')])).toThrow(/not consecutive/);
    });
});

describe('where each part\'s commentary ends', () => {
    // Read from the page images on 2026-11-12. A change here must come from the scan, not from the OCR
    it('is declared for every part, with the last line named where the leaf prints more under it', () => {
        expect(CATENA_SCANS.map((s) => [s.item, s.end.leaf, s.end.line ?? null])).toEqual([
            ['catenaaureacomme00thomuoft', 425, null],
            ['a6788682p201thomuoft', 344, null],
            ['catenaaureacomme01thomuoft', 261, 'AMEN.'],
            ['catenaaureacomme02thomuoft', 360, null],
            ['a6788682p103thomuoft', 401, null],
            ['p2catenaaureacom03thomuoft', 418, 'Amen.'],
            ['catenaaureacomme04thomuoft', 373, null],
            ['a6788682p204thomuoft', 274, 'of them, seeing He is God over all, blessed for ever.'],
        ]);
    });
});

describe('scan parts and their bundles', () => {
    it('names an accepted page-image bundle for every part', () => {
        for (const s of CATENA_SCANS) {
            expect(scanSourceKey(s)).toBe(`catena/source/${s.item}_jp2.zip`);
            expect(SOURCE_CHECKSUMS[scanSourceKey(s)], scanSourceKey(s)).toBeDefined();
        }
    });

    it('reads a part only from OCR generated from the accepted bundle', () => {
        const scan = CATENA_SCANS[0];
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-'));
        fs.mkdirSync(path.join(dir, 'ocr'));
        const file = path.join(dir, 'ocr', `${scan.item}.rapidocr.json`);
        const page = { leaf: 3, width: 100, height: 100, rendered_width: 100, rendered_height: 100, lines: [{ x1: 1, y1: 1, x2: 9, y2: 9, score: 1, text: 'one', chars: [['o', 1, 3], ['n', 3, 6], ['e', 6, 9]] }] };
        fs.writeFileSync(file, JSON.stringify({ format: RAPIDOCR_FORMAT, item: scan.item, source: { file: 'x', sha256: 'stale' }, engine: {}, models: {}, config: {}, generator: { file: 'rapidocr_pages.py', sha256: 'g' }, bundle_leaves: [page.leaf], pages: [page] }));
        expect(() => readScanPages(scan, dir)).toThrow(/run ocr:catena/);
        fs.writeFileSync(file, JSON.stringify({ format: RAPIDOCR_FORMAT, item: scan.item, source: { file: 'x', sha256: SOURCE_CHECKSUMS[scanSourceKey(scan)].sha256 }, engine: {}, models: {}, config: {}, generator: { file: 'rapidocr_pages.py', sha256: 'g' }, bundle_leaves: [page.leaf], pages: [page] }));
        expect(readScanPages(scan, dir).map((p) => p.leaf)).toEqual([3]);
        fs.rmSync(dir, { recursive: true });
    });
});

describe('corrections the scan map cannot place', () => {
    it('are refused, each named, whether the item is mistyped or the chapter is another part\'s', async () => {
        const { correctionScopeProblems } = await import('./import-catena-aurea.js');
        const at = { item: 'catenaaureacomme00thomuoft', chapter: 3, verseStart: 4, verseEnd: 4, occurrence: 1, excerpt: 1, find: 'arid', replace: 'and', leaf: 60 };
        expect(correctionScopeProblems([at], [])).toEqual([]);
        const problems = correctionScopeProblems(
            [{ ...at, item: 'catenaaureacomme00thomouft' }, { ...at, chapter: 11 }],
            [{ item: 'a6788682p201thomuoft', leaf: 5, find: 'a', replace: 'b' }, { item: 'a6788682p201thomuof', leaf: 7, find: 'tbe', replace: 'the' }],
        );
        expect(problems).toHaveLength(3);
        expect(problems[0]).toContain('catenaaureacomme00thomouft 3:4-4');
        expect(problems[1]).toContain('chapter 11, which catenaaureacomme00thomuoft does not own (Matt 1-10)');
        expect(problems[2]).toContain('a6788682p201thomuof leaf 7');
    });

    it('do not exist in the correction files', async () => {
        const { correctionScopeProblems } = await import('./import-catena-aurea.js');
        const { loadCorrections, loadLineCorrections } = await import('./importers/catena-corrections.js');
        expect(loadCorrections().length).toBeGreaterThan(0);
        expect(loadLineCorrections().length).toBeGreaterThan(0);
        expect(correctionScopeProblems(loadCorrections(), loadLineCorrections())).toEqual([]);
    });
});

describe('a sample of chapters (issue #541)', () => {
    it('takes a passage over a chapter end when any chapter it touches is wanted', () => {
        const joined = { chapter: 15, verseStart: 39, endChapter: 16, verseEnd: 4 };
        const plain = { chapter: 16, verseStart: 5, verseEnd: 12 };
        expect(inSample(joined, 'Matt', new Set(['Matt.16']))).toBe(true);
        expect(inSample(joined, 'Matt', new Set(['Matt.15']))).toBe(true);
        expect(inSample(joined, 'Matt', new Set(['Matt.17']))).toBe(false);
        expect(inSample(joined, 'Mark', new Set(['Matt.16']))).toBe(false);
        expect(inSample(plain, 'Matt', new Set(['Matt.16']))).toBe(true);
        expect(inSample(plain, 'Matt', new Set(['Matt.15']))).toBe(false);
        expect(inSample(plain, 'Matt', undefined)).toBe(true);
    });
});
