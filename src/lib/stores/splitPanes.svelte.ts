import type { VerseRecord, Annotation, Person, Place, BibleEvent } from '@codex-scriptura/core';
import { StudyRailState } from './studyRail.svelte';
import { BookAnnotations } from './bookAnnotations.svelte';
import { LatestOnly } from '$lib/utils/latestOnly';
import { chapterFallbackOrder } from '$lib/utils/chapterAvailability';
import type { EntityRead } from '$lib/reader/chapterEntities';
import type { PassageTarget } from '$lib/reader/navigation';
import type { WentTo } from '$lib/commentary-reading';
import {
    getChapter,
    getBookList,
    getChapterList,
    getEntitiesForChapter,
    getKv,
    setKv,
} from '@codex-scriptura/db';

// ─── Per-pane navigable location (persisted to the Dexie kv table) ─
export type PaneLocation = {
    book: string;
    chapter: number;
    translation: string;
};

const KV_KEY = 'splitPanes';
// Pre-v18 location - read once as a migration fallback, then removed.
const LEGACY_STORAGE_KEY = 'codex:splitPanes';

// ─── PaneState ────────────────────────────────────────────────
// Self-contained reactive state + loading logic for one reader pane.
// Every pane - including the primary (index 0) - is a PaneState
// instance; the workspace wires per-pane concerns (nav history,
// preferences, layout persistence) through the navigation hooks below.
export class PaneState {
    readonly id: string;

    // Navigation hooks - set by the workspace. `onBeforeNavigate` fires
    // just before a navigation action mutates the location (and only when
    // it actually will); `onAfterNavigate` fires once the new chapter is on
    // screen (its people and places may still be loading), and not at all
    // for a move a newer one overtook before then.
    // `goTo(..., { silent: true })` fires neither.
    onBeforeNavigate: (() => void) | undefined;
    onAfterNavigate: (() => void) | undefined;
    // Fires when a move's read from storage fails. The pane has already gone
    // back to the passage it last showed, with `loadError` set. Fires even
    // for a silent goTo.
    onLoadError: (() => void) | undefined;
    // Fires when a move has landed, a silent goTo too: what somebody who
    // cannot see the page has to be told. `moved` is false for a translation
    // switch that kept the passage. Not for load() and start(), which open a
    // pane rather than move it.
    onArrive: ((moved: boolean) => void) | undefined;

    // Navigation
    book = $state('Gen');
    chapter = $state(1);
    translation = $state('KJV');

    // Data
    verses = $state<VerseRecord[]>([]);
    loading = $state(true);
    /** The last move failed to read from storage. Cleared when the next move begins. */
    loadError = $state(false);
    availableChapters = $state<number[]>([]);
    availableBooks = $state<string[]>([]);
    enrichment = $state<{ persons: Person[]; places: Place[]; events: BibleEvent[] } | null>(null);
    /** How the newest read for `enrichment` went. After a failure `enrichment` may still hold what an earlier read found. */
    enrichmentRead = $state<EntityRead>('reading');

    // Pane UI state
    selectedVerses = $state<number[]>([]);
    /** The verse the reader last went to in the chapter on screen: where a commentary opened on it begins. */
    wentTo = $state.raw<WentTo | null>(null);
    /** The pane's Study Rail (issue #243): tabs stay resident across chapter loads. */
    rail = new StudyRailState();
    bookSelectorOpen = $state(false);

    // Rapid navigation overlaps loads; only the newest may commit. One
    // generation covers a whole move, list reads included, so a slower
    // earlier move can never land over a later one.
    #chapterLoad = new LatestOnly();
    // Begun and not yet committed, failed or cancelled. `loading` cannot
    // tell this: it starts out true before anything has been asked for.
    #inFlight = false;
    // Which translation and book the two lists on screen were read for.
    // Null until a move has committed lists.
    #listsFor: { translation: string; book: string } | null = null;
    // The last passage whose move landed, with its lists: its verses are the
    // ones on screen, and it is what a failed move goes back to. Taken only
    // when a move lands, never by one still waiting or overtaken.
    #shown: {
        translation: string;
        book: string;
        chapter: number;
        availableBooks: string[];
        availableChapters: number[];
        listsFor: { translation: string; book: string } | null;
    } | null = null;
    // The last landed passage that had verses: what the layout saves.
    #reopenAt: PaneLocation | null = null;
    #annotations = new BookAnnotations();
    // Reads of the chapter's people and places are numbered in the order they
    // began; this is the one whose result is on screen.
    #enrichmentReads = 0;
    #enrichmentShown = 0;
    #disposed = false;
    #goings = 0;

    constructor(loc: Partial<PaneLocation> = {}) {
        this.id = crypto.randomUUID();
        if (loc.book) this.book = loc.book;
        if (loc.chapter) this.chapter = loc.chapter;
        if (loc.translation) this.translation = loc.translation;
    }

    /** Every annotation in the pane's book, kept current by a live query. */
    get allBookAnnotations(): Annotation[] {
        return this.#annotations.items;
    }

    // ─── Data loading ─────────────────────────────────────────

    /** Load the book and chapter lists, then the chapter, for the current location. */
    async load(): Promise<void> {
        const { translation, book, chapter } = this;
        await this.#move(this.#beginMove(), translation, book, () => chapter, { rereadLists: true });
    }

    /** Set the starting location and load it (workspace boot: restore, not navigation). */
    start(loc: PaneLocation): Promise<void> {
        this.translation = loc.translation;
        this.book = loc.book;
        this.chapter = loc.chapter;
        return this.load();
    }

    /**
     * Start a move: from here until it commits, the pane shows its loading
     * state rather than the old text under a half-changed location, and
     * any move started earlier stops committing (issue #512).
     */
    #beginMove(): () => boolean {
        this.loading = true;
        this.loadError = false;
        this.#inFlight = true;
        return this.#chapterLoad.begin();
    }

    /**
     * Every move goes through here. When the lists on screen were read for
     * the target translation and book, the location changes at once.
     * Otherwise both lists are read first, and translation, book, both lists
     * and chapter switch in one step, so the heading, the title and the
     * chapter strip flip together. Then the chapter loads. `book` may be
     * chosen from the translation's book list (a translation switch falls
     * back when the book is missing). Resolves true once the chapter is on
     * screen, without waiting for its people and places; false when a newer
     * move overtook it before then or a read failed. Never rejects.
     */
    async #move(
        isCurrent: () => boolean,
        translation: string,
        book: string | ((books: string[]) => string),
        pickChapter: (chapters: number[]) => number,
        opts: { rereadLists?: boolean } = {},
    ): Promise<boolean> {
        const chooseBook = (books: string[]) => typeof book === 'string' ? book : book(books);
        try {
            const lists = this.#listsFor;
            if (!opts.rereadLists && lists?.translation === translation && lists.book === chooseBook(this.availableBooks)) {
                this.translation = translation;
                this.book = lists.book;
                this.chapter = pickChapter(this.availableChapters);
            } else {
                let books: string[];
                let chapters: number[];
                let target: string;
                if (typeof book === 'string') {
                    target = book;
                    [books, chapters] = await Promise.all([getBookList(translation), getChapterList(translation, book)]);
                } else {
                    books = await getBookList(translation);
                    if (!isCurrent()) return false;
                    target = book(books);
                    chapters = await getChapterList(translation, target);
                }
                if (!isCurrent()) return false;
                this.translation = translation;
                this.book = target;
                this.availableBooks = books;
                this.availableChapters = chapters;
                this.#listsFor = { translation, book: target };
                this.chapter = pickChapter(chapters);
            }
            return await this.#loadChapter(isCurrent);
        } catch (err) {
            return await this.#fail(isCurrent, err);
        }
    }

    /**
     * A read failed. A request a newer move (or dispose) has overtaken
     * changes nothing. The current one goes back to the last passage that
     * landed, so the pane never names one passage while showing another:
     * its location and lists, and its book's annotations too, since a move
     * that did not land may already have followed another book. The
     * failure is reported once those annotations are in, the same gate a
     * landing waits at, and only if no newer move began meanwhile.
     */
    async #fail(isCurrent: () => boolean, err: unknown): Promise<false> {
        if (!isCurrent()) {
            console.warn('[reader] A read for a passage no longer wanted failed:', err);
            return false;
        }
        const shown = this.#shown;
        if (shown) {
            this.translation = shown.translation;
            this.book = shown.book;
            this.chapter = shown.chapter;
            this.availableBooks = shown.availableBooks;
            this.availableChapters = shown.availableChapters;
            this.#listsFor = shown.listsFor;
            await this.#annotations.follow(shown.book);
            if (!isCurrent()) {
                console.warn('[reader] A read for a passage no longer wanted failed:', err);
                return false;
            }
            // The failed move's start dropped any people and places still
            // being read for this chapter, so ask again.
            this.refreshEnrichment().catch((enrichErr) => {
                console.warn('[reader] Could not load the chapter\'s people, places and events:', enrichErr);
            });
        }
        this.loading = false;
        this.loadError = true;
        this.#inFlight = false;
        this.onLoadError?.();
        console.error('[reader] Could not load the passage:', err);
        return false;
    }

    async #loadChapter(isCurrent: () => boolean): Promise<boolean> {
        if (this.#disposed) return false;
        this.loading = true;
        this.selectedVerses = [];
        let loaded = await getChapter(this.translation, this.book, this.chapter);
        if (!isCurrent()) return false;

        // Fall forward, then backward, to find a non-empty chapter
        if (loaded.length === 0) {
            for (const ch of chapterFallbackOrder(this.availableChapters, this.chapter)) {
                const tryVs = await getChapter(this.translation, this.book, ch);
                if (!isCurrent()) return false;
                if (tryVs.length > 0) {
                    this.chapter = ch;
                    loaded = tryVs;
                    break;
                }
            }
        }
        // The loading gate covers annotations too: resolves on the book's
        // first emission, at once when the book has not changed.
        await this.#annotations.follow(this.book);
        if (!isCurrent()) return false;

        // Landed. Only now does the chapter become what the pane shows (and
        // what a later failure goes back to): a move overtaken before this
        // point leaves the verses and the snapshot as they were.
        // People and places belong to the chapter they were read for, so
        // another chapter shows none until its own arrive, even if that read
        // fails, and an empty chapter has none. The same chapter read again
        // with its verses keeps them: nothing flickers.
        if (loaded.length === 0 || this.#shown?.book !== this.book || this.#shown?.chapter !== this.chapter) this.enrichment = null;
        if (this.#shown?.book !== this.book || this.#shown?.chapter !== this.chapter) this.wentTo = null;
        this.verses = loaded;
        this.#shown = {
            translation: this.translation,
            book: this.book,
            chapter: this.chapter,
            availableBooks: this.availableBooks,
            availableChapters: this.availableChapters,
            listsFor: this.#listsFor,
        };
        if (loaded.length > 0) this.#reopenAt = { translation: this.translation, book: this.book, chapter: this.chapter };
        this.loading = false;
        this.#inFlight = false;
        // The move has landed: its chapter is on screen. The people and places
        // only decorate it, so they load behind it and a failure just warns.
        this.refreshEnrichment().catch((err) => {
            console.warn('[reader] Could not load the chapter\'s people, places and events:', err);
        });
        return true;
    }

    /**
     * (Re)load the chapter's people, places and events. Started, not
     * awaited, once a chapter load has put the chapter on screen, and
     * called again by the reader when those datasets finish installing
     * behind a live reader (issue #244), so the marks and the
     * Who's here panel light up without a reload. A result that lands after
     * a newer chapter load has started is dropped, and so is one for verses
     * that are no longer on screen (called mid-move, it reads the old chapter).
     * The three datasets land one by one, so reads for one chapter overlap: one
     * that began earlier may have found a table still empty, and never replaces
     * a later one's result. A read that fails is made once more, since nothing
     * else asks before the next move.
     */
    async refreshEnrichment({ landed = false } = {}): Promise<void> {
        const isCurrent = this.#chapterLoad.current();
        const verses = this.verses;
        if (verses.length === 0) return;
        const read = ++this.#enrichmentReads;
        // What is shown for this chapter stands while it is read again, unless one of the datasets has only now landed
        if (landed || !this.enrichment || this.enrichmentRead !== 'done') this.enrichmentRead = 'reading';
        const settle = (how: EntityRead) => {
            if (isCurrent() && this.verses === verses && read === this.#enrichmentReads) this.enrichmentRead = how;
        };
        const isWanted = () => isCurrent() && this.verses === verses && read > this.#enrichmentShown;
        const osisIds = verses.map((v) => v.osisId);
        const ent = await getEntitiesForChapter(osisIds).catch((err) => {
            if (!isWanted()) throw err;
            console.warn('[reader] Reading the chapter\'s people, places and events failed; reading them again:', err);
            return getEntitiesForChapter(osisIds).catch((again) => {
                settle('failed');
                throw again;
            });
        });
        if (!isWanted()) return;
        this.#enrichmentShown = read;
        this.enrichment = ent;
        settle('done');
    }

    /**
     * Read the chapter on screen again, after an update replaced its
     * translation behind the reader (issue #562). Not a move: the old text
     * stays up while the new is read, and the location, the selection and the
     * rail stay as they are. A chapter the new copy does not have stays on
     * screen until the next move. `beforeReplace` runs just before the verses
     * change, for a caller that has to hold the scroll.
     */
    async refreshText(beforeReplace?: () => void): Promise<void> {
        const shown = this.#shown;
        if (!shown) return;
        // The next move must read the lists again even if it overtakes this
        this.#listsFor = shown.listsFor = null;
        if (this.#inFlight) return;
        const isCurrent = this.#chapterLoad.current();
        const { translation, book, chapter } = shown;
        const [books, chapters, verses] = await Promise.all([
            getBookList(translation),
            getChapterList(translation, book),
            getChapter(translation, book, chapter),
        ]);
        if (!isCurrent()) return;
        this.availableBooks = shown.availableBooks = books;
        this.availableChapters = shown.availableChapters = chapters;
        this.#listsFor = shown.listsFor = { translation, book };
        if (verses.length === 0) return;
        beforeReplace?.();
        this.verses = verses;
        // A read of the chapter's people and places still under way was for the old records and drops itself
        await this.refreshEnrichment();
    }

    /** Tear down the live annotation subscription (pane closed or workspace destroyed). */
    dispose(): void {
        // A load still awaiting getChapter would otherwise pass its race
        // guard and resubscribe on the dead pane (issue #186)
        this.#disposed = true;
        this.#inFlight = false;
        this.#chapterLoad.cancel();
        this.#annotations.dispose();
    }

    // ─── Navigation actions ───────────────────────────────────

    #arrived({ moved = true, silent = false }: { moved?: boolean; silent?: boolean } = {}): void {
        this.onArrive?.(moved);
        if (!silent) this.onAfterNavigate?.();
    }

    /** The reader has been taken to a verse of the chapter on screen. `asked` as in WentTo. An address made by hand may name none (#verse-abc). */
    goneTo(verse: number | string, asked = true): void {
        const n = Number(verse);
        if (Number.isInteger(n) && n > 0) this.wentTo = { verse: n, asked, nth: ++this.#goings };
    }

    // Asking for the passage already named is a no-op only with nothing in
    // flight. With a move pending it is a real move: it stops the pending
    // one from landing and reloads what was asked for.

    async navigateToBook(bookId: string): Promise<void> {
        if (bookId === this.book && !this.#inFlight) return;
        this.onBeforeNavigate?.();
        this.bookSelectorOpen = false;
        // The book already named keeps its chapter; another book opens at its first
        const keep = bookId === this.book ? this.chapter : undefined;
        const isCurrent = this.#beginMove();
        const pick = (chs: number[]) => keep !== undefined && chs.includes(keep) ? keep : chs[0] ?? 1;
        if (await this.#move(isCurrent, this.translation, bookId, pick)) this.#arrived();
    }

    async navigateToChapter(ch: number): Promise<void> {
        if (ch === this.chapter && !this.#inFlight) return;
        this.onBeforeNavigate?.();
        const isCurrent = this.#beginMove();
        if (await this.#move(isCurrent, this.translation, this.book, () => ch)) this.#arrived();
    }

    async prevChapter(): Promise<void> {
        // Nearest earlier chapter rather than indexOf-1: the current chapter
        // may not exist in this translation's chapter list at all.
        const target = [...this.availableChapters].reverse().find((c) => c < this.chapter);
        const bookIdx = this.availableBooks.indexOf(this.book);
        if (target === undefined && bookIdx <= 0) return;
        this.onBeforeNavigate?.();
        const isCurrent = this.#beginMove();
        const landed = target !== undefined
            ? await this.#move(isCurrent, this.translation, this.book, () => target)
            : await this.#move(isCurrent, this.translation, this.availableBooks[bookIdx - 1], (chs) => chs[chs.length - 1] ?? 1);
        if (landed) this.#arrived();
    }

    async nextChapter(): Promise<void> {
        const target = this.availableChapters.find((c) => c > this.chapter);
        const bookIdx = this.availableBooks.indexOf(this.book);
        if (target === undefined && bookIdx >= this.availableBooks.length - 1) return;
        this.onBeforeNavigate?.();
        const isCurrent = this.#beginMove();
        const landed = target !== undefined
            ? await this.#move(isCurrent, this.translation, this.book, () => target)
            : await this.#move(isCurrent, this.translation, this.availableBooks[bookIdx + 1], (chs) => chs[0] ?? 1);
        if (landed) this.#arrived();
    }

    /**
     * Book and chapter in one navigation (the passage picker): one load,
     * hooks fire once. Resolves true once the passage is on screen (also
     * when it was already there with nothing in flight), without waiting
     * for its people and places; false when a newer move overtook it
     * before then, the pane was disposed, or a read failed.
     */
    async navigateTo(bookId: string, chapter: number): Promise<boolean> {
        if (bookId === this.book && chapter === this.chapter && !this.#inFlight) {
            this.bookSelectorOpen = false;
            return true;
        }
        this.onBeforeNavigate?.();
        this.bookSelectorOpen = false;
        const isCurrent = this.#beginMove();
        const landed = await this.#move(isCurrent, this.translation, bookId, (chs) => chs.includes(chapter) ? chapter : chs[0] ?? 1);
        if (landed) this.#arrived();
        return landed;
    }

    async switchTranslation(id: string): Promise<void> {
        if (id === this.translation && !this.#inFlight) return;
        this.onBeforeNavigate?.();
        // What is on screen, which a move still loading has not changed
        const from = this.#shown;
        const isCurrent = this.#beginMove();
        const { book, chapter } = this;
        // The new translation may not contain the current book (e.g. OEB's
        // partial canon) or chapter - fall back instead of rendering empty.
        const landed = await this.#move(
            isCurrent,
            id,
            (books) => books.includes(book) ? book : books[0] ?? book,
            // Called once the book is chosen: a different book starts at chapter 1
            (chs) => this.book !== book ? 1 : chs.includes(chapter) ? chapter : chs[0] ?? 1,
        );
        if (landed) this.#arrived({ moved: !!from && (from.book !== this.book || from.chapter !== this.chapter) });
    }

    /**
     * Go straight to a passage (cross-references, annotation links, history,
     * the URL). Unlike the moves above it always reloads, even onto the
     * chapter already on screen, and takes the chapter as given. Hooks fire
     * unless `silent`. The verse is the caller's to show. Resolves true once
     * the passage is on screen, without waiting for its people and places;
     * false when a newer move overtook it before then, the pane was
     * disposed, or a read failed.
     */
    async goTo(target: PassageTarget, opts: { silent?: boolean } = {}): Promise<boolean> {
        if (!opts.silent) this.onBeforeNavigate?.();
        const isCurrent = this.#beginMove();
        const landed = await this.#move(isCurrent, this.translation, target.book, () => target.chapter);
        if (landed) this.#arrived(opts);
        return landed;
    }

    // ─── Serialisation ────────────────────────────────────────

    /**
     * Where the pane should reopen: what the split layout saves. That is the
     * last passage whose move landed, not the one the pane names, because a
     * move names its target before its chapter is read, and a save can fire
     * at any moment (scroll, a toggle, closing the tab). A move that then
     * fails or is overtaken must not be what the pane reopens on, and
     * neither may a chapter that landed with no verses (a book the
     * translation lacks). Before anything with verses has landed it is the
     * passage the pane was asked to open.
     * A fresh plain object every call: it goes to IndexedDB.
     */
    toLocation(): PaneLocation {
        const loc = this.#reopenAt ?? this;
        return { book: loc.book, chapter: loc.chapter, translation: loc.translation };
    }
}

// ─── Dexie kv persistence (known-issues #15 consolidation) ────

type PersistedPanes = {
    count: number;
    locations: PaneLocation[];
    // Split-view completion additions (issue #24) - absent in payloads
    // written before it, so every reader falls back.
    /** Flex weight per pane (divider drags). */
    weights?: number[];
    syncScroll?: boolean;
    /** Per-pane scroll position as a 0-1 fraction of scrollable height. */
    scrolls?: number[];
    /** Split toggles: inline cross-ref badges, divergence shading, map panel. */
    showRefs?: boolean;
    showDivergence?: boolean;
    mapOpen?: boolean;
    /** Layers menu: underline people, places and events in the text (issue #246). */
    showEntities?: boolean;
};

export type SplitLayout = {
    locations: PaneLocation[];
    weights: number[];
    syncScroll: boolean;
    scrolls: number[];
    showRefs: boolean;
    showDivergence: boolean;
    mapOpen: boolean;
    showEntities: boolean;
};

export function persistSplitPanes(layout: SplitLayout): void {
    const data: PersistedPanes = {
        count: layout.locations.length,
        // Locations come from toLocation(), a fresh object of plain
        // strings/numbers per call - safe for IndexedDB's structured clone;
        // the arrays are rebuilt fresh by the workspace on every call.
        locations: layout.locations,
        weights: layout.weights,
        syncScroll: layout.syncScroll,
        scrolls: layout.scrolls,
        showRefs: layout.showRefs,
        showDivergence: layout.showDivergence,
        mapOpen: layout.mapOpen,
        showEntities: layout.showEntities,
    };
    // Fire-and-forget: layout persistence must never block navigation.
    setKv(KV_KEY, data).catch((err) => {
        console.warn('[split] Could not persist layout:', err);
    });
}

/**
 * Returns the persisted split layout. `extraLocations` excludes pane 0 -
 * the workspace restores that from preferences - but `weights` and
 * `scrolls` are indexed over ALL panes, pane 0 included. `leadLocation` is
 * where pane 0 was when the layout was saved, so the workspace can tell
 * whether pane 0's saved scroll belongs to the chapter it is opening.
 */
export async function restoreSplitLayout(): Promise<
    { extraLocations: PaneLocation[]; leadLocation: PaneLocation | null } & Omit<SplitLayout, 'locations'>
> {
    const empty = {
        extraLocations: [] as PaneLocation[],
        leadLocation: null,
        weights: [] as number[],
        syncScroll: false,
        scrolls: [] as number[],
        // Cross-reference badges are a Layers item, off by default (issue #249); a
        // persisted value from any earlier session wins.
        showRefs: false,
        showDivergence: true,
        mapOpen: false,
        showEntities: false,
    };
    try {
        let data = await getKv<PersistedPanes>(KV_KEY);

        // One-time migration from the pre-v18 localStorage location
        if (!data) {
            const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
            if (raw) {
                data = JSON.parse(raw) as PersistedPanes;
                await setKv(KV_KEY, data);
                localStorage.removeItem(LEGACY_STORAGE_KEY);
            }
        }

        if (!data) return empty;
        return {
            extraLocations: data.locations.slice(1, Math.min(data.count, 3)),
            leadLocation: data.locations[0] ?? null,
            weights: data.weights ?? [],
            syncScroll: data.syncScroll ?? false,
            scrolls: data.scrolls ?? [],
            showRefs: data.showRefs ?? false,
            showDivergence: data.showDivergence ?? true,
            mapOpen: data.mapOpen ?? false,
            showEntities: data.showEntities ?? false,
        };
    } catch {
        return empty;
    }
}

// ─── Reader behavior toggles (Settings surface) ───────────────
// The three split-view toggles live inside the kv 'splitPanes' record but
// read as reader preferences, so Settings exposes them too. Settings and
// the reader workspace are never mounted at once (separate routes), so
// read-merge-write here cannot race a live persistSplitPanes.

export type SplitToggles = {
    syncScroll: boolean;
    showRefs: boolean;
    showDivergence: boolean;
};

export async function getSplitToggles(): Promise<SplitToggles> {
    const { syncScroll, showRefs, showDivergence } = await restoreSplitLayout();
    return { syncScroll, showRefs, showDivergence };
}

export async function updateSplitToggles(partial: Partial<SplitToggles>): Promise<void> {
    try {
        const data = await getKv<PersistedPanes>(KV_KEY);
        // No layout persisted yet: a locations-free stub is safe - the
        // workspace restores pane 0 from preferences, not from here.
        const base: PersistedPanes = data ?? { count: 1, locations: [] };
        await setKv(KV_KEY, { ...base, ...partial });
    } catch {
        // Toggle persistence is best-effort, like persistSplitPanes.
    }
}
