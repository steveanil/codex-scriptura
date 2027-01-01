/**
 * A lost database does not cost the reader their notes (issue #633).
 *
 * Run with `pnpm test:e2e:reader-copy`. Covers the real private file system
 * and the order of the start, which the unit tests stand in for: a highlight
 * given with the mouse is in the copy outside the database; with the
 * database removed from the disk while the browser is closed, the next start
 * has the highlight and the settings back before the reader opens, says so,
 * and makes a copy of its own; what is taken away afterwards is not in that
 * copy; and clearing the site's data leaves nothing to come back.
 *
 * It removes databases, so it has a profile of its own, made and removed
 * here. That takes two downloads of the KJV from this machine.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BASE, ensureServer, launch, makeChecker } from './harness.mjs';

const PROFILE = fileURLToPath(new URL('../../.e2e/reader-copy-profile', import.meta.url));

await ensureServer();
const { check, finish } = makeChecker({ plan: 12 });
fs.rmSync(PROFILE, { recursive: true, force: true });

const pageErrors = [];
let ctx, page;
async function open() {
    ctx = await launch({}, PROFILE);
    page = ctx.pages()[0] ?? await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message.split('\n')[0]));
}
const read = async (book, chapter) => {
    await page.goto(`${BASE}/read${book ? `?book=${book}&chapter=${chapter}` : ''}`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 180000 });
};

/** Every file of the copy, and how many annotations and which theme each holds. */
const files = () => page.evaluate(async () => {
    const out = [];
    const folder = await navigator.storage.getDirectory().then((root) => root.getDirectoryHandle('reader-copy')).catch(() => null);
    if (folder) for await (const [name, handle] of folder) {
        const text = await (await handle.getFile()).text();
        const whole = text.endsWith('}') ? JSON.parse(text) : null;
        out.push({ name, annotations: whole?.annotations.length, theme: whole?.settings.theme });
    }
    return out;
}).catch(() => []);
async function copyHolds(annotations, theme) {
    let last = [];
    for (const until = Date.now() + 30000; Date.now() < until; await page.waitForTimeout(200)) {
        last = await files();
        if (last.length === 1 && last[0].annotations === annotations && last[0].theme === theme) break;
    }
    return last;
}
const holds = (found, annotations, theme) => found.length === 1 && found[0].annotations === annotations && found[0].theme === theme;

const tinted = (n) => page.evaluate((n) => !!document.querySelector(`.verse[data-verse="${n}"]`)?.style.backgroundColor, n);
const becomes = async (n, on) => { for (const until = Date.now() + 10000; await tinted(n) !== on && Date.now() < until;) await page.waitForTimeout(50); return tinted(n); };
async function selectVerse(n) {
    const at = await page.locator(`.verse[data-verse="${n}"]`).first().evaluate((el) => {
        el.scrollIntoView({ block: 'center' });
        const r = el.getClientRects()[0];
        return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 };
    });
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.selection-toolbar', { timeout: 10000 });
}
const message = () => page.locator('.toast-message').allInnerTexts();

try {
    await open();
    await read('Ruth', 2);
    check('a new reader is told nothing', (await message()).length === 0, (await message()).join());
    await page.click('.sidebar #nav-settings');
    await page.getByRole('radiogroup', { name: 'Theme', exact: true }).getByRole('radio', { name: 'Light', exact: true }).click();
    await page.click('.sidebar #nav-read');
    await page.waitForSelector('.verse[data-osis="Ruth.2.4"]', { timeout: 30000 });
    await selectVerse(4);
    await page.locator('.selection-toolbar .color-btn').first().click();
    check('a highlight is given', await becomes(4, true));
    const first = await copyHolds(1, 'light');
    check('it is in the one copy, with the theme', holds(first, 1, 'light'), JSON.stringify(first));
    await ctx.close();

    fs.rmSync(`${PROFILE}/Default/IndexedDB`, { recursive: true });
    await open();
    await read();
    const place = await page.getAttribute('.verse[data-verse="1"]', 'data-osis');
    check('without its database the reader opens where it was', place === 'Ruth.2.1', place);
    check('in the theme it had', await page.evaluate(() => document.documentElement.dataset.theme) === 'light');
    check('with the highlight', await becomes(4, true));
    const said = await message();
    check('and is told that, and of when the copy was', said.length === 1 && /are back, from the automatic copy of .*\d/.test(said[0]), said.join());
    const second = await copyHolds(1, 'light');
    check('this database has a copy of its own, and the old one is gone', holds(second, 1, 'light') && second[0].name.split('.')[0] !== first[0]?.name.split('.')[0], JSON.stringify(second));

    await page.click('.toast-close');
    await selectVerse(4);
    await page.click('.selection-toolbar .eraser-btn');
    check('the highlight is taken away', !await becomes(4, false));
    const third = await copyHolds(0, 'light');
    check('and is not in the copy any more', holds(third, 0, 'light'), JSON.stringify(third));

    // What a person does who clears the site's data in the browser
    await page.goto(`${BASE}/robots.txt`);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'all' });
    await read();
    const after = { place: await page.getAttribute('.verse[data-verse="1"]', 'data-osis'), said: await message() };
    check('after the site\'s data was cleared it is a new app, without a message', after.place === 'Gen.1.1' && after.said.length === 0, JSON.stringify(after));
    check('no page errors', pageErrors.length === 0, pageErrors.join(' / '));
} finally {
    await ctx?.close().catch(() => {});
    fs.rmSync(PROFILE, { recursive: true, force: true });
}
finish();
