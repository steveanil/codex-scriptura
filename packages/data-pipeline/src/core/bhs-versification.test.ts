import { describe, it, expect } from 'vitest';
import { bhsToCanonical, parseVerseMap } from './bhs-versification.js';

describe('parseVerseMap', () => {
    const xml = `
        <verseMap>
            <verse wlc="Gen.32.1" kjv="Gen.31.55" type="full"/>
            <verse wlc="1Kgs.18.34!a" kjv="1Kgs.18.33!b" type="partial"/>
            <verse wlc="Isa.63.19!b" kjv="Isa.64.1" type="partial"/>
        </verseMap>`;

    it('strips markers and records claimed targets', () => {
        const vm = parseVerseMap(xml);
        expect(vm.wholeVerse.get('Gen.32.1')).toEqual(['Gen.31.55']);
        expect(vm.wholeVerse.get('1Kgs.18.34')).toEqual(['1Kgs.18.33']);
        expect(vm.claimed.has('Gen.31.55')).toBe(true);
        expect(vm.claimed.has('Isa.64.1')).toBe(true);
    });

    it('records pre-note homes only for WLC-side !a entries', () => {
        const vm = parseVerseMap(xml);
        // "1Kgs.18.34!a" - the first part of WLC 18.34 belongs to 18.33.
        expect(vm.preNoteHome.get('1Kgs.18.34')).toBe('1Kgs.18.33');
        // "Isa.63.19!b" - the first part stays at 63.19 (identity default).
        expect(vm.preNoteHome.has('Isa.63.19')).toBe(false);
    });

    it('flags explicitly-mapped second title verses via shared KJV targets (issue #176)', () => {
        // Real VerseMap shape for a two-verse Hebrew superscription: both
        // the second title verse AND the first content verse map to English
        // verse 1. The earlier claimant is the title.
        const vm = parseVerseMap(`
            <verseMap>
                <verse wlc="Ps.51.2" kjv="Ps.51.1" type="full"/>
                <verse wlc="Ps.51.3" kjv="Ps.51.1" type="full"/>
                <verse wlc="Ps.51.4" kjv="Ps.51.2" type="full"/>
                <verse wlc="Ps.3.2" kjv="Ps.3.1" type="full"/>
                <verse wlc="Num.25.19" kjv="Num.26.1" type="full"/>
            </verseMap>`);
        expect(vm.titleVerses).toEqual(new Set(['Ps.51.2']));
    });
});

describe('bhsToCanonical', () => {
    // Rows as VerseMap.xml has them
    const map = parseVerseMap(`
        <verseMap>
            <verse wlc="Gen.32.1" kjv="Gen.31.55" type="full"/>
            <verse wlc="Num.25.19" kjv="Num.26.1" type="full"/>
            <verse wlc="1Kgs.18.34!a" kjv="1Kgs.18.33!b" type="partial"/>
            <verse wlc="1Kgs.22.21!b" kjv="1Kgs.22.22!a" type="partial"/>
            <verse wlc="1Kgs.22.44" kjv="1Kgs.22.43!b" type="partial"/>
            <verse wlc="Ps.13.6!a" kjv="Ps.13.5" type="partial"/>
            <verse wlc="Ps.13.6!b" kjv="Ps.13.6" type="partial"/>
            <verse wlc="Ps.22.2" kjv="Ps.22.1" type="full"/>
            <verse wlc="Ps.51.2" kjv="Ps.51.1" type="full"/>
            <verse wlc="Ps.51.3" kjv="Ps.51.1" type="full"/>
            <verse wlc="Joel.3.1" kjv="Joel.2.28" type="full"/>
            <verse wlc="Mal.3.19" kjv="Mal.4.1" type="full"/>
        </verseMap>`);
    const to = (ref: string) => bhsToCanonical(ref, map);

    it('gives the English verse of a verse numbered differently', () => {
        expect(to('Ps.22.2')).toEqual(['Ps.22.1']);
        expect(to('Joel.3.1')).toEqual(['Joel.2.28']);
        expect(to('Mal.3.19')).toEqual(['Mal.4.1']);
        expect(to('Gen.32.1')).toEqual(['Gen.31.55']);
        expect(to('Ps.51.3')).toEqual(['Ps.51.1']);
    });

    it('keeps the number of every verse the table does not list', () => {
        expect(to('Isa.7.14')).toEqual(['Isa.7.14']);
        expect(to('Ps.23.1')).toEqual(['Ps.23.1']);
        // English 26:1 takes in the end of Hebrew 25, and is still Hebrew 26:1
        expect(to('Num.26.1')).toEqual(['Num.26.1']);
    });

    it('gives none for a Psalm title the Hebrew numbers as a verse', () => {
        expect(to('Ps.22.1')).toEqual([]);
        expect(to('Ps.51.1')).toEqual([]);
        expect(to('Ps.51.2')).toEqual([]);
    });

    it('gives every English verse a Hebrew one runs over, in order', () => {
        expect(to('1Kgs.18.34')).toEqual(['1Kgs.18.33', '1Kgs.18.34']);
        expect(to('1Kgs.22.21')).toEqual(['1Kgs.22.21', '1Kgs.22.22']);
        expect(to('Ps.13.6')).toEqual(['Ps.13.5', 'Ps.13.6']);
    });

    it('gives one verse where a whole Hebrew verse is part of an English one', () => {
        expect(to('1Kgs.22.44')).toEqual(['1Kgs.22.43']);
    });
});
