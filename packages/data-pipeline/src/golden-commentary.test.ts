/**
 * Golden rendering checks for commentary (issues #85, #500): nothing an
 * importer wrote as markup may reach the reader as text, and nothing it
 * escaped may go missing.
 *
 * The sample in tests/fixtures is real text of the accepted Catena Aurea
 * corpus and is checked everywhere; CommentaryContent.dom.test.ts renders
 * the same sample through the component. Every entry of a whole corpus is
 * checked wherever the pipeline has written one (data/processed is
 * gitignored), and skipped cleanly elsewhere, as golden-texts.test.ts does
 * for the translations.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { commentaryBlockKeys, commentaryEntryProblem, type CommentaryExcerptMeta, type CommentarySourceLocator, type RawCommentaryEntry } from '@codex-scriptura/core';
import { sha256String } from './core/checksums.js';
import { dataDir } from './core/paths.js';
import { intendedText, renderingProblems } from './core/commentary-rendering.js';
import { GOLDEN_DATA_REQUIRED } from './core/golden.js';
import { getResourceDefinition } from './core/resource-registry.js';
import { unicodeAnomalies } from './catena-unicode-report.js';

type SampleBlock = { markdown: string; tag: string; runs: [kind: string, text: string][]; record?: CommentaryExcerptMeta };
type Sample = { entry: string; startRef: string; endRef: string; heading?: string; source: CommentarySourceLocator; blocks: SampleBlock[] };
type SampleFile = { resource: string; corpus: { sha256: string; entries: number }; samples: Sample[] };

const processedDir = path.join(dataDir, 'processed');
const sample = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../tests/fixtures/catena-aurea-sample.json'), 'utf-8')) as SampleFile;

describe(`golden sample - ${sample.resource}`, () => {
    it('holds blocks and records that still make valid entries', () => {
        for (const s of sample.samples) {
            const entry = { id: s.entry, startRef: s.startRef, endRef: s.endRef, heading: s.heading, content: s.blocks.map((b) => b.markdown).join('\n\n'), source: s.source, excerpts: s.blocks.flatMap((b) => (b.record ? [b.record] : [])) };
            expect(commentaryEntryProblem(entry), s.entry).toBeNull();
        }
    });

    for (const s of sample.samples) {
        it(`${s.entry} reaches the reader as its stored text means`, () => {
            for (const b of s.blocks) {
                // The expected rendering in the fixture and the reading of the stored text agree, and the parser shows exactly that
                expect(b.runs.map(([, text]) => text).join('')).toBe(intendedText(b.markdown));
                expect(renderingProblems(b.markdown)).toEqual([]);
            }
        });
    }
});

const corpora = fs.existsSync(processedDir) ? fs.readdirSync(processedDir).filter((f) => /^commentary-[a-z0-9-]+\.json$/.test(f)).sort() : [];

it.runIf(GOLDEN_DATA_REQUIRED)(`the pipeline wrote the ${sample.resource} corpus`, () => expect(corpora).toContain(`commentary-${sample.resource}.json`));

describe.runIf(corpora.length > 0)('every entry of every commentary corpus the pipeline has written', () => {
    for (const file of corpora) {
        it(`${file} holds no markup the reader would see as text`, () => {
            const entries = JSON.parse(fs.readFileSync(path.join(processedDir, file), 'utf-8')) as RawCommentaryEntry[];
            expect(entries.length).toBeGreaterThan(0);
            expect(entries.flatMap((e) => renderingProblems(e.content).map((p) => `${e.id}: ${p}`))).toEqual([]);
        });
    }
});

const corpusFile = path.join(processedDir, `commentary-${sample.resource}.json`);
const corpusText = fs.existsSync(corpusFile) ? fs.readFileSync(corpusFile, 'utf-8') : '';
// The sample is a copy of one accepted corpus. After a correction changes the corpus it stays what it was, so it is only compared with the version it was copied from.
const sameCorpus = corpusText !== '' && sha256String(corpusText) === sample.corpus.sha256;

describe.runIf(sameCorpus)(`golden sample - ${sample.resource} against the corpus it was copied from`, () => {
    // Guarded: a skipped describe body still executes during collection.
    const byId = new Map((sameCorpus ? (JSON.parse(corpusText) as RawCommentaryEntry[]) : []).map((e) => [e.id, e]));

    it('is the text, the records and the scan locators of that corpus, unchanged', () => {
        expect(byId.size).toBe(sample.corpus.entries);
        for (const s of sample.samples) {
            const entry = byId.get(s.entry);
            expect(entry, s.entry).toBeDefined();
            expect({ startRef: entry!.startRef, endRef: entry!.endRef, heading: entry!.heading, source: entry!.source }).toEqual({ startRef: s.startRef, endRef: s.endRef, heading: s.heading, source: s.source });
            const stored = entry!.content.split('\n\n');
            const keys = commentaryBlockKeys(entry!.content);
            const records = new Map((entry!.excerpts ?? []).map((x) => [x.key, x]));
            for (const b of s.blocks) {
                const at = stored.indexOf(b.markdown);
                expect(at, `${s.entry}: ${b.markdown.slice(0, 40)}`).toBeGreaterThanOrEqual(0);
                expect(records.get(keys[at])).toEqual(b.record);
            }
        }
    });
});

// Issue #541: the edition prints Matthew 15:39 and 16:1-4 as one lemma with one chain, so the corpus holds that passage
// once, over both chapters, and no lemma anywhere stands without commentary. How the app stores and reads it is
// checked in packages/db/src/commentary.golden.test.ts.
describe.runIf(corpusText !== '')(`${sample.resource}: the passage Matthew 15:39-16:4`, () => {
    const entries = corpusText ? (JSON.parse(corpusText) as RawCommentaryEntry[]) : [];

    it('is one entry over both chapters, its lemma both verses\' and its chain opening on 15:39', () => {
        const found = entries.filter((e) => e.id === 'catena-matt-15-39-16-4');
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ startRef: 'Matt.15.39', endRef: 'Matt.16.4', heading: 'Matthew 15:39-16:4' });
        const [lemma, first] = found[0].content.split('\n\n');
        expect(lemma).toMatch(/^> And he sent away the multitude, and took ship, and came into the coasts of Magdala\. The Pharisees also with the Sadducees came/);
        expect(lemma).toMatch(/And he left them, and departed\.$/);
        expect(first).toMatch(/^\*\*Chrysostom\.\*\* As the Lord sent the multitudes away/);
        expect(entries.filter((e) => e.id === 'catena-matt-15-39' || e.id === 'catena-matt-16-1-4')).toEqual([]);
    });

    it('leaves no lemma without commentary under it', () => {
        const bare = entries.filter((e) => e.content.split('\n\n')[0].startsWith('>') && !e.content.split('\n\n').some((p) => p.startsWith('**')));
        expect(bare.map((e) => e.id)).toEqual([]);
    });
});

// Issue #546: the edition prints Matthew 5:14 alone as the lemma, and the chain under it comments on 5:15 and 5:16.
// The passage answers for 5:14-16 in navigation and keeps the printed verses as its lemma range.
describe.runIf(corpusText !== '')(`${sample.resource}: the passage Matthew 5:14-16`, () => {
    const entries = corpusText ? (JSON.parse(corpusText) as RawCommentaryEntry[]) : [];

    it('answers for 5:14-16, prints its lemma as the edition does, and is the only entry with a lemma range', () => {
        const found = entries.filter((e) => e.id === 'catena-matt-5-14-16');
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ startRef: 'Matt.5.14', endRef: 'Matt.5.16', heading: 'Matthew 5:14-16', lemmaRange: { startRef: 'Matt.5.14', endRef: 'Matt.5.14' } });
        const paragraphs = found[0].content.split('\n\n');
        expect(paragraphs[0]).toBe('> Ye are the light of the world. A city that is set on an hill cannot be hid.');
        expect(paragraphs.filter((p) => p.startsWith('**'))).toHaveLength(26);
        expect(paragraphs.find((p) => p.startsWith('**Pseudo-Chrysostom.** How Christ manifests His saints'))).toBeDefined();
        expect(entries.filter((e) => e.lemmaRange).map((e) => e.id)).toEqual(['catena-matt-5-14-16']);
        expect(entries.filter((e) => e.id === 'catena-matt-5-14')).toEqual([]);
    });

    // Issue #588: the OCR read the italic "house" of printed page 165 as "louse"
    it('has Augustine say the house, as the page prints it', () => {
        const paragraphs = entries.find((e) => e.id === 'catena-matt-5-14-16')!.content.split('\n\n');
        expect(paragraphs.filter((p) => p.startsWith('**'))[21]).toMatch(/^\*\*Augustine\.\*\* For it is not absurd if any one will understand the house to be the Church\. Or, the house may be the world itself/);
    });
});

// Issue #429: the edition prints Greek and Hebrew and the OCR can read neither. What the reader is told of the text, in
// the credits and in the commentary panel, is the resource's description, so it says so for as long as that is true.
describe.runIf(corpusText !== '')(`${sample.resource}: what the reader is told it lacks`, () => {
    it('says the Greek and Hebrew are not reproduced while a letter of the wrong script stands in it or no Hebrew does', () => {
        const wrongScript = unicodeAnomalies(JSON.parse(corpusText) as RawCommentaryEntry[]).filter((f) => f.kind !== 'symbol');
        const lacks = wrongScript.length > 0 || !/\p{Script=Hebrew}/u.test(corpusText);
        const says = getResourceDefinition(sample.resource).description!.includes('Greek and Hebrew words are not reproduced');
        expect({ lacks, says }).not.toEqual({ lacks: true, says: false });
    });
});
