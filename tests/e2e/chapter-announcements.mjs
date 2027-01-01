/**
 * Chapter announcements e2e suite (issue #557).
 *
 * Run with `pnpm test:e2e:announcements`. A move of the reader is announced
 * once, with the chapter it landed on, and never moves focus. The page has
 * two announcers for this: SvelteKit's, which hears of a move that goes
 * through the router (the command palette, the browser's Back), and the
 * app's own, for the moves the reader makes in place. The suite records what
 * is added to every live region, so a move told by both, or by neither, is
 * seen. It reads the page's live regions; it is not a screen reader.
 */
import { ensureServer, launch, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 49 });

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

await page.addInitScript(() => {
    window.__said = [];
    const live = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
    const say = (region, text) => {
        const words = text.replace(/\s+/g, ' ').trim();
        if (words) window.__said.push({ by: region.id === 'svelte-announcer' ? 'router' : region.matches('.announcer') ? 'reader' : 'other', words });
    };
    new MutationObserver((records) => {
        for (const r of records) {
            const region = (r.target.nodeType === 1 ? r.target : r.target.parentElement)?.closest(live);
            if (!region) continue;
            if (r.type === 'characterData') say(region, r.target.textContent);
            else for (const n of r.addedNodes) say(region, n.textContent ?? '');
        }
    }).observe(document, { subtree: true, childList: true, characterData: true });

    // Reads of the verses fail while this is set
    window.__failReads = false;
    for (const name of ['getAll', 'openCursor', 'get']) {
        const real = IDBIndex.prototype[name];
        IDBIndex.prototype[name] = function (...args) {
            if (window.__failReads && this.objectStore.name === 'verses') throw new DOMException('forced by the suite', 'UnknownError');
            return real.apply(this, args);
        };
    }
});

const pane = (i) => page.locator('.pane-wrapper').nth(i);
const headingOf = (i) => pane(i).locator('.chapter-heading').textContent({ timeout: 1000 }).then((t) => t.trim()).catch(() => null);

async function waitForHeading(text, i = 0) {
    await page.waitForFunction(([t, i]) => {
        const p = document.querySelectorAll('.pane-wrapper')[i];
        return p?.querySelector('.chapter-heading')?.textContent?.trim() === t && !p.querySelector('.reader-loading');
    }, [text, i], { timeout: 30000 });
}

const focused = () => page.evaluate(() => document.activeElement === window.__pressed);
const rememberFocus = () => page.evaluate(() => { window.__pressed = document.activeElement; });
const forget = () => page.evaluate(() => { window.__said = []; });
const SETTLE = 1200;
async function said() {
    await page.waitForTimeout(SETTLE);
    return page.evaluate(() => window.__said.filter((s) => s.by !== 'other').map((s) => `${s.by}: ${s.words}`));
}

/** Make a move, wait for its chapter, and check that this is all that was said. */
async function expectSaid(label, act, heading, words, i = 0) {
    await forget();
    await act();
    await waitForHeading(heading, i).catch(() => {});
    const heard = await said();
    const want = words === null ? [] : [words];
    check(`${label}: ${words === null ? 'nothing is said' : `"${words}", once`}`, JSON.stringify(heard) === JSON.stringify(want) && await headingOf(i) === heading, `${heard.join(' | ') || 'nothing'}, on ${await headingOf(i)}`);
}

/** Press a control from the keyboard; focus has to stay on it. */
async function expectPressed(label, locator, heading, words, i = 0) {
    await locator.focus();
    await rememberFocus();
    await expectSaid(label, () => page.keyboard.press('Enter'), heading, words, i);
    check(`${label}: focus stays on the control`, await focused());
}

async function pick(reference, i = 0) {
    const split = await page.locator('.pane-extra').count() > 0;
    await (split ? pane(i).locator('.select-trigger').first() : page.locator('#book-selector-toggle')).click();
    await page.waitForFunction(() => document.activeElement?.classList.contains('picker-input'));
    await page.keyboard.type(reference);
    await page.keyboard.press('Enter');
}

async function paletteJump(query) {
    await page.keyboard.press('Control+k');
    await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'));
    await page.keyboard.type(query);
    await page.waitForSelector('.result-item:has-text("Jump to reference")', { timeout: 5000 });
    await page.keyboard.press('Enter');
}

async function setLayer(name, on) {
    await page.click('.layers-btn');
    const row = page.getByRole('menuitemcheckbox', { name });
    if ((await row.getAttribute('aria-checked') === 'true') !== on) await row.click();
    await page.click('.layers-overlay', { position: { x: 5, y: 400 } });
}

let aborted = false;
try {
    await openReader(page);
    await waitForHeading('Genesis 1');
    check('one announcer of the app, in the page and out of sight', await page.locator('.announcer').count() === 1
        && await page.evaluate(() => { const r = document.querySelector('.announcer').getBoundingClientRect(); return r.width <= 1 && r.height <= 1; }));
    check('opening the reader: nothing is said', (await said()).length === 0, (await said()).join(' | '));

    // ── The reader's own controls ──
    const next = page.locator('#next-chapter');
    const prev = page.locator('#prev-chapter');
    await expectPressed('Next chapter', next, 'Genesis 2', 'reader: Genesis 2');
    await expectPressed('Next chapter again', next, 'Genesis 3', 'reader: Genesis 3');
    await expectPressed('Previous chapter', prev, 'Genesis 2', 'reader: Genesis 2');
    await next.focus();
    await rememberFocus();
    await expectSaid('Alt+Left', () => page.keyboard.press('Alt+ArrowLeft'), 'Genesis 3', 'reader: Genesis 3');
    check('Alt+Left: focus stays where it was', await focused());
    await expectPressed('the trail\'s Back button', page.locator('.breadcrumb-back-btn'), 'Genesis 2', 'reader: Genesis 2');
    await expectPressed('the trail\'s Back button, to the start of the trail', page.locator('.breadcrumb-back-btn'), 'Genesis 1', 'reader: Genesis 1');
    await expectPressed('the trail\'s Back button with nothing further back', page.locator('.breadcrumb-back-btn'), 'Genesis 1', null);
    await expectPressed('a crumb', page.locator('.breadcrumb-item:has-text("Genesis 3")'), 'Genesis 3', 'reader: Genesis 3');
    // A cross-reference, and Back from it, while the trail (six chapters) still holds them all
    await pick('Gen 1');
    await waitForHeading('Genesis 1');
    await setLayer(/Cross-references/, true);
    await page.locator('.xref-indicator').first().click();
    await said();
    await expectSaid('a cross-reference', () => page.click('.xref-pill:has-text("John 1:1")'), 'John 1', 'reader: John 1');
    await setLayer(/Cross-references/, false);
    await expectSaid('Alt+Left from it', () => page.keyboard.press('Alt+ArrowLeft'), 'Genesis 1', 'reader: Genesis 1');
    const onTrigger = () => page.evaluate(() => document.activeElement?.id === 'book-selector-toggle');
    await expectSaid('the passage picker', () => pick('Gen 50'), 'Genesis 50', 'reader: Genesis 50');
    check('the passage picker: focus is back on its trigger', await onTrigger());
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('picker-input'));
    await page.locator('.chapter-btn', { hasText: /^49$/ }).focus();
    await expectSaid('a chapter button in the picker', () => page.keyboard.press('Enter'), 'Genesis 49', 'reader: Genesis 49');
    check('a chapter button in the picker: focus is back on its trigger', await onTrigger());
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('picker-input'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.passage-picker', { state: 'detached' });
    check('Escape in the picker: focus is back on its trigger', await onTrigger());
    await pick('Gen 50');
    await waitForHeading('Genesis 50');
    await expectPressed('Next chapter over the end of a book', next, 'Exodus 1', 'reader: Exodus 1');
    await pick('Ruth 1');
    await waitForHeading('Ruth 1');
    await said();
    await expectPressed('the chapter strip', page.locator('.reader-nav-center .chapter-pill', { hasText: /^3$/ }), 'Ruth 3', 'reader: Ruth 3');

    // ── A quick walk ──
    await pick('Gen 1');
    await waitForHeading('Genesis 1');
    await said();
    await next.focus();
    await rememberFocus();
    await expectSaid('five quick presses of Next', async () => {
        for (let i = 0; i < 5; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(250); }
    }, 'Genesis 6', 'reader: Genesis 6');
    check('five quick presses of Next: focus stays on the button', await focused());

    // ── A move that fails ──
    await pick('Gen 1');
    await waitForHeading('Genesis 1');
    await said();
    await next.focus();
    await rememberFocus();
    await page.evaluate(() => { window.__failReads = true; });
    await expectSaid('a chapter that cannot be read', () => page.keyboard.press('Enter'), 'Genesis 1', null);
    check('a chapter that cannot be read: a toast says so', await page.evaluate(() => window.__said.some((s) => s.words.startsWith('That passage could not be loaded'))));
    await page.evaluate(() => { window.__failReads = false; });
    check('a chapter that cannot be read: focus stays on the button', await focused());

    // ── Moves through the router ──
    await expectSaid('a palette jump', () => paletteJump('Ps 23:4'), 'Psalms 23', 'router: Psalms 23 - Codex Scriptura');
    await expectSaid('Next after it', () => next.click(), 'Psalms 24', 'reader: Psalms 24');
    await expectSaid('a palette jump to where the last one went', () => paletteJump('Ps 23:4'), 'Psalms 23', 'reader: Psalms 23');
    await expectSaid('the browser\'s Back', () => page.goBack(), 'Psalms 24', 'router: Psalms 24 - Codex Scriptura');
    await expectSaid('the browser\'s Forward', () => page.goForward(), 'Psalms 23', 'router: Psalms 23 - Codex Scriptura');
    await page.click('#nav-search');
    await page.waitForSelector('#nav-search[aria-current="page"]');
    await said();
    await expectSaid('coming back from another page', () => page.click('#nav-read'), 'Psalms 23', 'router: Psalms 23 - Codex Scriptura');

    // ── Another translation of the same chapter: the picker says its own value ──
    const other = await page.evaluate(() => [...document.querySelectorAll('#translation-picker option')].map((o) => o.value).find((v) => v === 'WEB'));
    if (other) {
        await expectSaid('another translation of the same chapter', async () => {
            await page.selectOption('#translation-picker', other);
            await page.waitForSelector(`.verse[data-translation="${other}"]`);
        }, 'Psalms 23', null);
        await page.selectOption('#translation-picker', 'KJV');
        await page.waitForSelector('.verse[data-translation="KJV"]');
        await page.waitForTimeout(900);
    }

    // ── A split ──
    await forget();
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.pane-extra .verse');
    const nextIn = (i) => pane(i).getByRole('button', { name: 'Next chapter', exact: true });
    await said();
    await expectPressed('a split: Next in the first pane', nextIn(0), 'Psalms 24', 'reader: Psalms 24', 0);
    await expectPressed('a split: Next in the second pane', nextIn(1), 'Psalms 24', 'reader: Psalms 24, second pane', 1);
    await expectSaid('a split: the second pane\'s picker', () => pick('John 3:16', 1), 'John 3', 'reader: John 3, second pane', 1);
    await page.click('#split-pane-btn');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra .chapter-heading').length === 2);
    await said();
    await expectPressed('a split: Next in the third pane', nextIn(2), 'Psalms 25', 'reader: Psalms 25, third pane', 2);
    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.pane-extra', { state: 'detached' });

    check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
} catch (err) {
    aborted = true;
    console.error(`ABORTED: ${err?.stack ?? err}`);
    if (pageErrors.length) console.error(`page errors: ${pageErrors.join(' | ')}`);
}

await ctx.close();
if (server) server.kill();
// A run that bailed out has not checked everything, so it must not print a pass summary (issue #481)
if (aborted) process.exit(1);
finish();
