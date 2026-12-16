import type { Annotation } from '@codex-scriptura/core';
import { observeAnnotationsForBook } from '@codex-scriptura/db';

/**
 * A live view of one book's annotations (issue #31). One liveQuery keyed on
 * the followed book pushes into `items` on every annotations-table change,
 * same tab or another, so mutation sites never reload manually.
 */
export class BookAnnotations {
    items = $state<Annotation[]>([]);

    #sub: { unsubscribe(): void } | null = null;
    #book: string | null = null;
    #resolveFirstEmission: (() => void) | null = null;
    // Settles on the followed book's first result set (or its error, a
    // switch to another book, or dispose).
    #ready: Promise<void> = Promise.resolve();
    #disposed = false;

    /**
     * (Re)subscribe when the book changes. Resolves once the first result
     * set for the book has arrived, so a chapter load can keep its
     * all-data-ready loading gate. Following the book already followed
     * subscribes nothing new (the subscription keeps `items` current on its
     * own) and returns the same promise: still pending if that first result
     * set has not arrived yet, resolved from then on.
     */
    follow(book: string): Promise<void> {
        if (this.#disposed) return Promise.resolve();
        if (this.#book === book) return this.#ready;
        this.#book = book;
        this.#sub?.unsubscribe();
        // A pending first-emission promise from a superseded book must not
        // dangle - resolve it; the caller's own race guard takes over.
        this.#resolveFirstEmission?.();
        return this.#ready = new Promise((resolve) => {
            this.#resolveFirstEmission = resolve;
            this.#sub = observeAnnotationsForBook(book).subscribe({
                next: (anns) => {
                    this.items = anns;
                    this.#resolveFirstEmission?.();
                    this.#resolveFirstEmission = null;
                },
                error: () => {
                    this.#resolveFirstEmission?.();
                    this.#resolveFirstEmission = null;
                },
            });
        });
    }

    /** Tear the subscription down for good: `follow` never subscribes again (issue #186). */
    dispose(): void {
        this.#disposed = true;
        this.#sub?.unsubscribe();
        this.#sub = null;
        this.#book = null;
        this.#resolveFirstEmission?.();
        this.#resolveFirstEmission = null;
    }
}
