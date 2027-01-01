import { getKv, setKv } from '@codex-scriptura/db';

// ─── Navigation History Store ─────────────────────────────────────
// Recently-visited chapters displayed as a breadcrumb trail with a
// "you are here" highlight. Cleared on tab close; max 6 entries.

export type NavEntry = {
    book: string;
    chapter: number;
    /** The verse a keyboard reader left from; a mouse reader has only the scroll place. */
    verseId?: number;
    scrollTop: number;
};

const MAX_ENTRIES = 6;

function entryKey(book: string, chapter: number) {
    return `${book}.${chapter}`;
}

function createNavHistoryStore() {
    // Unique visited chapters, ordered by first-visit time
    let entries = $state<NavEntry[]>([]);
    // Temporal visit order for back-navigation (stores entry keys)
    let backStack = $state<string[]>([]);

    /**
     * Record a visit to a chapter.
     * - If new: appends to entries (evicts oldest if at limit).
     * - If already in entries: updates scrollTop and verseId, no reorder.
     * - Always pushes to backStack (unless same as current top).
     */
    function visit(entry: NavEntry) {
        const key = entryKey(entry.book, entry.chapter);
        const idx = entries.findIndex(
            (e) => entryKey(e.book, e.chapter) === key
        );

        if (idx >= 0) {
            // Already visited - update the place in it
            entries = entries.map((e, i) =>
                i === idx ? { ...e, scrollTop: entry.scrollTop, verseId: entry.verseId } : e
            );
        } else {
            // New chapter - append (evict oldest if at limit)
            entries = [...entries, entry].slice(-MAX_ENTRIES);
        }

        // Track temporal order for back button (no consecutive dupes)
        if (backStack[backStack.length - 1] !== key) {
            backStack = [...backStack, key].slice(-20);
        }

        persist();
    }

    /**
     * Go back to the previously visited chapter.
     * Pops the current location off backStack and returns the one before it.
     *
     * The backStack (cap 20) can reference chapters already evicted from
     * entries (cap 6) - those keys are skipped, walking further back, so a
     * back action never consumes the stack and then lands on nothing.
     */
    function goBack(): NavEntry | undefined {
        const back = findBack();
        // Nothing to land on: the walk would have used up all but the current key
        backStack = back ? backStack.slice(0, back.index + 1) : backStack.slice(-1);
        persist();
        return back?.entry;
    }

    /** The entry goBack() would return, changing nothing. */
    function peekBack(): NavEntry | undefined {
        return findBack()?.entry;
    }

    /** The walk goBack() makes: the nearest earlier stack key whose chip still exists. */
    function findBack(): { index: number; entry: NavEntry } | undefined {
        for (let index = backStack.length - 2; index >= 0; index--) {
            const entry = entries.find((e) => entryKey(e.book, e.chapter) === backStack[index]);
            if (entry) return { index, entry };
        }
        return undefined;
    }

    /**
     * The browser's own Back or Forward moved the reader to this chapter
     * without recording it. Bring the back stack in line so the reader's
     * Back steps on from where the reader is: nothing to do when the stack
     * already ends there, cut back to the chapter's last visit when it is
     * in the stack, otherwise put it on top. The chips never change.
     */
    function alignTo(book: string, chapter: number) {
        const key = entryKey(book, chapter);
        if (backStack[backStack.length - 1] === key) return;
        const at = backStack.lastIndexOf(key);
        backStack = at >= 0 ? backStack.slice(0, at + 1) : [...backStack, key].slice(-20);
        persist();
    }

    function clear() {
        entries = [];
        backStack = [];
        persist();
    }

    async function persist() {
        try {
            // $state.snapshot: entries/backStack are reactive proxies, and
            // IndexedDB's structured clone throws DataCloneError on proxies -
            // this catch was silently eating that error on every visit.
            await setKv('navHistory', {
                entries: $state.snapshot(entries),
                backStack: $state.snapshot(backStack),
            });
        } catch (err) {
            console.warn('[nav] Could not persist history:', err);
        }
    }

    async function load() {
        try {
            const saved = await getKv<{ entries?: NavEntry[]; backStack?: string[] }>('navHistory');
            if (saved?.entries && Array.isArray(saved.entries)) {
                entries = saved.entries.slice(-MAX_ENTRIES);
            }
            if (saved?.backStack && Array.isArray(saved.backStack)) {
                backStack = saved.backStack.slice(-20);
            }
        } catch (err) {
            console.warn('[nav] Could not load history:', err);
        }
    }

    return {
        get entries() {
            return entries;
        },
        get canGoBack() {
            // A back target must still exist in entries - stack keys whose
            // entries were evicted don't count (the same walk goBack makes).
            return findBack() !== undefined;
        },
        visit,
        goBack,
        peekBack,
        alignTo,
        clear,
        load,
    };
}

export const navHistory = createNavHistoryStore();
