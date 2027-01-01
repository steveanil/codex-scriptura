import type { AfterNavigate } from '@sveltejs/kit';

/** A place in scripture by canonical reference. Which translation renders it is the pane's business (D17). */
export type PassageTarget = { book: string; chapter: number; verse?: number | string };

export type NavigationIntent =
    | {
          target: PassageTarget;
          /** Pane index, or 'new' to open the passage in a split pane. Defaults to the lead pane (0). */
          pane?: number | 'new';
          /**
           * 'open' (default) is a move the reader made: it goes into the trail.
           * 'replace' follows the browser through its own history (Back,
           * Forward): the trail is left alone. Either way the URL and the
           * saved last location end up on the chapter shown.
           */
          mode?: 'open' | 'replace';
          /** The reader named the passage (the palette, a link) rather than follow a reference on the page. */
          named?: boolean;
      }
    | { mode: 'return' }; // one step back through history

/**
 * The passage a reader URL asks for: `?book=&chapter=` plus an optional
 * `#verse-N`, with an absent param taken from `current`. Null when the URL
 * names neither a book nor a chapter.
 */
export function targetFromUrl(url: URL, current: { book: string; chapter: number }): PassageTarget | null {
    const book = url.searchParams.get('book');
    const chapter = url.searchParams.get('chapter');
    if (!book && !chapter) return null;
    const target: PassageTarget = {
        book: book || current.book,
        chapter: chapter ? parseInt(chapter, 10) || 1 : current.chapter,
    };
    if (url.hash.startsWith('#verse-')) target.verse = url.hash.slice('#verse-'.length);
    return target;
}

/**
 * The mode for a SvelteKit navigation to a reader URL. The browser's own
 * Back and Forward only follow the URL; a link, a `goto` (the command
 * palette) or a form is a move the reader made.
 */
export function modeForNavigation(type: AfterNavigate['type']): 'open' | 'replace' {
    return type === 'popstate' || type === 'enter' ? 'replace' : 'open';
}
