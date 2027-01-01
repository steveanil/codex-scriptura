import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RawVerse } from '@codex-scriptura/core';
import { importUsfx } from './import-usfx.js';
import { dropForeignNumbers, loadHebrewNumbering, type StrongsNumbering } from './strongs-numbering.js';

// Rows as morphhb's VerseMap.xml has them, and three Psalms: a title inside verse 1, a title that is verse 1, no title
const VERSE_MAP = `<verseMap>
    <verse wlc="1Kgs.22.21!b" kjv="1Kgs.22.22!a" type="partial"/>
    <verse wlc="1Sam.24.1" kjv="1Sam.23.29" type="full"/>
    <verse wlc="1Sam.24.2" kjv="1Sam.24.1" type="full"/>
    <verse wlc="Ps.51.2" kjv="Ps.51.1" type="full"/>
    <verse wlc="Ps.51.3" kjv="Ps.51.1" type="full"/>
    <verse wlc="Ps.51.4" kjv="Ps.51.2" type="full"/>
    <verse wlc="Ps.51.5" kjv="Ps.51.3" type="full"/>
</verseMap>`;
const PSALMS = `
    <verse osisID="Ps.90.1"><w lemma="8605">x</w> <w lemma="l/4872">x</w> <w lemma="430">x</w> <w lemma="136">x</w><note>KJV:Ps.90.1</note> <w lemma="136">x</w> <w lemma="4583">x</w></verse>
    <verse osisID="Ps.51.1"><w lemma="5329">x</w> <w lemma="1732">x</w></verse>
    <verse osisID="Ps.1.1"><w lemma="835">x</w> <w lemma="376">x</w></verse>`;

let texts: string;
let numbering: StrongsNumbering;
beforeAll(() => {
    texts = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-numbering-'));
    fs.mkdirSync(path.join(texts, 'morphhb'));
    fs.writeFileSync(path.join(texts, 'morphhb', 'VerseMap.xml'), VERSE_MAP);
    fs.writeFileSync(path.join(texts, 'morphhb', 'Ps.xml'), PSALMS);
    numbering = loadHebrewNumbering(texts);
});
afterAll(() => fs.rmSync(texts, { recursive: true, force: true }));

describe('numbers that follow the Hebrew verse numbering (issue #601)', () => {
    it('are all another verse\'s where the Hebrew verse of the same number is another one, a title, or runs into the next', () => {
        // The end of the shift too: English 51:3 is Hebrew 51:5, and Hebrew 24:1 is the last verse of English 23
        for (const id of ['Ps.51.1', 'Ps.51.2', 'Ps.51.3', '1Sam.24.1', '1Sam.24.2', '1Kgs.22.21']) expect(numbering.foreign(id), id).toBe('all');
    });

    it('are the verse\'s own everywhere else, the New Testament included', () => {
        for (const id of ['Ps.1.1', 'Gen.1.1', '1Sam.23.28', '1Kgs.22.22', 'John.3.16', 'Acts.19.41']) expect(numbering.foreign(id), id).toBeUndefined();
    });

    it('are the title\'s where a Psalm\'s verse 1 opens with it, except those the text has as well', () => {
        expect(numbering.foreign('Ps.90.1')).toEqual(new Set(['H8605', 'H4872', 'H430']));
    });

    it('stops the import when morphhb is not there', () => {
        expect(() => loadHebrewNumbering(path.join(texts, 'nowhere'))).toThrow(/Missing .*VerseMap\.xml.*fetch:originals/);
    });
});

describe('dropForeignNumbers', () => {
    const verse = (osisId: string, lemmas?: string, align?: string): RawVerse =>
        ({ translation: 'DBY', book: osisId.split('.')[0], chapter: 1, verse: 1, osisId, text: 'Lord, thou hast been our God', ...(lemmas ? { lemmas } : {}), ...(align ? { align } : {}) });

    it('empties a verse on another verse\'s numbers and leaves its text and every other verse as they were', () => {
        const own = verse('Ps.1.1', 'H835 H376', '[[0,4,"H835"]]');
        const verses = [verse('Ps.51.3', 'H2603 H430', '[[0,4,"H430"],[6,10,"H2603"]]'), own, verse('Ps.51.1')];
        expect(dropForeignNumbers(verses, numbering.foreign)).toEqual({ emptied: 1, trimmed: 0 });
        expect(verses[0]).toEqual(verse('Ps.51.3'));
        expect(verses[1]).toBe(own);
        expect(verses[1]).toEqual(verse('Ps.1.1', 'H835 H376', '[[0,4,"H835"]]'));
    });

    it('takes a title\'s numbers off the verse and off its words, and no others', () => {
        const verses = [verse('Ps.90.1', 'H136 H430 H4583', '[[0,4,"H136"],[21,24,"H430"],[25,28,"H430 H4583"]]')];
        expect(dropForeignNumbers(verses, numbering.foreign)).toEqual({ emptied: 0, trimmed: 1 });
        expect(verses[0]).toEqual(verse('Ps.90.1', 'H136 H4583', '[[0,4,"H136"],[25,28,"H4583"]]'));
    });
});

describe('a source declared to follow the Hebrew numbering', () => {
    const imported = (options: Parameters<typeof importUsfx>[3]): RawVerse[] => {
        const source = path.join(texts, 'dby.xml'), out = path.join(texts, 'out', 'dby.json');
        fs.writeFileSync(source, '<usfx><book id="PSA"><c id="51"/><v id="3"/><w s="H430">For</w> <w s="H6588">I</w> acknowledge<ve/><c id="52"/><v id="9"/><w s="H1">my</w> hope<ve/></book></usfx>');
        importUsfx(source, 'DBY', out, options);
        return JSON.parse(fs.readFileSync(out, 'utf-8'));
    };

    it('is imported without the numbers of another verse, and with morphhb in the record of what the run read', () => {
        const plain = imported({ notes: false });
        expect(plain[0]).toMatchObject({ osisId: 'Ps.51.3', lemmas: 'H430 H6588' });
        const { lemmas: _lemmas, align: _align, ...text } = plain[0];
        expect(imported({ notes: false, numbering })).toEqual([text, plain[1]]);
        const runs = JSON.parse(fs.readFileSync(path.join(texts, 'out', '_metadata', 'import-runs.json'), 'utf-8'));
        expect(runs.map((r: { sourceIds: string[]; inputFiles: string[] }) => [r.sourceIds, r.inputFiles.length])).toEqual([[['dby-text'], 1], [['dby-text', 'oshb-morphhb'], 3]]);
    });
});
