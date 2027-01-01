/**
 * Tells a screen reader what just happened on screen when focus does not
 * move to it (issue #557). Rendered once by Announcer.svelte in the root
 * layout.
 *
 * Every message is heard, in the order they came. Each is an element of its
 * own, so a second message does not take back a first one still waiting to be
 * spoken, and the same words twice are two messages. A caller whose message
 * goes out of date within moments (a quick walk through chapters) waits for it
 * to settle and sends one.
 */

export type Announcement = { id: number; text: string };

// Long enough for any screen reader to pick the message up, and then gone, so
// someone reading down the page does not come across old ones.
const KEEP_MS = 7000;

export class AnnouncerState {
    items = $state<Announcement[]>([]);
    #nextId = 1;

    say(text: string): void {
        const id = this.#nextId++;
        this.items = [...this.items, { id, text }];
        setTimeout(() => { this.items = this.items.filter((a) => a.id !== id); }, KEEP_MS);
    }
}

export const announcer = new AnnouncerState();

/** Have `text` read out politely, after whatever is being spoken. */
export function announce(text: string): void {
    announcer.say(text);
}
