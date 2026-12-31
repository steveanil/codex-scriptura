/**
 * Strong's numbers a source put on the wrong verse (issue #601).
 *
 * eBible's DBY gives every verse the numbers of the Hebrew-Bible verse with the same number. Where the Hebrew counts
 * differently (a Psalm's title is its first verse, Joel 3:1 is Joel 2:28) they are another verse's. Such a verse keeps
 * none: its words were matched to the wrong text, so moving the numbers to their verse would not say which words they
 * belong to there. Five verses of the DBY, whose Hebrew counterpart runs over an English boundary, had numbers partly
 * their own (27 of 33) and keep none either; they are not worth a second rule.
 *
 * The verses are emptied by the map alone, not by looking at their numbers. golden-strongs.test.ts holds the raw source
 * to the declaration, so that it cannot outlive a repair.
 *
 * A Psalm title that shares verse 1 with the text ("A Psalm of David. The LORD is my shepherd") costs only the numbers
 * the Hebrew has in the title alone, because the source tagged the text after it as well.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { RawVerse } from '@codex-scriptura/core';
import { bhsToCanonical, parseVerseMap, type VerseMapData } from '../core/bhs-versification.js';
import { opensWithTitle, parseMorphhbBook, type WlcVerse } from './derive-strongs.js';

/** The numbers on a verse that are not its own: all of them, some, or none. */
export type ForeignNumbers = (osisId: string) => 'all' | ReadonlySet<string> | undefined;

/** A numbering an importer can hold a source's tagging against, with what it was read from. */
export type StrongsNumbering = { foreign: ForeignNumbers; sourceId: string; inputFiles: string[] };

/** What is foreign in a source that numbers its tagging as the Hebrew Bible does. `psalms` is morphhb's text of the book. */
export function foreignByHebrewNumbering(map: VerseMapData, psalms: WlcVerse[]): ForeignNumbers {
    const titles = new Map(psalms.filter(opensWithTitle).map((v) => {
        const text = new Set(v.segments.flatMap((s) => s.tokens));
        return [v.osisId, new Set(v.preNote.filter((id) => !text.has(id)))];
    }));
    return (osisId) => {
        const verses = bhsToCanonical(osisId, map);
        return verses.length === 1 && verses[0] === osisId ? titles.get(osisId) : 'all';
    };
}

/** Take the foreign numbers off the records, and off the words aligned to them. Every other record stays the same object. */
export function dropForeignNumbers(verses: RawVerse[], foreign: ForeignNumbers): { emptied: number; trimmed: number } {
    const stats = { emptied: 0, trimmed: 0 };
    for (const v of verses) {
        if (!v.lemmas) continue;
        const drop = foreign(v.osisId);
        if (!drop) continue;
        const own = (numbers: string) => (drop === 'all' ? '' : numbers.split(' ').filter((id) => !drop.has(id)).join(' '));
        const lemmas = own(v.lemmas);
        if (lemmas === v.lemmas) continue;
        const spans = (JSON.parse(v.align ?? '[]') as [number, number, string][])
            .map(([start, end, numbers]) => [start, end, own(numbers)] as const)
            .filter(([, , numbers]) => numbers);
        if (lemmas) v.lemmas = lemmas;
        else delete v.lemmas;
        if (spans.length > 0) v.align = JSON.stringify(spans);
        else delete v.align;
        stats[lemmas ? 'trimmed' : 'emptied']++;
    }
    return stats;
}

/** Read the numbering from morphhb. Throws where it is missing: the importer would ship numbers on the wrong verses. */
export function loadHebrewNumbering(textsDir: string): StrongsNumbering {
    const inputFiles = ['VerseMap.xml', 'Ps.xml'].map((file) => path.join(textsDir, 'morphhb', file));
    const [verseMap, psalms] = inputFiles.map((file) => {
        if (!fs.existsSync(file)) throw new Error(`[strongs-numbering] Missing ${file}. Run: pnpm run fetch:originals`);
        return fs.readFileSync(file, 'utf-8');
    });
    return { foreign: foreignByHebrewNumbering(parseVerseMap(verseMap), parseMorphhbBook(psalms)), sourceId: 'oshb-morphhb', inputFiles };
}
