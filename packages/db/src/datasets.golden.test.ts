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
import type { RawVerse, Translation } from '@codex-scriptura/core';
import { translationInstallPlan } from './datasets';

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
