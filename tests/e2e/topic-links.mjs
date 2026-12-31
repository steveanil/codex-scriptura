/**
 * Topic links open where they point (issues #511, #469).
 *
 * Run with `pnpm test:e2e:topics`. A whole-chapter topic reference opens
 * its chapter at the top even when the reader was left scrolled far down
 * another chapter; a verse reference still lands on its verse; reloading
 * a chapter still resumes its scroll, and a split still restores its
 * second pane's. A link to a topic opened before the topical index is
 * installed waits for it and then opens the topic.
 */
import { atRest, BASE, ensureServer, forgetDataset, framesRun, launch, letTimersRun, makeChecker, openReader, textNow, waitForAsync, wheelOver } from './harness.mjs';

const server = await ensureServer();
const { check, finish, abort } = makeChecker({ plan: 15 });
const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

/**
 * Wait until the saved split layout satisfies `predicate`, a function
 * source run in the page against the layout (or null).
 */
const layoutSaved = (predicate, what) => waitForAsync(page, `(async () => {
    const layout = await new Promise((resolve) => {
        const req = indexedDB.open('codex-scriptura');
        req.onsuccess = () => {
            const db = req.result;
            const get = db.transaction('kv').objectStore('kv').get('splitPanes');
            get.onsuccess = () => { resolve(get.result?.value ?? null); db.close(); };
            get.onerror = () => { resolve(null); db.close(); };
        };
        req.onerror = () => resolve(null);
    });
    return (${predicate})(layout);
})()`, { timeout: 10000, what });

/** Scroll state of a pane's reader content, by CSS selector. */
const scrollState = (selector) => page.evaluate((sel) => {
    const el = document.querySelector(sel);
    const range = el.scrollHeight - el.clientHeight;
    return { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight, fraction: range > 0 ? el.scrollTop / range : 0 };
}, selector);

/** Wait until a chapter is on screen and no pane is loading. */
async function chapterShown(heading) {
    await page.waitForFunction(
        (h) => [...document.querySelectorAll('.chapter-heading')].some((e) => e.textContent.trim() === h),
        heading, { timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('.reader-loading'), null, { timeout: 30000 });
}

/** The workspace puts a saved scroll back two frames after it has read the layout. Nothing on the page says so when there is none to put back, so the page's own clock gives it half a second. */
const afterRestore = async () => {
    await letTimersRun(page, 500);
    await framesRun(page);
};

/**
 * Wheel a pane's content back to the top, then down until it is past
 * `target` of the way through. Starting from the top makes sure the
 * wheel really scrolls, whatever the pane restored.
 */
async function wheelTo(selector, target) {
    for (let i = 0; i < 60 && (await scrollState(selector)).top > 0; i++) await wheelOver(page, selector, -3000);
    for (let i = 0; i < 60 && (await scrollState(selector)).fraction < target; i++) await wheelOver(page, selector, 300);
    return (await scrollState(selector)).fraction;
}

const LEAD = '.pane-wrapper:not(.pane-extra) .reader-content';
const EXTRA = '.pane-extra .reader-content';

try {
    await openReader(page);

    // ── 1. A whole-chapter link opens at the top, not at the last chapter's scroll ──
    await page.goto(`${BASE}/read?book=Isa&chapter=41`);
    await chapterShown('Isaiah 41');
    await afterRestore();
    const isaFraction = await wheelTo(LEAD, 0.7);
    check('Isaiah 41 scrolled well past half way with the wheel', isaFraction > 0.6, isaFraction.toFixed(2));
    await layoutSaved((l) => l?.locations?.[0]?.book === 'Isa' && l.locations[0].chapter === 41 && l.scrolls?.[0] > 0.5,
        'the Isaiah 41 scroll to be saved');

    await page.goto(`${BASE}/search?topic=aaron`);
    const chapterRef = page.locator('.topic-ref[title="Exod.28"]').first();
    await chapterRef.waitFor({ timeout: 60000 });
    await chapterRef.click();
    await page.waitForURL(/\/read\?book=Exod&chapter=28/, { timeout: 60000 });
    await chapterShown('Exodus 28');
    await afterRestore();
    const exod = await scrollState(LEAD);
    check('Exodus 28 is long enough that the check means something', exod.height > exod.client + 1000, `${exod.height} vs ${exod.client}`);
    check('Exodus 28 opens at the top', exod.top <= 1, `scrollTop ${exod.top}`);
    const address = await page.evaluate(() => ({ search: location.search, hash: location.hash, path: location.pathname }));
    check('the address is the chapter, with no verse', address.path === '/read' && address.search === '?book=Exod&chapter=28' && address.hash === '', JSON.stringify(address));
    check('no verse is flashing', await page.locator('.verse-flash').count() === 0);

    // ── 2. A verse link still lands on its verse ──
    await page.goto(`${BASE}/search?topic=aaron`);
    const verseRef = page.locator('.topic-ref[title="Josh.21.4"]').first();
    await verseRef.waitFor({ timeout: 60000 });
    await verseRef.click();
    await page.waitForURL(/\/read\?book=Josh&chapter=21/, { timeout: 60000 });
    const flashed = await page.waitForFunction(
        () => document.querySelector('.verse[data-verse="4"]')?.classList.contains('verse-flash'),
        null, { timeout: 20000, polling: 'raf' }).then(() => true).catch(() => false);
    check('Joshua 21:4 flashes', flashed);
    // The flash scrolls smoothly; measure where it ends
    await atRest(page, '.verse[data-verse="4"]');
    const inView = await page.evaluate((sel) => {
        const box = document.querySelector(sel).getBoundingClientRect();
        const v = document.querySelector('.verse[data-verse="4"]').getBoundingClientRect();
        return v.top >= box.top && v.bottom <= box.bottom;
    }, LEAD);
    check('Joshua 21:4 is in view', inView);

    // ── 3. Reloading a chapter resumes its scroll ──
    // Isaiah 40, not 41: the profile still holds Isaiah 41's scroll from section 1
    await page.goto(`${BASE}/read?book=Isa&chapter=40`);
    await chapterShown('Isaiah 40');
    await afterRestore();
    const resumed = await wheelTo(LEAD, 0.5);
    await layoutSaved((l) => l?.locations?.[0]?.chapter === 40 && l.scrolls?.[0] > 0.4, 'the Isaiah 40 scroll to be saved');
    await page.reload();
    await chapterShown('Isaiah 40');
    await page.waitForFunction((sel) => document.querySelector(sel)?.scrollTop > 0, LEAD, { timeout: 10000 }).catch(() => {});
    await afterRestore();
    const back = await scrollState(LEAD);
    check('reloading Isaiah 40 resumes its scroll', resumed > 0.3 && Math.abs(back.fraction - resumed) < 0.1, `${back.fraction.toFixed(2)} vs ${resumed.toFixed(2)}`);

    // ── 4. A split restores its second pane's scroll ──
    await page.click('#split-pane-btn');
    await page.waitForSelector('.pane-extra .verse[data-verse="1"]', { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('.reader-loading'), null, { timeout: 30000 });
    const extra = await wheelTo(EXTRA, 0.5);
    await layoutSaved((l) => l?.count === 2 && l.scrolls?.[1] > 0.4, 'the second pane\'s scroll to be saved');
    await page.reload();
    await page.waitForSelector('.pane-extra .verse[data-verse="1"]', { timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('.reader-loading'), null, { timeout: 30000 });
    await page.waitForFunction((sel) => document.querySelector(sel)?.scrollTop > 0, EXTRA, { timeout: 10000 }).catch(() => {});
    await afterRestore();
    const extraBack = await scrollState(EXTRA);
    check('reloading restores the second pane\'s scroll', extra > 0.3 && Math.abs(extraBack.fraction - extra) < 0.1, `${extraBack.fraction.toFixed(2)} vs ${extra.toFixed(2)}`);

    await page.keyboard.press('Control+\\');
    await page.waitForSelector('.pane-extra', { state: 'detached', timeout: 10000 }).catch(() => {});
    check('the split closes again', await page.locator('.pane-extra').count() === 0);

    // ── 5. A topic link opened before the topical index is there (issue #469) ──
    // The index is taken off the profile and its download held, so the page is on the link first every time
    await forgetDataset(page, 'naves-topics', 'topics');
    let arrive;
    const held = new Promise((r) => { arrive = r; });
    let asked = 0;
    await page.route('**/data/naves-topics.json', async (route) => { asked++; await held; await route.continue(); });
    await page.goto(`${BASE}/search?topic=aaron`);
    for (const until = Date.now() + 60000; asked === 0 && Date.now() < until;) await page.waitForTimeout(50);
    await page.waitForSelector('#search-input');
    await letTimersRun(page, 500);
    const DENIED = 'No topics match';
    const early = await page.evaluate((denied) => ({ topic: document.querySelector('.topic-detail .topic-name')?.textContent ?? null, denied: document.querySelector('main').innerText.includes(denied), search: location.search }), DENIED);
    check('with the topical index still downloading, the link opens no topic and the page does not say there is none', asked === 1 && early.topic === null && !early.denied && /topic=aaron/.test(early.search), `asked for ${asked} time(s), ${JSON.stringify(early)}`);
    arrive();
    const name = page.locator('.topic-detail .topic-name');
    await name.waitFor({ timeout: 120000 }).catch(() => {});
    const landed = { topic: await textNow(page, '.topic-detail .topic-name'), search: await page.evaluate(() => location.search) };
    check('when the index lands, the topic the link names opens by itself and the address still names it', landed.topic === 'Aaron' && /topic=aaron/.test(landed.search), JSON.stringify(landed));
    await page.unroute('**/data/naves-topics.json');
    const lateRef = page.locator('.topic-ref[title="Exod.28"]').first();
    await lateRef.waitFor({ timeout: 10000 }).then(() => lateRef.click()).catch(() => {});
    await chapterShown('Exodus 28').catch(() => {});
    check('and its references open their chapters', new URL(page.url()).search === '?book=Exod&chapter=28', page.url());

    await page.goto(`${BASE}/search?mode=topics&q=zzzz`);
    check('a topic that no index has is denied in the words looked for above', await page.locator('main', { hasText: DENIED }).waitFor({ timeout: 20000 }).then(() => true, () => false));

    check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (err) {
    console.error(err);
    await ctx.close();
    abort(String(err).split('\n')[0]);
}

await ctx.close();
if (server) process.kill(-server.pid);
finish();
