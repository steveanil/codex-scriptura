import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { db, getSettings, onReaderDataChanged, saveSettings, setKv } from './index.js';

let stop = () => {};
afterEach(() => stop());

describe('onReaderDataChanged', () => {
    const changes: [string, boolean, () => Promise<unknown>][] = [
        ['a tag written', true, () => db.tags.put({ id: 't', name: 'x', color: '#fff' })],
        ['a saved search deleted', true, () => db.savedSearches.delete('none')],
        ['all annotations cleared', true, () => db.annotations.clear()],
        ['the settings saved', true, async () => saveSettings(await getSettings())],
        ['the named kv record written', true, () => setKv('pad', 1)],
        ['all of kv cleared', true, () => db.kv.clear()],
        ['another kv record written', false, () => setKv('navHistory', 1)],
        ['a text written', false, () => db.verses.put({ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: '' })],
        ['the reader\'s data only read', false, () => db.annotations.toArray()],
    ];
    it.each(changes)('%s: %s', async (_, expected, change) => {
        await db.open();
        let heard = 0;
        stop = onReaderDataChanged(['pad'], () => { heard++; });
        await change();
        expect(heard > 0).toBe(expected);
        stop();
        const before = heard;
        await change();
        expect(heard).toBe(before);
    });
});
