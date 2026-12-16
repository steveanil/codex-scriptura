import type { Testament } from './fulltext';

// The search page's address (issue #513): what a saved search carries, plus
// the open topic, so Back, a bookmark or a shared link reopens the same search.

export type SearchMode = 'fulltext' | 'concordance' | 'topics' | 'annotations';

/**
 * An Annotations search looks through the user's own notes and tags, so its
 * words stay out of the address (browser history, and the request a reload
 * sends). The page keeps them on the history entry under this key instead.
 */
export const ANNOTATIONS_QUERY_KEY = 'codex:annotationsQuery';

const MODES: readonly SearchMode[] = ['fulltext', 'concordance', 'topics', 'annotations'];
const TESTAMENTS: readonly Testament[] = ['OT', 'NT', 'AP'];

export type SearchUrlState = {
    query: string;
    mode: SearchMode;
    /** Id of the open topic (Topics mode only). */
    topic: string | null;
    testament: Testament;
    translations: string[];
    variants: boolean;
};

/**
 * What a URL asks for. `translations` is null when the URL names none (the
 * default selection). A `topic` with an empty `query` means the query is
 * the topic's name, which only the topical index knows.
 */
export type SearchUrlRequest = Omit<SearchUrlState, 'translations'> & { translations: string[] | null };

export function parseSearchUrl(params: URLSearchParams): SearchUrlRequest {
    const query = params.get('q')?.trim() ?? '';
    const topic = params.get('topic')?.trim() || null;
    const modeParam = params.get('mode');
    // mode=lexicon predates the fold into Word Study (issue #27)
    const named: SearchMode | null =
        modeParam === 'lexicon' ? 'concordance' : MODES.find((m) => m === modeParam) ?? null;

    let mode: SearchMode;
    if (topic) mode = 'topics';
    else if (named) mode = named;
    // A link with a query and no mode (the reader's dictionary card): a single
    // word wants an exhaustive concordance, a phrase the best-matching verses.
    else if (query) mode = query.includes(' ') ? 'fulltext' : 'concordance';
    else mode = 'fulltext';

    const testamentParam = params.get('testament');
    const testament = TESTAMENTS.find((t) => t === testamentParam) ?? 'all';
    const translations = [...new Set((params.get('translations') ?? '').split(',').map((s) => s.trim()).filter(Boolean))];

    return {
        query,
        mode,
        topic,
        testament,
        translations: translations.length > 0 ? translations : null,
        variants: params.get('variants') === '1',
    };
}

/** The canonical URL for a state: only what differs from the defaults is written. */
export function searchHref(state: SearchUrlState, defaults: { translations: string[] }): string {
    const params = new URLSearchParams();
    const query = state.query.trim();
    if (query && state.mode !== 'annotations') params.set('q', query);
    // Always written beside a query: without it a single word would reopen
    // in Word Study rather than the mode it was searched in.
    if (query || state.mode !== 'fulltext') params.set('mode', state.mode);
    if (state.mode === 'topics' && state.topic) params.set('topic', state.topic);
    if (state.testament !== 'all') params.set('testament', state.testament);
    if (state.translations.join(',') !== defaults.translations.join(',')) {
        params.set('translations', state.translations.join(','));
    }
    if (state.variants) params.set('variants', '1');
    const search = params.toString();
    return search ? `/search?${search}` : '/search';
}
