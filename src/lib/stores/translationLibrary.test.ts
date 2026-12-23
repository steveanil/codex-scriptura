import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
    getTranslations: vi.fn(),
    getInstalledTranslationIds: vi.fn(),
    getBookList: vi.fn(),
    getResources: vi.fn(),
    observeInstalledDatasets: vi.fn(() => ({ subscribe: () => {} })),
}));
vi.mock('@codex-scriptura/db', () => db);

const seed = vi.hoisted(() => ({
    installTranslation: vi.fn(),
    removeTranslation: vi.fn(),
}));
vi.mock('../seed', () => seed);

import { requestPaneTranslation, translationLibrary } from './translationLibrary.svelte';

let installed: string[];

function deferred() {
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function fakePane(translation: string) {
    const switched: string[] = [];
    return {
        switched,
        translation,
        switchTranslation: vi.fn(async (id: string) => { switched.push(id); }),
    };
}

beforeEach(async () => {
    vi.clearAllMocks();
    installed = ['KJV'];
    db.getTranslations.mockResolvedValue([]);
    db.getInstalledTranslationIds.mockImplementation(async () => [...installed]);
    db.getResources.mockResolvedValue([]);
    await translationLibrary.refresh();
});

describe('requestPaneTranslation', () => {
    it('passes the translation already on screen through to the pane, which decides', async () => {
        const pane = fakePane('KJV');
        await requestPaneTranslation(pane, 'KJV');
        expect(pane.switched).toEqual(['KJV']);
    });

    it('a later request made while an earlier one is still installing wins', async () => {
        const pane = fakePane('KJV');
        const download = deferred();
        seed.installTranslation.mockImplementationOnce(() => download.promise);
        const first = requestPaneTranslation(pane, 'WEB');
        await requestPaneTranslation(pane, 'KJV');
        installed.push('WEB');
        download.resolve();
        await first;
        expect(pane.switched).toEqual(['KJV']);
    });

    it('a failed install switches nothing', async () => {
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        const pane = fakePane('KJV');
        seed.installTranslation.mockRejectedValueOnce(new Error('offline'));
        await requestPaneTranslation(pane, 'ASV');
        expect(pane.switched).toEqual([]);
    });
});
