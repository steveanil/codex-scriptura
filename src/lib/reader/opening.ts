/**
 * The reader's first chapter comes before the background installs.
 *
 * Phase two of boot (seed.ts) writes to the tables the reader opens from,
 * and a read waits for a write that got in first. Replacing a translation
 * takes seconds, so on a slow device with a quick download the reader would
 * show a loading state over a text the device already holds (issue #562).
 */

let opening: Promise<void> = Promise.resolve();

/**
 * A reader is on its way to its first chapter, or a page is about to open
 * one. Call the returned function once that has settled, however it went.
 */
export function readerOpening(): () => void {
    let settled!: () => void;
    opening = new Promise((resolve) => { settled = resolve; });
    return settled;
}

/**
 * Resolves once the reader that is opening has settled; at once when none is,
 * as on the other pages. A page that opens the reader hands over to it, so
 * an opening announced during the wait is waited for as well.
 */
export async function readerOpened(): Promise<void> {
    let waitedFor: Promise<void>;
    do {
        waitedFor = opening;
        await waitedFor;
    } while (waitedFor !== opening);
}
