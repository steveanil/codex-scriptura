import { describe, expect, it } from 'vitest';
import { BOOKS, bookDisplayName, bookShortName } from './books.js';

describe('bookDisplayName', () => {
    it('gives the full name for an OSIS id, name or abbreviation', () => {
        expect(bookDisplayName('1John')).toBe('1 John');
        expect(bookDisplayName('Ps')).toBe('Psalms');
        expect(bookDisplayName('genesis')).toBe('Genesis');
    });

    it('falls back to the query for an unknown book', () => {
        expect(bookDisplayName('Enoch')).toBe('Enoch');
    });
});

describe('bookShortName', () => {
    it('gives the abbreviation, with a space after a leading digit', () => {
        expect(bookShortName('Matt')).toBe('Matt');
        expect(bookShortName('Ps')).toBe('Ps');
        expect(bookShortName('Song')).toBe('Song');
        expect(bookShortName('1Thess')).toBe('1 Thess');
        expect(bookShortName('2Chr')).toBe('2 Chr');
        expect(bookShortName('Song of Solomon')).toBe('Song');
    });

    it('holds for every book in the list', () => {
        for (const book of BOOKS) {
            const short = bookShortName(book.osisId);
            const digit = /^\d/.test(book.abbrev);
            expect(short).toBe(digit ? `${book.abbrev[0]} ${book.abbrev.slice(1)}` : book.abbrev);
            expect(short.length).toBeLessThanOrEqual(book.abbrev.length + (digit ? 1 : 0));
            expect(short.length).toBeLessThanOrEqual(book.name.length);
        }
    });

    it('falls back to the query for an unknown book, as bookDisplayName does', () => {
        expect(bookShortName('Enoch')).toBe('Enoch');
        expect(bookShortName('Enoch')).toBe(bookDisplayName('Enoch'));
    });
});
