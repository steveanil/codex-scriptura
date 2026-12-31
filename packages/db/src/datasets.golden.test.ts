/**
 * The install check against every verse we ship (issue #441). The browser
 * refuses a translation with one bad verse, so a rule that a shipped verse
 * breaks would keep that translation off every device. The texts number some
 * books differently (Additions to Esther is chapters 10 to 16 in the KJV and
 * 1 to 10 in the WEB, the Letter of Jeremiah is Baruch 6 or a book whose only
 * chapter is 6), which is why the check has no limits.
 *
 * Reads the pipeline's processed output and skips where there is none, like
 * the golden tests in packages/data-pipeline; GOLDEN_REQUIRE_DATA makes an
 * absent file fail instead.
 */

import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { CrossReference, LexiconEntry, RawVerse, Translation } from '@codex-scriptura/core';
import { db } from './database';
import { crossReferencePlan, lexiconPlan, translationInstallPlan } from './datasets';

describe.each(['KJV', 'OEB', 'WEB', 'BSB', 'ASV', 'YLT', 'DBY'])('golden install check - %s', (id) => {
    const filePath = path.resolve(import.meta.dirname, `../../../data/processed/${id.toLowerCase()}-verses.json`);
    const available = fs.existsSync(filePath);

    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('its verses were written by the pipeline', () => expect(available, filePath).toBe(true));

    it.runIf(available)('every verse may be installed, and names its translation', () => {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as RawVerse[];
        expect(raw.length).toBeGreaterThan(10_000);
        // What the seeder makes of a wire record (toVerseRecord in src/lib/seed.ts)
        const verses = raw.map(({ translation: _t, ...v }) => ({ ...v, id: `${id}.${v.osisId}`, translationId: id }));
        const plan = translationInstallPlan({ id } as Translation);
        expect(plan.refuse!()(verses)).toBeNull();
        expect(new Set(verses.map(plan.keyOf)).size).toBe(verses.length);
        expect(raw.filter((v) => v.translation !== id)).toEqual([]);
    });
});

// A receipt is written only when the device holds as many rows as were installed (issue #445), so a key that comes twice would never get one
describe('golden install check - every record has a key of its own', () => {
    const dir = path.resolve(import.meta.dirname, '../../../data/processed');
    const files = ['cross-references', 'persons', 'places', 'events', 'dictionary', 'genealogy', 'naves-topics', 'lexicon-hebrew', 'lexicon-greek', 'commentary-catena-aurea', 'strongs-index-kjv', 'strongs-index-web', 'strongs-index-dby', 'book-matrix', 'verse-degrees'];
    const available = files.filter((f) => fs.existsSync(path.join(dir, `${f}.json`)));
    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('all of them were written by the pipeline', () => expect(available).toEqual(files));
    it.runIf(available.length > 0).each(available)('%s', (file) => {
        const records = JSON.parse(fs.readFileSync(path.join(dir, `${file}.json`), 'utf-8')) as Array<{ id?: string; strongsId?: string; osisId?: string; from?: string; to?: string }>;
        const keys = records.map((r) => r.id ?? r.strongsId ?? r.osisId ?? (r.from && r.to && `${r.from}>${r.to}`));
        expect(keys).not.toContain(undefined);
        expect(new Set(keys).size).toBe(records.length);
    });
});

describe('golden install check - the cross-references', () => {
    const filePath = path.resolve(import.meta.dirname, '../../../data/processed/cross-references.json');
    const available = fs.existsSync(filePath);
    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('were written by the pipeline', () => expect(available).toBe(true));
    it.runIf(available)('each leads from a verse to a verse', () => {
        const records = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as CrossReference[];
        expect(records.length).toBeGreaterThan(250_000);
        expect(crossReferencePlan().refuse!()(records)).toBeNull();
    });
});

describe('golden install check - the lexicon', () => {
    const LANGUAGES = ['hebrew', 'greek'] as const;
    const fileOf = (language: string) => path.resolve(import.meta.dirname, `../../../data/processed/lexicon-${language}.json`);
    const available = LANGUAGES.every((l) => fs.existsSync(fileOf(l)));
    const shipped = (language: string) => JSON.parse(fs.readFileSync(fileOf(language), 'utf-8')) as LexiconEntry[];
    const count = (language: string) => db.lexicon.where('language').equals(language).count();

    it.runIf(!!process.env.GOLDEN_REQUIRE_DATA)('was written by the pipeline', () => expect(available).toBe(true));

    it.runIf(available).each(LANGUAGES)('every %s entry may be installed: its id starts with the letter of its language', (language) => {
        const entries = shipped(language);
        expect(entries.length).toBeGreaterThan(5_000);
        expect(lexiconPlan(language).refuse!()(entries)).toBeNull();
    });

    it.runIf(available).each([['hebrew', 'greek'], ['greek', 'hebrew']] as const)('clearing %s removes every row an earlier version installed for it, and none of the %s', async (language, other) => {
        await db.lexicon.clear();
        // As v0.4.3 wrote them: both files put into the one table
        for (const l of LANGUAGES) await db.lexicon.bulkPut(shipped(l));
        const kept = await count(other);
        await lexiconPlan(language).clear();
        expect([await count(language), await count(other)]).toEqual([0, kept]);
        expect(await db.lexicon.count()).toBe(kept);
    });
});
