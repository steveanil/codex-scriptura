/**
 * The reader's first chapter comes before the background installs.
 *
 * Phase two of boot (seed.ts) writes to the tables the reader opens from,
 * and a read waits for a write that got in first. Replacing a translation
 * takes seconds, so on a slow device with a quick download the reader would
 * show a loading state over a text the device already holds (issue #562).
 */

let opening: Promise<void> = Promise.resolve();

/** A reader is on its way to its first chapter. Call the returned function once it has settled, however that went. */
export function readerOpening(): () => void {
    let settled!: () => void;
    opening = new Promise((resolve) => { settled = resolve; });
    return settled;
}

/** Resolves once the reader that is opening has settled; at once when none is, as on the other pages. */
export function readerOpened(): Promise<void> {
    return opening;
}
