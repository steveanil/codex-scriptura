/**
 * App-wide toasts (issue #169): brief confirmation for actions that used
 * to give no feedback, and the Undo channel for destructive deletes.
 * Rendered once by Toaster.svelte in the root layout.
 */

export type ToastAction = { label: string; run: () => void | Promise<void> };
/** `lasts` in ms; without it the toast stays until it is used or dismissed. */
export type Toast = { id: number; message: string; action?: ToastAction; lasts?: number };

const DEFAULT_MS = 4000;
// Undo needs time to be noticed and reached
const ACTION_MS = 8000;
const RETRY = 'Try again';
const MAX_VISIBLE = 3;

export class ToastState {
    items = $state<Toast[]>([]);
    #nextId = 1;
    #timers = new Map<number, ReturnType<typeof setTimeout>>();
    #held = new Set<number>();

    /**
     * Show a toast; returns its id. It goes by itself, with an action after
     * twice the time. `stays` is for one whose loss the reader would not get
     * over: the only copy of a text or of a whole kind of records.
     */
    show(message: string, { action, stays = false }: { action?: ToastAction; stays?: boolean } = {}): number {
        const id = this.#nextId++;
        const oldest = this.items.find((t) => t.lasts !== undefined && !this.#held.has(t.id));
        if (this.items.length >= MAX_VISIBLE && oldest) this.dismiss(oldest.id);
        this.items = [...this.items, { id, message, action, lasts: stays ? undefined : action ? ACTION_MS : DEFAULT_MS }];
        this.release(id);
        return id;
    }

    dismiss(id: number): void {
        this.#clearTimer(id);
        this.#held.delete(id);
        this.items = this.items.filter((t) => t.id !== id);
    }

    /** The focus or the pointer is on this one: it stays. */
    hold(id: number): void {
        this.#held.add(id);
        this.#clearTimer(id);
    }

    /** Nobody is on it: its time starts, over again if it had begun. */
    release(id: number): void {
        this.#held.delete(id);
        this.#clearTimer(id);
        const lasts = this.items.find((t) => t.id === id)?.lasts;
        if (lasts !== undefined) this.#timers.set(id, setTimeout(() => this.dismiss(id), lasts));
    }

    /**
     * Run the toast's action (Undo) and take the toast down. An action that
     * fails is offered again, as often as it takes, and that offer stays.
     */
    async act(id: number): Promise<void> {
        const t = this.items.find((t) => t.id === id);
        if (!t) return;
        this.dismiss(id);
        if (!t.action) return;
        const { label, run } = t.action;
        try {
            await run();
        } catch (err) {
            console.error(`[toast] ${label} failed (${t.message}):`, err);
            this.show(label === RETRY ? t.message : `${t.message}, and ${label} failed`, { action: { label: RETRY, run }, stays: true });
        }
    }

    #clearTimer(id: number) {
        const timer = this.#timers.get(id);
        if (timer) clearTimeout(timer);
        this.#timers.delete(id);
    }
}

export const toast = new ToastState();
