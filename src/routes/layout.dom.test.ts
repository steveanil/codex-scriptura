// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';

const seed = vi.hoisted(() => ({
    seedCritical: vi.fn<() => Promise<void>>(),
    seedEnhancements: vi.fn<(onCatalog?: () => unknown) => Promise<void>>(),
    resumeEnhancements: vi.fn<(onCatalog?: () => unknown) => Promise<void>>(),
    CriticalSeedError: class CriticalSeedError extends Error {},
}));
vi.mock('$lib/seed', () => seed);
const copy = vi.hoisted(() => ({ restoreLostReader: vi.fn<() => Promise<void>>(), keepReaderCopy: vi.fn<() => Promise<void>>() }));
vi.mock('$lib/reader-copy', () => copy);
vi.mock('$lib/components/CommandPalette.svelte', async () => ({ default: (await import('../../tests/stubs/reader/EmptyStub.svelte')).default }));
vi.mock('$lib/components/GenealogyTreeModal.svelte', async () => ({ default: (await import('../../tests/stubs/reader/EmptyStub.svelte')).default }));

import Layout from './+layout.svelte';
import { translationLibrary } from '$lib/stores/translationLibrary.svelte';

// What the app shell does about the network (issue #596)

const children = createRawSnippet(() => ({ render: () => '<p>the reader</p>' }));
let visibility: DocumentVisibilityState;
/** Every mounted layout listens for as long as the page lives, so a test takes its listeners away again. */
let listening: [string, EventListenerOrEventListenerObject, EventTarget][] = [];

beforeEach(() => {
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const target of [window, document]) {
        const add = target.addEventListener.bind(target);
        vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
            listening.push([type, fn, target]);
            add(type, fn, options);
        });
    }
    window.matchMedia ??= vi.fn(() => ({ matches: true })) as never;
    seed.seedCritical.mockResolvedValue();
    seed.seedEnhancements.mockResolvedValue();
    seed.resumeEnhancements.mockResolvedValue();
    copy.restoreLostReader.mockResolvedValue();
    copy.keepReaderCopy.mockResolvedValue();
});
afterEach(() => {
    cleanup();
    for (const [type, fn, target] of listening) target.removeEventListener(type, fn);
    listening = [];
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

describe('the app shell', () => {
    it('offers a retry after a failed first download, and starts over in place', async () => {
        seed.seedCritical.mockRejectedValueOnce(new seed.CriticalSeedError('The library data could not be downloaded.'));
        render(Layout, { children });
        const button = await screen.findByRole('button', { name: 'Try again' });
        expect(document.body.textContent).toContain('The library data could not be downloaded.');
        expect(seed.seedEnhancements).not.toHaveBeenCalled();

        await fireEvent.click(button);
        await screen.findByText('the reader');
        expect(seed.seedCritical).toHaveBeenCalledTimes(2);
        await vi.waitFor(() => expect(seed.seedEnhancements).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('goes on with the installs when the connection is back, in the tab in use only', async () => {
        render(Layout, { children });
        await screen.findByText('the reader');
        await vi.waitFor(() => expect(listening.map(([type]) => type)).toContain('online'));
        await vi.waitFor(() => expect(seed.seedEnhancements).toHaveBeenCalledTimes(1));

        visibility = 'hidden';
        window.dispatchEvent(new Event('online'));
        expect(seed.resumeEnhancements).not.toHaveBeenCalled();
        visibility = 'visible';
        window.dispatchEvent(new Event('online'));
        expect(seed.resumeEnhancements).toHaveBeenCalledTimes(1);
    });

    it('hidden when the connection comes back, goes on once it is shown, and not each time after that', async () => {
        render(Layout, { children });
        await screen.findByText('the reader');
        await vi.waitFor(() => expect(listening.map(([type]) => type)).toContain('online'));
        await vi.waitFor(() => expect(seed.seedEnhancements).toHaveBeenCalledTimes(1));
        const turn = (state: DocumentVisibilityState) => { visibility = state; document.dispatchEvent(new Event('visibilitychange')); };

        turn('hidden');
        turn('visible');
        expect(seed.resumeEnhancements).not.toHaveBeenCalled();
        turn('hidden');
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('online'));
        turn('visible');
        expect(seed.resumeEnhancements).toHaveBeenCalledTimes(1);
        turn('hidden');
        turn('visible');
        expect(seed.resumeEnhancements).toHaveBeenCalledTimes(1);
    });

    it('looks for a lost reader before anything is read or downloaded, and installs only after their data has been copied', async () => {
        let found!: () => void;
        let copied!: () => void;
        copy.restoreLostReader.mockReturnValue(new Promise((r) => { found = r; }));
        copy.keepReaderCopy.mockReturnValue(new Promise((r) => { copied = r; }));
        render(Layout, { children });
        await vi.waitFor(() => expect(copy.restoreLostReader).toHaveBeenCalledTimes(1));
        await new Promise((r) => setTimeout(r, 50));
        expect(seed.seedCritical).not.toHaveBeenCalled();
        found();
        await screen.findByText('the reader');
        await vi.waitFor(() => expect(listening.map(([type]) => type)).toContain('online'));
        // The connection coming back meanwhile does not get them in before it
        window.dispatchEvent(new Event('online'));
        await new Promise((r) => setTimeout(r, 50));
        expect(seed.seedEnhancements).not.toHaveBeenCalled();
        expect(seed.resumeEnhancements).not.toHaveBeenCalled();
        copied();
        await vi.waitFor(() => expect(seed.seedEnhancements).toHaveBeenCalledTimes(1));
        window.dispatchEvent(new Event('online'));
        expect(seed.resumeEnhancements).toHaveBeenCalledTimes(1);
    });

    it('leaves a first download that failed to its button when the connection comes back', async () => {
        seed.seedCritical.mockRejectedValueOnce(new seed.CriticalSeedError('The library data could not be downloaded.'));
        render(Layout, { children });
        await screen.findByRole('button', { name: 'Try again' });
        await vi.waitFor(() => expect(listening.map(([type]) => type)).toContain('online'));
        window.dispatchEvent(new Event('online'));
        expect(seed.resumeEnhancements).not.toHaveBeenCalled();
    });

    it('has an open Library read a catalog that changed, and leaves an unopened one alone', async () => {
        const refresh = vi.spyOn(translationLibrary, 'refresh').mockResolvedValue();
        const loaded = vi.spyOn(translationLibrary, 'loaded', 'get').mockReturnValue(false);
        render(Layout, { children });
        await vi.waitFor(() => expect(seed.seedEnhancements).toHaveBeenCalledTimes(1));
        const onCatalog = seed.seedEnhancements.mock.calls[0][0]!;
        await onCatalog();
        expect(refresh).not.toHaveBeenCalled();
        loaded.mockReturnValue(true);
        await onCatalog();
        expect(refresh).toHaveBeenCalledTimes(1);
    });
});
