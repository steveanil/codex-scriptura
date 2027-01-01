import { describe, expect, it } from 'vitest';
import { formatVersesForCopy } from './copy-verses';

describe('formatVersesForCopy', () => {
    it('single verse: text then reference line', () => {
        expect(formatVersesForCopy('Genesis', 1, 'KJV', [{ verse: 1, text: 'In the beginning ' }])).toBe(
            'In the beginning\nGenesis 1:1 (KJV)'
        );
    });

    it('contiguous run joins text and uses a range reference', () => {
        const out = formatVersesForCopy('John', 3, 'WEB', [
            { verse: 17, text: 'For God' },
            { verse: 16, text: 'so loved' },
        ]);
        expect(out).toBe('so loved For God\nJohn 3:16-17 (WEB)');
    });

    it('separate runs become separate blocks', () => {
        const out = formatVersesForCopy('Ps', 23, 'KJV', [
            { verse: 1, text: 'a' },
            { verse: 2, text: 'b' },
            { verse: 4, text: 'd' },
        ]);
        expect(out).toBe('a b\nPs 23:1-2 (KJV)\n\nd\nPs 23:4 (KJV)');
    });

    it('a passage over a number the edition leaves out is cited as one', () => {
        const verses = [{ verse: 20, text: 'a' }, { verse: 22, text: 'b' }];
        expect(formatVersesForCopy('Matthew', 17, 'BSB', verses, [20, 21, 22])).toBe('a b\nMatthew 17:20-22 (BSB)');
    });

    it('a verse the edition joins is cited whole, and the next one goes on from its end', () => {
        const out = formatVersesForCopy('Neh', 7, 'WEB', [
            { verse: 15, verseEnd: 16, text: 'ab' },
            { verse: 17, text: 'c' },
        ]);
        expect(out).toBe('ab c\nNeh 7:15-17 (WEB)');
        expect(formatVersesForCopy('Neh', 7, 'WEB', [{ verse: 15, verseEnd: 16, text: 'ab' }])).toBe('ab\nNeh 7:15-16 (WEB)');
    });
});
