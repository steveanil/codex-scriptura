/**
 * Passage picker e2e suite (issue #514): a typed reference with a verse
 * opens the chapter with that verse in view and flashed, in the pane the
 * picker belongs to.
 *
 * Run with `pnpm test:e2e:picker`. Needs system Chrome (CHROME_PATH to
 * override) and seeded app data; the first run on a fresh profile seeds
 * IndexedDB for 1-2 minutes. Covers: a verse in another book, a verse in
 * the chapter already on screen, a chapter with no verse, a verse and a
 * chapter that do not exist, and the second pane's picker in a split.
 */
import { atRest, ensureServer, framesRun, launch, letTimersRun, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 23 });

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(`console: ${m.text()}`); });

/** Every verse that gets the flash class from now on, with the index of its pane. */
async function recordFlashes() {
    await page.evaluate(() => {
        window.__flashes = [];
        window.__flashObserver?.disconnect();
        const panes = () => [...document.querySelectorAll('.reader-content')];
        window.__flashObserver = new MutationObserver((records) => {
            for (const r of records) {
                const el = r.target;
                if (!(el instanceof HTMLElement) || !el.classList.contains('verse-flash')) continue;
                window.__flashes.push({ verse: Number(el.dataset.verse), pane: panes().findIndex((p) => p.contains(el)) });
            }
        });
        window.__flashObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });
}
const flashes = () => page.evaluate(() => window.__flashes);
/** Nothing on the page says that no flash is coming, so give one its time: the app waits 100 ms at most before it flashes. */
const flashDue = () => letTimersRun(page, 600);

/** Where a pane is, read from its header as the user sees it. */
async function location(paneIdx, solo) {
    const trigger = solo ? page.locator('#book-selector-toggle') : page.locator('.pane-header .select-trigger').nth(paneIdx);
    return `${(await trigger.locator('.book-name').textContent()).trim()} ${(await trigger.locator('.chapter-badge').textContent()).trim()}`;
}

/**
 * Whether the verse's first line lies inside the visible part of the
 * pane's scroll area and is what a tap there would reach. Verses are
 * inline spans, so the first line box is used: the centre of the whole
 * box can fall between lines.
 */
function verseInView(paneIdx, verse) {
    return page.evaluate(([i, v]) => {
        const pane = document.querySelectorAll('.reader-content')[i];
        const el = pane?.querySelector(`.verse[data-verse="${v}"]`);
        const line = el?.getClientRects()[0];
        if (!line) return false;
        const p = pane.getBoundingClientRect();
        if (line.top < p.top - 1 || line.bottom > p.bottom + 1) return false;
        const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
        return !!hit && el.contains(hit);
    }, [paneIdx, verse]);
}

async function waitForVerseInView(paneIdx, verse) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        if (await verseInView(paneIdx, verse)) return true;
        await page.waitForTimeout(100);
    }
    return false;
}

/**
 * The picker closes before the pane has loaded the new chapter, so wait
 * for the header to show where the move ends and the chapter to render.
 */
async function waitForLocation(paneIdx, solo, expected) {
    const deadline = Date.now() + 30000;
    let at = '';
    while (Date.now() < deadline) {
        at = await location(paneIdx, solo);
        if (expected.test(at)) {
            await settled();
            // The flash waits a frame after the chapter renders
            await framesRun(page);
            return at;
        }
        await page.waitForTimeout(100);
    }
    throw new Error(`pane ${paneIdx} never reached ${expected}, still at ${at}`);
}

const VERSE_1 = '.reader-content .verse[data-verse="1"]';
const scrollTop = (paneIdx) => page.evaluate((i) => document.querySelectorAll('.reader-content')[i].scrollTop, paneIdx);
const settled = () => page.waitForFunction(() => !document.querySelector('.reader-loading'), null, { timeout: 30000 });

/** Open a picker with a real click, type the reference, press Enter. */
async function typeReference(trigger, picker, text) {
    await page.locator(trigger).click();
    const input = page.locator(`${picker} .picker-input`);
    await input.waitFor({ timeout: 5000 });
    await input.pressSequentially(text);
    await page.keyboard.press('Enter');
    await page.locator(picker).waitFor({ state: 'detached', timeout: 10000 });
    await settled();
}

try {
    await openReader(page);
    // Every scenario needs a translation with the whole Bible. The select
    // only renders when more than one translation is installed.
    const select = page.locator('#translation-picker');
    if (await select.count() > 0 && (await select.inputValue()) !== 'KJV') {
        await page.selectOption('#translation-picker', 'KJV');
        await page.waitForSelector('.verse[data-verse="1"]', { timeout: 30000 });
    }
    const SOLO = ['#book-selector-toggle', '.passage-picker'];

    // ── A verse in another book ──
    await recordFlashes();
    await typeReference(...SOLO, 'Rom 8:28');
    await waitForLocation(0, true, /^Romans 8$/);
    check('Rom 8:28 opens Romans 8', (await location(0, true)) === 'Romans 8', await location(0, true));
    check('Rom 8:28 brings verse 28 into view', await waitForVerseInView(0, 28), `scrollTop=${await scrollTop(0)}`);
    check('Rom 8:28 flashes verse 28', (await flashes()).some((f) => f.verse === 28 && f.pane === 0), JSON.stringify(await flashes()));

    // ── A verse in the chapter already on screen ──
    // The flash and its smooth scroll over, so neither is taken for the next one's
    await page.waitForFunction(() => !document.querySelector('.verse-flash'), null, { timeout: 10000 });
    await atRest(page, VERSE_1);
    await page.evaluate(() => {
        const pane = document.querySelector('.reader-content');
        pane.scrollTop = pane.scrollHeight;
        pane.querySelector('.verse[data-verse="1"]').dataset.probe = 'kept';
    });
    await atRest(page, VERSE_1);
    check('setup: verse 1 is out of view', !(await verseInView(0, 1)));
    await page.evaluate(() => {
        window.__reloaded = false;
        new MutationObserver(() => { if (document.querySelector('.reader-loading')) window.__reloaded = true; })
            .observe(document.body, { subtree: true, childList: true });
    });
    await recordFlashes();
    await typeReference(...SOLO, 'Rom 8:1');
    await framesRun(page);
    check('Rom 8:1 stays on Romans 8', (await location(0, true)) === 'Romans 8');
    check('Rom 8:1 brings verse 1 into view', await waitForVerseInView(0, 1), `scrollTop=${await scrollTop(0)}`);
    check('Rom 8:1 flashes verse 1', (await flashes()).some((f) => f.verse === 1 && f.pane === 0), JSON.stringify(await flashes()));
    const kept = await page.evaluate(() => document.querySelector('.reader-content .verse[data-verse="1"]')?.dataset.probe === 'kept');
    check('Rom 8:1 does not reload the chapter', kept && !(await page.evaluate(() => window.__reloaded)));

    // ── A chapter with no verse ──
    await recordFlashes();
    await typeReference(...SOLO, 'John 3');
    await waitForLocation(0, true, /^John 3$/);
    await flashDue();
    check('John 3 opens John 3', (await location(0, true)) === 'John 3');
    check('John 3 opens at the top', (await scrollTop(0)) < 5, `scrollTop=${await scrollTop(0)}`);
    check('John 3 flashes nothing', (await flashes()).length === 0, JSON.stringify(await flashes()));

    // ── A verse that does not exist ──
    await typeReference(...SOLO, 'Rom 1');
    await waitForLocation(0, true, /^Romans 1$/);
    await recordFlashes();
    await typeReference(...SOLO, 'John 3:99');
    await waitForLocation(0, true, /^John 3$/);
    await flashDue();
    check('John 3:99 opens John 3', (await location(0, true)) === 'John 3');
    check('John 3:99 renders the chapter', await page.locator('.reader-content .verse[data-verse="16"]').count() === 1);
    check('John 3:99 flashes nothing', (await flashes()).length === 0, JSON.stringify(await flashes()));

    // ── A chapter that does not exist: the pane falls back, the verse is not flashed there ──
    await typeReference(...SOLO, 'Rom 1');
    await waitForLocation(0, true, /^Romans 1$/);
    await recordFlashes();
    await typeReference(...SOLO, 'John 99:1');
    await waitForLocation(0, true, /^John /);
    await flashDue();
    const fallback = await location(0, true);
    check('John 99:1 lands on a real chapter of John', /^John \d+$/.test(fallback) && fallback !== 'John 99', fallback);
    check('John 99:1 does not flash verse 1 there', (await flashes()).length === 0, JSON.stringify(await flashes()));

    // ── Split view: the second pane's picker moves and flashes the second pane only ──
    await typeReference(...SOLO, 'Gen 1');
    await waitForLocation(0, true, /^Genesis 1$/);
    await page.click('#split-pane-btn');
    await page.waitForSelector('.pane-extra .reader-content', { timeout: 30000 });
    await settled();
    const pane0Before = await location(0, false);
    const pane0Scroll = await scrollTop(0);
    await recordFlashes();
    await typeReference('.pane-extra .pane-header .select-trigger', '.pane-extra .passage-picker', 'Ps 23:4');
    await waitForLocation(1, false, /^Psalms? 23$/);
    check('Ps 23:4 opens Psalms 23 in the second pane', /^Psalms? 23$/.test(await location(1, false)), await location(1, false));
    check('Ps 23:4 brings verse 4 into view in the second pane', await waitForVerseInView(1, 4), `scrollTop=${await scrollTop(1)}`);
    const split = await flashes();
    check('Ps 23:4 flashes verse 4 in the second pane', split.some((f) => f.verse === 4 && f.pane === 1), JSON.stringify(split));
    check('Ps 23:4 flashes nothing in the first pane', !split.some((f) => f.pane === 0), JSON.stringify(split));
    check('the first pane has not moved', (await location(0, false)) === pane0Before && (await scrollTop(0)) === pane0Scroll, `${pane0Before} -> ${await location(0, false)}`);

    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.pane-extra', { state: 'detached', timeout: 10000 });
    check('split closes', await page.locator('.pane-extra').count() === 0);

    check('no page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
} catch (e) {
    // A crash is a failure, never a partial pass summary (issue #481)
    console.log(`FAIL  suite aborted: ${e?.stack ?? e}`);
    await ctx.close().catch(() => {});
    if (server) server.kill();
    process.exit(1);
}

await ctx.close();
if (server) server.kill();
finish();
