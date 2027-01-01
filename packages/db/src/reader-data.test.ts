import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { db, getSettings, onReaderDataChanged, saveSettings, setKv } from './index.js';

let stop = () => {};
afterEach(() => stop());

describe('onReaderDataChanged', () => {
    const changes: [string, 'its own' | 'only the settings' | 'nothing', () => Promise<unknown>][] = [
        ['a tag written', 'its own', () => db.tags.put({ id: 't', name: 'x', color: '#fff' })],
        ['a saved search deleted', 'its own', () => db.savedSearches.delete('none')],
        ['all annotations cleared', 'its own', () => db.annotations.clear()],
        ['the settings saved', 'only the settings', async () => saveSettings(await getSettings())],
        ['a tag and the settings in one transaction', 'its own', () => db.transaction('rw', db.tags, db.settings, async () => { await db.settings.put(await getSettings()); await db.tags.put({ id: 't', name: 'x', color: '#fff' }); })],
        ['the named kv record written', 'its own', () => setKv('pad', 1)],
        ['all of kv cleared', 'its own', () => db.kv.clear()],
        ['another kv record written', 'nothing', () => setKv('navHistory', 1)],
        ['a text written', 'nothing', () => db.verses.put({ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: '' })],
        ['the reader\'s data only read', 'nothing', () => db.annotations.toArray()],
    ];
    it.each(changes)('%s: %s', async (_, expected, change) => {
        await db.open();
        const heard: string[] = [];
        stop = onReaderDataChanged(['pad'], (onlySettings) => { heard.push(onlySettings ? 'only the settings' : 'its own'); });
        await change();
        expect(heard[0] ?? 'nothing').toBe(expected);
        stop();
        const before = heard.length;
        await change();
        expect(heard).toHaveLength(before);
    });
});
