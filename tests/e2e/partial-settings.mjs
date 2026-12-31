/**
 * A settings record missing its sections does not stop the app starting
 * (issue #569). Writes { id, activeTranslation: 'KJV' } into IndexedDB
 * before the app loads, checks the reader opens Genesis 1 in the KJV with
 * the default preferences, then makes one preference change in Settings and
 * checks the stored record is whole.
 *
 * Run with `pnpm test:e2e:partial-settings`. It uses the shared profile and
 * puts the profile's own settings record back at the end, pass or fail.
 */
import { BASE, ensureServer, launch, makeChecker, openReader } from './harness.mjs';

await ensureServer();
const { check, finish } = makeChecker({ plan: 6 });

/** Run in a page of the app's origin that is not the app, so nothing else reads or writes the record meanwhile. */
function settingsRecord(page, write) {
    return page.evaluate((write) => new Promise((resolve, reject) => {
        const req = indexedDB.open('codex-scriptura');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('settings', write === undefined ? 'readonly' : 'readwrite');
            const store = tx.objectStore('settings');
            let result;
            if (write === undefined) store.get('default').onsuccess = (e) => { result = e.target.result; };
            else if (write === null) store.delete('default');
            else store.put(write);
            tx.oncomplete = () => { db.close(); resolve(result); };
            tx.onerror = () => { db.close(); reject(tx.error); };
        };
    }), write);
}

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message.split('\n')[0]));

// The app has to have run once: a profile it never opened has no database to write to
await openReader(page);
await page.goto(`${BASE}/robots.txt`);
const original = await settingsRecord(page);
try {
    await settingsRecord(page, { id: 'default', activeTranslation: 'KJV' });
    if (Object.keys(await settingsRecord(page)).length !== 2) throw new Error('the partial record is not on the device');

    await page.goto(`${BASE}/read?book=Gen&chapter=1`);
    const opened = await page.waitForSelector('.verse[data-osis="Gen.1.1"]', { timeout: 120000 }).then(() => true, () => false);
    const stuck = opened ? '' : await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 80));
    check('the reader opens Genesis 1 with only { id, activeTranslation } stored', opened, stuck);
    if (opened) {
        if (await page.locator('.wn-got-it').count() > 0) await page.click('.wn-got-it');
        const translation = await page.getAttribute('.verse[data-osis="Gen.1.1"]', 'data-translation');
        check('in the KJV', translation === 'KJV', translation);
        const applied = await page.evaluate(() => {
            const s = getComputedStyle(document.documentElement);
            const v = (k) => s.getPropertyValue(k).trim();
            return `${v('--scripture-size')} ${v('--scripture-leading')} ${v('--scripture-measure')} ${v('--font-scripture')} ${document.documentElement.dataset.theme} ${document.documentElement.dataset.density}`;
        });
        check('with the default preferences', applied === '19px 1.95 720px Newsreader, serif dark normal', applied);

        // One preference change made the way a reader makes it: the font size slider, one arrow key
        await page.goto(`${BASE}/settings`);
        await page.waitForSelector('#font-size', { timeout: 30000 });
        await page.focus('#font-size');
        await page.keyboard.press('ArrowRight');
        for (const until = Date.now() + 10000; (await settingsRecord(page))?.fonts?.size !== 20 && Date.now() < until;) await page.waitForTimeout(50);
        await page.goto(`${BASE}/robots.txt`);
        const rec = await settingsRecord(page);
        const whole = !!rec && rec.activeTranslation === 'KJV' && rec.theme === 'dark' && typeof rec.accentColor === 'string'
            && rec.fonts?.size === 20 && ['ui', 'reader', 'greek', 'hebrew'].every((k) => typeof rec.fonts[k] === 'string')
            && typeof rec.reader?.lineHeight === 'number' && rec.reader.columnWidth === 'medium' && rec.reader.density === 'normal'
            && [rec.reader.showVerseNumbers, rec.reader.showRedLetters, rec.reader.paragraphMode].every((b) => b === true)
            && Array.isArray(rec.highlightPresets) && rec.highlightPresets.length === 4;
        check('after one change in Settings the stored record is whole', whole, JSON.stringify(rec));
    }
    check('no page errors', pageErrors.length === 0, pageErrors.join(' / '));
} finally {
    // Leave the shared profile as it was found
    await page.goto(`${BASE}/robots.txt`);
    await settingsRecord(page, original ?? null);
    const back = await settingsRecord(page);
    check('the profile\'s own settings record is put back', JSON.stringify(back) === JSON.stringify(original));
    await ctx.close();
}
finish();
