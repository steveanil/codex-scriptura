/**
 * Golden tests of the typed cross-references (issue #283): UBS numbers the
 * Hebrew Bible as the BHS does, and a verse pair of theirs has to land on
 * the English verses it is about. They read data/processed and the UBS and
 * morphhb source files, skip where the pipeline has not run, and fail on a
 * missing file when GOLDEN_REQUIRE_DATA is set.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { CrossReference } from '@codex-scriptura/core';
import { dataDir } from './core/paths.js';
import { GOLDEN_DATA_REQUIRED } from './core/golden.js';
import { bhsToCanonical, parseVerseMap, type VerseMapData } from './core/bhs-versification.js';
import { MORPHHB_BOOKS, parseMorphhbBook } from './importers/derive-strongs.js';
import { buildTypeOverlay, lookupOverlay, type TypeOverlay } from './importers/parse-typed-overlays.js';

const texts = path.join(dataDir, 'texts');
const morphhb = path.join(texts, 'morphhb');
const FILES = {
    processed: path.join(dataDir, 'processed', 'cross-references.json'),
    otnt: path.join(texts, 'typed-crossrefs', 'otnt-reference-map.js'),
    ubs: path.join(texts, 'typed-crossrefs', 'ParallelPassages.xml'),
    verseMap: path.join(morphhb, 'VerseMap.xml'),
};
const available = Object.values(FILES).every((f) => fs.existsSync(f));

it.runIf(GOLDEN_DATA_REQUIRED)('the cross-references and their sources are there', () => {
    for (const f of Object.values(FILES)) expect(fs.existsSync(f), f).toBe(true);
});

describe.runIf(available)('golden cross-references', () => {
    let records: Map<string, CrossReference>;
    let verseMap: VerseMapData;
    let overlay: TypeOverlay;

    beforeAll(() => {
        records = new Map((JSON.parse(fs.readFileSync(FILES.processed, 'utf-8')) as CrossReference[]).map((r) => [r.id, r]));
        verseMap = parseVerseMap(fs.readFileSync(FILES.verseMap, 'utf-8'));
        overlay = buildTypeOverlay(FILES.otnt, FILES.ubs, (osisId) => bhsToCanonical(osisId, verseMap));
    }, 60_000);

    it.each([
        ['John.2.17', 'Ps.69.9'],
        ['John.19.24', 'Ps.22.18'],
        ['Mark.15.34', 'Ps.22.1'],
        ['Matt.12.40', 'Jonah.1.17'],
        ['Rom.3.12', 'Ps.53.3'],
    ])('%s quotes %s', (nt, ot) => {
        expect(records.get(`${nt}→${ot}`)?.type).toBe('quotation');
        expect(lookupOverlay(overlay, nt, ot)).toEqual({ type: 'quotation', level: 'verse' });
    });

    it('Matt 27:46 and Ps 22:1 are a verse pair of UBS, not only a pair of chapters', () => {
        expect(lookupOverlay(overlay, 'Matt.27.46', 'Ps.22.1')).toEqual({ type: 'quotation', level: 'verse' });
    });

    it('a song of David in two books is a parallel, verse for verse', () => {
        for (const [ps, sam] of [[6, 7], [16, 17], [30, 31], [46, 47], [50, 51]]) {
            expect(records.get(`Ps.18.${ps}→2Sam.22.${sam}`)?.type, `Ps 18:${ps}`).toBe('parallel');
        }
    });

    it('UBS references without one English verse are these and make no pair', () => {
        expect(overlay.stats.ubsUnplaced).toEqual([
            { reference: 'PSA 18:1', verses: [] },
            { reference: '1KI 22:21', verses: ['1Kgs.22.21', '1Kgs.22.22'] },
            { reference: 'PSA 53:1', verses: [] },
        ]);
    });

    it('the lookup agrees with the boundary notes morphhb prints inside its verses', () => {
        let noted = 0;
        for (const book of MORPHHB_BOOKS) {
            for (const v of parseMorphhbBook(fs.readFileSync(path.join(morphhb, `${book}.xml`), 'utf-8'))) {
                if (v.segments.length === 0) continue;
                noted++;
                // What stands before the first note belongs to the verse's own number or the one before, unless it is a Psalm title
                const title = /^Ps\.\d+\.1$/.test(v.osisId) && v.segments[0].kjv === v.osisId;
                const before = v.preNote.length > 0 && !title ? [verseMap.preNoteHome.get(v.osisId) ?? v.osisId] : [];
                expect(bhsToCanonical(v.osisId, verseMap), v.osisId).toEqual([...new Set([...before, ...v.segments.map((s) => s.kjv)])]);
            }
        }
        expect(noted).toBeGreaterThan(2000);
    }, 60_000);
});
