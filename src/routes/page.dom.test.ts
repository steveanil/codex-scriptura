// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/svelte';
import { readerOpened, readerOpening } from '$lib/reader/opening';

const nav = vi.hoisted(() => ({ goto: vi.fn<() => Promise<void>>() }));
vi.mock('$app/navigation', () => nav);

import RootPage from './+page.svelte';

// The installed app starts on "/", which has no reader of its own (issue
// #562): the background installs wait for the one it is about to open.

let arrive!: () => void;
let fail!: (err: Error) => void;
beforeEach(() => {
    nav.goto.mockImplementation(() => new Promise((resolve, reject) => { arrive = resolve; fail = reject; }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const settle = () => new Promise((r) => setTimeout(r, 0));
/** What the layout does: ask once the page is mounted. */
function askToInstall() {
    const asked = { may: false };
    void readerOpened().then(() => { asked.may = true; });
    return asked;
}

describe('the root page holds the background installs for the reader it opens', () => {
    it('until that reader shows its first chapter', async () => {
        render(RootPage);
        const installs = askToInstall();
        await settle();
        expect(installs.may).toBe(false);

        // The navigation creates the reader, which announces itself, and then settles
        const readerSettled = readerOpening();
        arrive();
        await settle();
        expect(installs.may).toBe(false);
        readerSettled();
        await settle();
        expect(installs.may).toBe(true);
    });

    it('not when the reader cannot be opened', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        render(RootPage);
        const installs = askToInstall();
        fail(new Error('chunk missing'));
        await settle();
        expect(installs.may).toBe(true);
        expect(error).toHaveBeenCalled();
    });

    it('not when the page is left before that', async () => {
        const { unmount } = render(RootPage);
        const installs = askToInstall();
        await settle();
        expect(installs.may).toBe(false);
        unmount();
        await settle();
        expect(installs.may).toBe(true);
    });
});
