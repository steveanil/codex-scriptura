import { describe, expect, it } from 'vitest';
import { parseSearchUrl, searchHref, type SearchUrlState } from './urlState';

const defaults = { translations: ['KJV'] };
const base: SearchUrlState = { query: '', mode: 'fulltext', topic: null, testament: 'all', translations: ['KJV'], variants: false };

function parse(href: string) {
    return parseSearchUrl(new URL(href, 'http://x').searchParams);
}

describe('searchHref', () => {
    it('writes plain /search for an empty Full Text search', () => {
        expect(searchHref(base, defaults)).toBe('/search');
    });

    it('always writes the mode beside a query', () => {
        expect(searchHref({ ...base, query: 'love' }, defaults)).toBe('/search?q=love&mode=fulltext');
    });

    it('writes only what differs from the defaults', () => {
        const href = searchHref(
            { ...base, query: 'love', mode: 'concordance', testament: 'NT', translations: ['KJV', 'WEB'], variants: true },
            defaults,
        );
        expect(href).toBe('/search?q=love&mode=concordance&testament=NT&translations=KJV%2CWEB&variants=1');
    });

    it('never writes the query of an Annotations search, only its mode and testament', () => {
        expect(searchHref({ ...base, query: '#grace', mode: 'annotations', testament: 'OT' }, defaults)).toBe(
            '/search?mode=annotations&testament=OT',
        );
        expect(searchHref({ ...base, query: 'my private note', mode: 'annotations' }, defaults)).toBe('/search?mode=annotations');
    });

    it('writes the topic only in Topics mode', () => {
        expect(searchHref({ ...base, query: 'love', topic: 'love' }, defaults)).toBe('/search?q=love&mode=fulltext');
        expect(searchHref({ ...base, query: 'love', mode: 'topics', topic: 'love' }, defaults)).toBe(
            '/search?q=love&mode=topics&topic=love',
        );
    });
});

describe('round trip', () => {
    const states: [string, SearchUrlState][] = [
        ['empty Full Text', base],
        ['Full Text phrase', { ...base, query: 'bread of life' }],
        ['Full Text single word', { ...base, query: 'love' }],
        ['Word Study single word', { ...base, query: 'love', mode: 'concordance' }],
        ['Word Study phrase', { ...base, query: 'living water', mode: 'concordance' }],
        ['Word Study Strong\'s number', { ...base, query: 'H7225', mode: 'concordance' }],
        ['Word Study with filters', { ...base, query: 'love', mode: 'concordance', testament: 'NT', variants: true }],
        ['empty Word Study', { ...base, mode: 'concordance' }],
        ['Topics list', { ...base, query: 'love', mode: 'topics' }],
        ['Topics with a topic open', { ...base, query: 'love', mode: 'topics', topic: 'love' }],
        ['Topics: typed query differs from the topic', { ...base, query: 'lov', mode: 'topics', topic: 'love' }],
        ['empty Topics', { ...base, mode: 'topics' }],
        ['empty Annotations', { ...base, mode: 'annotations' }],
        ['other translations', { ...base, query: 'grace', translations: ['WEB', 'ASV'] }],
        ['Apocrypha only', { ...base, query: 'wisdom', testament: 'AP' }],
        ['filters with no query', { ...base, testament: 'NT', translations: ['BSB'] }],
        ['characters that need escaping', { ...base, query: 'a & b = c?', mode: 'fulltext' }],
    ];

    it.each(states)('%s', (_name, state) => {
        const got = parse(searchHref(state, defaults));
        expect({ ...got, translations: got.translations ?? defaults.translations }).toEqual(state);
    });

    // Its query lives on the history entry instead (see the search page)
    it('Annotations by tag: everything but the query', () => {
        const state: SearchUrlState = { ...base, query: '#grace', mode: 'annotations', testament: 'OT' };
        const got = parse(searchHref(state, defaults));
        expect({ ...got, translations: got.translations ?? defaults.translations }).toEqual({ ...state, query: '' });
    });
});

describe('legacy links', () => {
    it('opens Word Study for a single word with no mode', () => {
        expect(parse('/search?q=grace')).toMatchObject({ query: 'grace', mode: 'concordance', topic: null });
    });

    it('opens Full Text for a phrase with no mode', () => {
        expect(parse('/search?q=bread%20of%20life')).toMatchObject({ query: 'bread of life', mode: 'fulltext' });
    });

    it('maps mode=lexicon to Word Study', () => {
        expect(parse('/search?q=agape&mode=lexicon')).toMatchObject({ query: 'agape', mode: 'concordance' });
    });

    it('falls back on the query shape for a mode it does not know', () => {
        expect(parse('/search?q=love&mode=bogus').mode).toBe('concordance');
        expect(parse('/search?q=love%20one&mode=bogus').mode).toBe('fulltext');
    });

    it('opens Topics for a topic alone, leaving the query to the topic name', () => {
        expect(parse('/search?topic=forgiveness')).toMatchObject({ query: '', mode: 'topics', topic: 'forgiveness' });
    });

    it('lists annotations for mode=annotations alone', () => {
        expect(parse('/search?mode=annotations')).toMatchObject({ query: '', mode: 'annotations' });
    });

    it('selects a mode with no query', () => {
        expect(parse('/search?mode=topics').mode).toBe('topics');
    });

    it('reads no filters from a bare link', () => {
        expect(parse('/search')).toEqual({ ...base, translations: null });
    });

    it('keeps the first of each repeated translation, in order', () => {
        expect(parse('/search?q=x&translations=KJV,WEB,KJV,WEB,ASV').translations).toEqual(['KJV', 'WEB', 'ASV']);
        expect(parse('/search?q=x&translations=KJV,KJV').translations).toEqual(['KJV']);
    });

    it('ignores a testament it does not know', () => {
        expect(parse('/search?q=x&testament=all').testament).toBe('all');
        expect(parse('/search?q=x&testament=nt').testament).toBe('all');
    });
});
