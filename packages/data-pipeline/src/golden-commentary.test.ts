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

import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { commentaryBlockKeys, commentaryEntryProblem, toCommentaryEntry, type CommentaryExcerptMeta, type CommentarySourceLocator, type DatasetManifestEntry, type RawCommentaryEntry } from '@codex-scriptura/core';
import { db, commentaryPlan, getCommentaryForChapter, installDatasetStream, singlePart } from '@codex-scriptura/db';
import { sha256String } from './core/checksums.js';
import { dataDir } from './core/paths.js';
import { intendedText, renderingProblems } from './core/commentary-rendering.js';
import { GOLDEN_DATA_REQUIRED } from './core/golden.js';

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

// Issue #541: the edition prints Matthew 15:39 and 16:1-4 as one lemma with one chain. Installed as the app installs it,
// the corpus holds that passage as one row, which both chapters return, and no lemma anywhere stands without commentary.
describe.runIf(corpusText !== '')(`${sample.resource}: the passage Matthew 15:39-16:4, as the app stores and reads it`, () => {
    const entries = corpusText ? (JSON.parse(corpusText) as RawCommentaryEntry[]) : [];
    const id = 'catena-matt-15-39-16-4';

    it('is one stored row that Matthew 15 returns last and Matthew 16 first, opening with the chain on 15:39', async () => {
        const manifest = { id: `commentary:${sample.resource}`, version: 'golden', contentHash: '0'.repeat(64), recordCount: entries.length, files: ['x.json'], resourceId: sample.resource, contentFormat: 'codex-commentary-markdown/1' } as DatasetManifestEntry;
        await installDatasetStream(manifest, commentaryPlan(sample.resource), singlePart(entries.map((e) => toCommentaryEntry(e, sample.resource))), undefined, sample.resource);
        expect(await db.commentaryEntries.count()).toBe(entries.length);
        expect(await db.commentaryEntries.where('[resourceId+id]').equals([sample.resource, id]).count()).toBe(1);
        const ch15 = await getCommentaryForChapter('Matt', 15, sample.resource);
        const ch16 = await getCommentaryForChapter('Matt', 16, sample.resource);
        expect(ch15.at(-1)!.id).toBe(id);
        expect(ch16[0].id).toBe(id);
        expect(ch16[0]).toEqual(ch15.at(-1));
        expect(ch16[0]).toMatchObject({ startRef: 'Matt.15.39', endRef: 'Matt.16.4', heading: 'Matthew 15:39-16:4', chapters: ['Matt.15', 'Matt.16'] });
        const [lemma, first] = ch16[0].content.split('\n\n');
        expect(lemma).toMatch(/^> And he sent away the multitude, and took ship, and came into the coasts of Magdala\. The Pharisees also with the Sadducees came/);
        expect(lemma).toMatch(/And he left them, and departed\.$/);
        expect(first).toMatch(/^\*\*Chrysostom\.\*\* As the Lord sent the multitudes away/);
        // The two blocks it was made from are gone, so no chapter lists the passage twice
        expect([...ch15, ...ch16].filter((e) => e.id === 'catena-matt-15-39' || e.id === 'catena-matt-16-1-4')).toEqual([]);
    });

    it('leaves no lemma without commentary under it', () => {
        const bare = entries.filter((e) => e.content.split('\n\n')[0].startsWith('>') && !e.content.split('\n\n').some((p) => p.startsWith('**')));
        expect(bare.map((e) => e.id)).toEqual([]);
    });
});
