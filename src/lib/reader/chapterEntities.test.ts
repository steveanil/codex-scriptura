import { describe, expect, it } from 'vitest';
import { chapterEntities, type EntityRead } from './chapterEntities';

const known = { datasets: 'installed', read: 'done', found: 0, loading: false, verses: 31 } as const;

describe('chapterEntities', () => {
    it('says that none are recorded only when all is installed, read without a failure and empty, for the text on screen', () => {
        const claims: unknown[] = [];
        for (const datasets of ['installed', 'loading', 'failed', 'absent'] as const) {
            for (const read of ['reading', 'done', 'failed'] satisfies EntityRead[]) {
                for (const found of [0, 7]) for (const loading of [false, true]) for (const verses of [0, 31]) {
                    const of = { datasets, read, found, loading, verses };
                    if (/^No people/.test(chapterEntities(of).says)) claims.push(of);
                }
            }
        }
        expect(claims).toEqual([known]);
    });

    it('gives the count on the way to another chapter, and none while a read is under way or after one that failed', () => {
        expect(chapterEntities({ ...known, found: 51, loading: true })).toEqual({ count: 51, says: '51 people, places and events in this chapter' });
        expect(chapterEntities({ ...known, found: 51, read: 'reading' })).toEqual({ count: null, says: 'Reading the people, places and events of this chapter' });
        expect(chapterEntities({ ...known, found: 51, read: 'failed' })).toMatchObject({ count: null, failed: true });
    });

    it('names what is in the way while the datasets are not all there', () => {
        const says = (datasets: 'loading' | 'failed' | 'absent') => chapterEntities({ ...known, datasets });
        expect(says('loading')).toEqual({ count: null, says: 'People, places and events are still being installed' });
        expect(says('failed')).toEqual({ count: null, says: 'People, places and events could not be installed' });
        expect(says('absent')).toEqual({ count: null, says: 'This library does not include people, places and events' });
    });

    it('a pane with no text on screen claims nothing about the chapter', () => {
        expect(chapterEntities({ ...known, verses: 0 })).toEqual({ count: 0, says: 'No text is on screen for this chapter' });
    });
});
