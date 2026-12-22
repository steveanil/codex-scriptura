/**
 * Reading history e2e suite (issues #471 and #520).
 *
 * Run with `pnpm test:e2e:history`. Every move of the lead pane must end
 * with the chapter on screen, the address bar and the saved last location
 * (`lastBook` / `lastChapter`) in agreement, and only moves the reader made
 * go into the breadcrumb trail. Covers going back (Alt+Left, the strip's
 * back button, a breadcrumb), a command-palette jump, and the browser's own
 * Back after one. The address is compared whole, so a `#verse-` anchor left
 * behind by a move is seen (issue #530). All input is real: clicks, keys,
 * page.goBack() and page.goForward().
 */
import { ensureServer, launch, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker();

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(m.text()); });
// Record every verse that flashes, from the start of each document load
await page.addInitScript(() => {
    window.__flashed = [];
    new MutationObserver((records) => {
        for (const r of records) {
            const el = r.target;
            if (el.classList?.contains('verse-flash') && !window.__flashed.includes(el.dataset.verse)) window.__flashed.push(el.dataset.verse);
        }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
});

// Preference saves are debounced by 500 ms with no flush on unload
const SAVE_WAIT = 900;

function readIdb(store, key) {
    return page.evaluate(async ([store, key]) => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const value = await new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        db.close();
        return value;
    }, [store, key]);
}

/** What the reader shows, what the address bar says, what is stored, and the trail. */
async function snapshot() {
    await page.waitForTimeout(SAVE_WAIT);
    const heading = (await page.locator('.pane-wrapper').first().locator('.chapter-heading').textContent()).trim();
    const url = new URL(page.url());
    const prefs = await readIdb('settings', 'default');
    const hist = await readIdb('kv', 'navHistory');
    return {
        heading,
        address: url.pathname + url.search + url.hash,
        stored: `${prefs?.lastBook} ${prefs?.lastChapter}`,
        trail: (hist?.value?.entries ?? []).map((e) => `${e.book} ${e.chapter}`),
        current: (await page.locator('.breadcrumb-current').textContent().catch(() => '')).trim(),
    };
}

/** The reader address for a ref like 'Gen 2', with no anchor. */
function addressOf(ref) {
    const [book, chapter] = ref.split(' ');
    return `/read?book=${book}&chapter=${chapter}`;
}

function expectAt(label, s, heading, ref, address = addressOf(ref)) {
    check(`${label}: screen shows ${heading}`, s.heading === heading, s.heading);
    check(`${label}: address bar is ${address}`, s.address === address, s.address);
    check(`${label}: saved location is ${ref}`, s.stored === ref, s.stored);
}

async function waitForHeading(text, timeout = 30000) {
    await page.waitForFunction(
        (t) => document.querySelector('.pane-wrapper .chapter-heading')?.textContent?.trim() === t
            && !document.querySelector('.pane-wrapper .reader-loading'),
        text,
        { timeout },
    );
}

/** Open Genesis 1 with an empty trail. The trail lives in kv, so it is cleared between full loads. */
async function freshAtGenesis1() {
    await openReader(page);
    await page.waitForTimeout(SAVE_WAIT);
    await page.evaluate(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete('navHistory'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        db.close();
    });
    await openReader(page);
    await waitForHeading('Genesis 1');
}

async function next(heading) {
    await page.click('#next-chapter');
    await waitForHeading(heading);
}

async function reloadAndCheck(label, heading, ref, address = addressOf(ref)) {
    await page.reload();
    await page.waitForSelector('.reader-content', { timeout: 60000 });
    await waitForHeading(heading, 10000).catch(() => {});
    const s = await snapshot();
    check(`${label}: after reload the screen still shows ${heading}`, s.heading === heading, s.heading);
    check(`${label}: after reload the address bar is ${address}`, s.address === address, s.address);
}

/** Verses flashed since this document loaded, after giving a boot flash time to happen. */
async function flashedSinceLoad() {
    await page.waitForTimeout(1500);
    return page.evaluate(() => window.__flashed);
}

async function paletteJump(query) {
    // Count only what flashes from the jump on
    await page.evaluate(() => { window.__flashed = []; });
    await page.keyboard.press('Control+k');
    // The palette focuses its input a frame after opening; keys typed before
    // that land on whatever had focus (a space would click #next-chapter)
    await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'), null, { timeout: 5000 });
    await page.keyboard.type(query);
    await page.waitForSelector('.result-item:has-text("Jump to reference")', { timeout: 5000 });
    await page.keyboard.press('Enter');
}

let aborted = false;
try {
    // ── #471: Alt+Left ──
    await freshAtGenesis1();
    await next('Genesis 2');
    expectAt('next', await snapshot(), 'Genesis 2', 'Gen 2');
    await next('Genesis 3');
    expectAt('next again', await snapshot(), 'Genesis 3', 'Gen 3');
    const trailBefore = (await snapshot()).trail;
    await page.keyboard.press('Alt+ArrowLeft');
    await waitForHeading('Genesis 2');
    let s = await snapshot();
    expectAt('Alt+Left', s, 'Genesis 2', 'Gen 2');
    check('Alt+Left adds no trail entry', JSON.stringify(s.trail) === JSON.stringify(trailBefore), s.trail.join(', '));
    await reloadAndCheck('Alt+Left', 'Genesis 2', 'Gen 2');

    // ── #471: the strip's back button ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await next('Genesis 3');
    await page.click('.breadcrumb-back-btn');
    await waitForHeading('Genesis 2');
    s = await snapshot();
    expectAt('back button', s, 'Genesis 2', 'Gen 2');
    check('back button adds no trail entry', JSON.stringify(s.trail) === JSON.stringify(['Gen 1', 'Gen 2', 'Gen 3']), s.trail.join(', '));
    await reloadAndCheck('back button', 'Genesis 2', 'Gen 2');

    // ── #471: a click on a breadcrumb ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await next('Genesis 3');
    await page.click('.breadcrumb-item:has-text("Genesis 1")');
    await waitForHeading('Genesis 1');
    s = await snapshot();
    expectAt('breadcrumb', s, 'Genesis 1', 'Gen 1');
    check('breadcrumb adds no trail entry', JSON.stringify(s.trail) === JSON.stringify(['Gen 1', 'Gen 2', 'Gen 3']), s.trail.join(', '));
    await reloadAndCheck('breadcrumb', 'Genesis 1', 'Gen 1');

    // ── #520: a palette jump is a move ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await paletteJump('Ps 23:4');
    await waitForHeading('Psalms 23');
    s = await snapshot();
    // The palette's anchor is the incoming one for the chapter shown, so it stays
    expectAt('palette jump', s, 'Psalms 23', 'Ps 23', '/read?book=Ps&chapter=23#verse-4');
    check('palette jump: the trail holds Genesis 2 then Psalms 23', JSON.stringify(s.trail.slice(-2)) === JSON.stringify(['Gen 2', 'Ps 23']), s.trail.join(', '));
    check('palette jump: the trail marks Psalms 23 as current', s.current === 'Psalms 23', s.current);
    const inView = await page.evaluate(() => {
        const el = document.querySelector('.pane-wrapper .verse[data-verse="4"]');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    check('palette jump: verse 4 is in view', inView);
    const flashed = await page.evaluate(() => window.__flashed);
    check('palette jump: verse 4 flashed', flashed.includes('4'), flashed.join(', '));
    await page.keyboard.press('Alt+ArrowLeft');
    // A wrong landing is a failed check below, not an abort
    await waitForHeading('Genesis 2', 10000).catch(() => {});
    expectAt('Alt+Left after the palette jump', await snapshot(), 'Genesis 2', 'Gen 2');
    await reloadAndCheck('Alt+Left after the palette jump', 'Genesis 2', 'Gen 2');
    let flashedAfterReload = await flashedSinceLoad();
    check('Alt+Left after the palette jump: no verse flashes after reload', flashedAfterReload.length === 0, flashedAfterReload.join(', '));

    // ── #520: the browser's Back after a palette jump only follows the URL ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await paletteJump('Ps 23:4');
    await waitForHeading('Psalms 23');
    const trailAfterJump = (await snapshot()).trail;
    await page.goBack();
    await waitForHeading('Genesis 2', 10000).catch(() => {});
    s = await snapshot();
    expectAt('browser Back', s, 'Genesis 2', 'Gen 2');
    check('browser Back adds no trail entry', JSON.stringify(s.trail) === JSON.stringify(trailAfterJump), `${trailAfterJump.join(', ')} -> ${s.trail.join(', ')}`);

    // ── #520: the route announcer names the passage a palette jump goes to ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await paletteJump('Ps 23:4');
    await page.waitForTimeout(200);
    const announced = await page.evaluate(() => document.querySelector('#svelte-announcer')?.textContent?.trim());
    check('palette jump: the announcer names Psalms 23 at once', announced === 'Psalms 23 - Codex Scriptura', announced);
    await waitForHeading('Psalms 23');
    const announcedAfter = await page.evaluate(() => document.querySelector('#svelte-announcer')?.textContent?.trim());
    check('palette jump: the announcer still names Psalms 23 once it lands', announcedAfter === 'Psalms 23 - Codex Scriptura', announcedAfter);

    // ── #530: a verse anchor does not follow the reader to the next chapter ──
    await freshAtGenesis1();
    await page.goto(`${new URL(page.url()).origin}/read?book=John&chapter=3#verse-16`);
    await waitForHeading('John 3');
    await page.waitForFunction(() => window.__flashed.includes('16'), null, { timeout: 5000 }).catch(() => {});
    const flashedOnOpen = await page.evaluate(() => window.__flashed);
    check('#530: opening John 3#verse-16 flashes verse 16', flashedOnOpen.includes('16'), flashedOnOpen.join(', '));
    await next('John 4');
    expectAt('#530: next chapter', await snapshot(), 'John 4', 'John 4');
    await reloadAndCheck('#530: next chapter', 'John 4', 'John 4');
    flashedAfterReload = await flashedSinceLoad();
    check('#530: no verse flashes after reload', flashedAfterReload.length === 0, flashedAfterReload.join(', '));

    // ── The browser's Back and the reader's Back agree ──
    await freshAtGenesis1();
    await next('Genesis 2');
    await paletteJump('Ps 23');
    await waitForHeading('Psalms 23');
    await page.goBack();
    await waitForHeading('Genesis 2', 10000).catch(() => {});
    expectAt('mixed Back: browser Back', await snapshot(), 'Genesis 2', 'Gen 2');
    await page.click('.breadcrumb-back-btn');
    await waitForHeading('Genesis 1', 10000).catch(() => {});
    s = await snapshot();
    expectAt('mixed Back: one click on the reader\'s Back', s, 'Genesis 1', 'Gen 1');
    check('mixed Back: the trail still holds Genesis 1, Genesis 2 and Psalms 23', JSON.stringify(s.trail) === JSON.stringify(['Gen 1', 'Gen 2', 'Ps 23']), s.trail.join(', '));
    await page.goForward();
    await waitForHeading('Psalms 23', 10000).catch(() => {});
    s = await snapshot();
    expectAt('mixed Back: browser Forward', s, 'Psalms 23', 'Ps 23');
    check('mixed Back: browser Forward adds no trail entry', JSON.stringify(s.trail) === JSON.stringify(['Gen 1', 'Gen 2', 'Ps 23']), s.trail.join(', '));

    // ── #531: a passage opened from a link is saved as the last location ──
    await freshAtGenesis1();
    await next('Genesis 2');
    expectAt('#531: next', await snapshot(), 'Genesis 2', 'Gen 2');
    await page.goto(`${new URL(page.url()).origin}/read?book=Isa&chapter=40`);
    await waitForHeading('Isaiah 40');
    expectAt('#531: opened from a link', await snapshot(), 'Isaiah 40', 'Isa 40');
    await page.goto(`${new URL(page.url()).origin}/read`);
    await waitForHeading('Isaiah 40', 10000).catch(() => {});
    expectAt('#531: a bare /read afterwards', await snapshot(), 'Isaiah 40', 'Isa 40');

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
