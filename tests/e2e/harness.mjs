/**
 * Shared harness for the headless e2e suites.
 *
 * Uses playwright-core with the system Chrome (no bundled browsers) and a
 * persistent profile in .e2e/chrome-profile so IndexedDB seeding (1-2 min
 * on first run) is paid once, not per run. The dev service worker serves
 * stale modules, so it is always blocked. Starts the dev server on :5199
 * itself if nothing is listening, and refuses the server of another checkout.
 *
 * E2E_PORT and E2E_PROFILE=/abs/dir choose another port and profile. Suites
 * run side by side on one server started beforehand, with a profile each,
 * since Chrome locks it; a second dev server in the same checkout reloads
 * every page of the first as it starts. An empty directory is a fresh
 * profile. The profile belongs to the suites: openReader clears its
 * annotations, saved searches, scratch pad and settings, so a directory
 * that holds a profile no suite made is refused.
 *
 * What a suite starts from is a fixture (STUDY below). openReader makes it
 * and then checks it, so a result does not depend on what an earlier run
 * left behind (issue #481).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = Number(process.env.E2E_PORT || 5199);
export const BASE = `http://localhost:${PORT}`;

const OWN_PROFILE = fileURLToPath(new URL('../../.e2e/chrome-profile', import.meta.url));
const PROFILE_DIR = process.env.E2E_PROFILE || OWN_PROFILE;
/** Left in every profile the suites make, and copied along with it. */
const PROFILE_MARK = 'made-by-the-e2e-suites';

/** Make sure `profile` is the suites' to clear: their own directory, one they made before or an empty one. */
function claimProfile(profile) {
    const mark = path.join(profile, PROFILE_MARK);
    if (fs.existsSync(mark)) return;
    if (path.resolve(profile) !== OWN_PROFILE && fs.existsSync(profile) && fs.readdirSync(profile).length > 0) {
        throw new Error(`${profile} holds a profile without the mark of the browser suites, and they clear the notes and settings of the one they run on. Name a new or empty directory`);
    }
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(mark, '');
}

/**
 * The state the suites are written against: exactly these translations
 * installed, every other dataset as the served manifest has it, factory
 * settings with `settings` on top, KJV on show in one pane at Genesis 1, no
 * rail, no What's New, and no annotations or scratch pad. OEB is in it
 * because its "(partial)" label sets the width of the translation picker.
 * A suite that serves the app another manifest than the build's, by request
 * interception, gives the function that makes it as `manifest`.
 */
export const STUDY = { translations: ['KJV', 'WEB', 'OEB'], settings: {} };

async function serverUp() {
    try {
        const res = await fetch(`${BASE}/read`);
        return res.ok;
    } catch {
        return false;
    }
}

const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url));
/** A page every dev server of this checkout hands out as it is written. */
const APP_PAGE = fs.realpathSync(path.join(CHECKOUT, 'src/app.html'));
/** The version of the last build here. Every build has another, and `vite preview` serves it. */
const BUILT = path.join(CHECKOUT, '.svelte-kit/output/client/_app/version.json');

/** Throw unless the server on the port is this checkout's, its dev server or a preview of its build: a suite on another one's tests other code. */
async function isOwnServer() {
    const text = (url) => fetch(`${BASE}${url}`).then((res) => (res.ok ? res.text() : ''));
    if (await text(`/@fs${encodeURI(APP_PAGE)}`) === fs.readFileSync(APP_PAGE, 'utf8')) return;
    if (fs.existsSync(BUILT) && await text('/_app/version.json') === fs.readFileSync(BUILT, 'utf8')) {
        console.log('INFO  this is the production build in this checkout, not its source');
        return;
    }
    throw new Error(`the server on :${PORT} is not of ${CHECKOUT}: it gives out neither this source nor the last build here, so the suite would test other code. Stop it, or set E2E_PORT to a free port`);
}

/** Returns the spawned dev-server process, or null if this checkout's server was already running. It is stopped with the suite, however that ends. */
export async function ensureServer() {
    if (await serverUp()) {
        await isOwnServer();
        return null;
    }
    const proc = spawn('pnpm', ['dev', '--port', String(PORT), '--strictPort'], {
        stdio: 'ignore',
        detached: true,
    });
    proc.unref();
    process.on('exit', () => { try { process.kill(-proc.pid); } catch { /* the suite stopped it itself */ } });
    for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (!await serverUp()) continue;
        // Another checkout may have taken the port in the same moment, and then ours never started
        await isOwnServer();
        return proc;
    }
    throw new Error(`dev server did not come up on :${PORT}`);
}

/** `options` adds context options, such as `{ hasTouch: true, isMobile: true }` for a touch phone. `profile` names another profile directory than the suites' own. */
export async function launch(options = {}, profile = PROFILE_DIR) {
    claimProfile(profile);
    const ctx = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
        headless: true,
        serviceWorkers: 'block',
        viewport: { width: 1440, height: 900 },
        ...options,
    });
    // How long a page takes to load says how busy the machine is, and no suite checks it. At Playwright's
    // 30 s a new Chrome on a loaded machine gave up on a text file.
    ctx.setDefaultNavigationTimeout(180000);
    return ctx;
}

/** Contexts whose library has been made what the fixture asks for. */
const prepared = new WeakSet();

/**
 * Open Genesis 1 on KJV in one pane, on the state `fixture` describes, or
 * throw saying what is not as it should be. Every call starts over from
 * that state: settings, layout and annotations made since the last one are
 * gone. The library is checked once per browser context, since installing
 * takes minutes and nothing removes a dataset behind a suite's back.
 */
export async function openReader(page, fixture = STUDY) {
    if (!prepared.has(page.context())) {
        await prepareLibrary(page, fixture);
        prepared.add(page.context());
    }
    await resetProfile(page, fixture.settings);
    await page.goto(`${BASE}/read?book=Gen&chapter=1`);
    await page.waitForSelector('.reader-content .verse[data-verse="1"]', { timeout: 60000 }).catch(() => {});
    await page.waitForSelector('.seed-progress-strip', { state: 'detached', timeout: 60000 }).catch(() => {});
    // The picker lists what the library store has read, which can be a moment after the verses
    await page.waitForFunction((n) => (document.querySelector('#translation-picker')?.options.length ?? 1) === n, fixture.translations.length, { timeout: 20000 }).catch(() => {});
    await page.waitForFunction(fontsLoaded, FONTS, { timeout: 20000 }).catch(() => {});
    const wrong = await page.evaluate((translations) => {
        const wrong = [];
        const first = document.querySelector('.reader-content .verse[data-verse]');
        const shown = first ? `${first.dataset.osis} ${first.dataset.translation}` : 'no verse';
        if (shown !== 'Gen.1.1 KJV') wrong.push(`the first verse on screen is ${shown}, not Gen.1.1 KJV`);
        const panes = document.querySelectorAll('.pane-wrapper').length;
        if (panes !== 1) wrong.push(`${panes} panes are open`);
        // With one translation installed the picker is a badge
        const picker = document.querySelector('#translation-picker');
        const offered = picker ? [...picker.options].map((o) => o.value) : [document.querySelector('.reader-nav-right .translation-badge')?.textContent.trim()];
        if (offered.toSorted().join() !== translations.toSorted().join()) wrong.push(`the reader offers ${offered.join(', ')}, not ${translations.join(', ')}`);
        for (const [selector, what] of [['.study-rail', 'the Study Rail is open'], ['.wn-overlay', "What's New is open"], ['.seed-progress-strip', 'the library is still installing'], ['.seed-error-banner', 'a dataset failed to install'], ['.verse.selected', 'a verse is selected'], ['.verse[style*="background"], .verse-num.has-note', 'an annotation is on show']]) {
            if (document.querySelector(selector)) wrong.push(what);
        }
        return wrong;
    }, fixture.translations);
    // Without them every width and line count is a fallback font's
    if (!await page.evaluate(fontsLoaded, FONTS)) wrong.push(`the fonts ${FONTS.join(' and ')} did not load (they come from fonts.googleapis.com, so this needs the network or a profile that has them)`);
    if (wrong.length) throw new Error(`openReader: ${wrong.join('; ')}`);
}

/** The faces the reading text and the controls are set in. */
const FONTS = ['Newsreader', 'Instrument Sans'];
const fontsLoaded = (names) => names.every((name) => [...document.fonts].some((f) => f.family.replace(/["']/g, '') === name && f.status === 'loaded'));

/**
 * Run `work(db, settled, arg)` in the page on the app's database. Resolves
 * to undefined when the app has never started on this profile: opening the
 * database here would create it at the wrong version.
 */
function onDatabase(page, work, arg = null) {
    return page.evaluate(`(async () => {
        if (!(await indexedDB.databases()).some((d) => d.name === 'codex-scriptura')) return undefined;
        const settled = (request) => new Promise((res, rej) => { request.onsuccess = () => res(request.result); request.onerror = () => rej(request.error); });
        const db = await settled(indexedDB.open('codex-scriptura'));
        try { return await (${work})(db, settled, ${JSON.stringify(arg)}); } finally { db.close(); }
    })()`);
}

/** Leave the app for a page of its origin that is not the app, so nothing it had still to save can land later. */
const leaveApp = (page) => page.goto(`${BASE}/robots.txt`);

/** Factory settings with `settings` on top, and nothing a reader or an earlier run left behind. What is installed stays. */
async function resetProfile(page, settings) {
    await leaveApp(page);
    await onDatabase(page, (db, settled, settings) => new Promise((resolve, reject) => {
        const tx = db.transaction(['settings', 'kv', 'annotations', 'tags', 'savedSearches'], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        for (const store of ['settings', 'annotations', 'tags', 'savedSearches']) tx.objectStore(store).clear();
        // The app completes a partial record from its defaults, and takes no record for a new reader
        if (Object.keys(settings).length > 0) tx.objectStore('settings').put({ ...settings, id: 'default' });
        const kv = tx.objectStore('kv');
        kv.getAllKeys().onsuccess = (e) => { for (const key of e.target.result) if (key !== 'wantedTranslations') kv.delete(key); };
        localStorage.clear();
    }), settings);
    // To the app this is a database that was lost, and it would bring back what the last suite wrote (issue #633)
    await page.evaluate(() => navigator.storage.getDirectory().then((root) => root.removeEntry('reader-copy', { recursive: true })).catch(() => { /* no copy yet */ }));
}

/**
 * Take a dataset off the profile, its receipt and the whole of its table, so
 * the app installs it again on its next start: how a suite gets a page that
 * is there before its data. Leaves the page outside the app.
 */
export async function forgetDataset(page, id, table) {
    await leaveApp(page);
    await onDatabase(page, (db, settled, { id, table }) => new Promise((resolve, reject) => {
        const tx = db.transaction(['datasets', table], 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore('datasets').delete(id);
        tx.objectStore(table).clear();
    }), { id, table });
}

/** The datasets of the manifest that a library with these translations holds. */
const wantedDatasets = (manifest, translations) => manifest.datasets.filter((d) => {
    const translation = /^(?:translation|strongs-index):(.+)$/.exec(d.id)?.[1];
    return !translation || translations.some((t) => t.toLowerCase() === translation);
});

const receipts = (page) => onDatabase(page, (db, settled) => settled(db.transaction('datasets').objectStore('datasets').getAll())).then((all) => all ?? []);
const lacking = (wanted, held) => wanted.filter((d) => !held.some((r) => r.id === d.id && r.version === d.version && r.contentHash === d.contentHash)).map((d) => d.id);

/**
 * Make the library exactly these translations and every other dataset of the
 * served manifest. The app installs and removes them itself; this presses
 * its buttons and waits for its receipts.
 */
async function prepareLibrary(page, { translations, manifest: served = (m) => m }) {
    const manifest = served(await (await fetch(`${BASE}/data/manifest.json`)).json());
    const wanted = wantedDatasets(manifest, translations);
    await leaveApp(page);
    await dropStaleCommentaries(page, wanted);
    const held = await receipts(page);
    const missing = lacking(wanted, held);
    const extra = held.filter((r) => r.id.startsWith('translation:')).map((r) => r.id.slice('translation:'.length).toUpperCase()).filter((id) => !translations.includes(id));
    if (missing.length === 0 && extra.length === 0) return;
    console.log(`INFO  preparing the library: ${[missing.length && `${missing.length} datasets to install`, extra.length && `${extra.join(', ')} to remove`].filter(Boolean).join(', ')}`);
    // Nothing left over may open on top of Settings
    await resetProfile(page, {});
    await page.goto(`${BASE}/settings#library`);
    await untilInstalled(page, wantedDatasets(manifest, []));
    for (const id of translations) await installTranslation(page, id);
    for (const id of extra) {
        page.once('dialog', (d) => d.accept().catch(() => { /* the suite answers its own dialogs */ }));
        await translationRow(page, id).getByRole('button', { name: 'Remove' }).click();
        await translationRow(page, id).getByRole('button', { name: 'Download' }).waitFor({ timeout: 120000 });
    }
    await untilInstalled(page, wanted);
}

/**
 * Wait for the app to hold a current receipt for each of these datasets and
 * to have put its progress strip away. How long that takes depends on the
 * machine, so there is no limit on the whole; three minutes in which nothing
 * the app shows or stores has moved is a failure, and so is one it reports.
 */
async function untilInstalled(page, wanted) {
    let seen = '', since = Date.now();
    for (;;) {
        const missing = lacking(wanted, await receipts(page));
        const app = await page.evaluate(() => {
            const text = (s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
            return { progress: text('.seed-progress-strip') || text('.boot-datasets'), failed: text('.boot-error-detail') || text('.seed-error-text') };
        });
        if (app.failed) throw new Error(`the app could not install its library: ${app.failed}`);
        if (missing.length === 0 && !app.progress) return;
        const now = `${missing.join()} ${app.progress}`;
        if (now !== seen) { seen = now; since = Date.now(); }
        if (Date.now() - since > 180000) throw new Error(`the library stopped installing: ${missing.join(', ') || 'nothing'} missing, and the app shows "${app.progress}"`);
        await page.waitForTimeout(250);
    }
}

/**
 * Forget the receipt of a commentary whose rows lack something the served
 * file has, so the app installs it again. Code from before #418 stored the
 * entries without their excerpts; the receipt names the file and not the
 * code that read it, so the app sees nothing to replace.
 */
async function dropStaleCommentaries(page, wanted) {
    const held = await receipts(page);
    for (const d of wanted) {
        if (!d.id.startsWith('commentary:') || lacking([d], held).length > 0) continue;
        const stale = await onDatabase(page, async (db, settled, d) => {
            const rows = new Map((await settled(db.transaction('commentaryEntries').objectStore('commentaryEntries').index('resourceId').getAll(d.resourceId))).map((r) => [r.id, r]));
            const served = (await Promise.all(d.files.map(async (f) => (await fetch(`/data/${f}`)).json()))).flat();
            const lacks = served.filter((entry) => Object.keys(entry).some((k) => JSON.stringify(rows.get(entry.id)?.[k]) !== JSON.stringify(entry[k])));
            if (lacks.length > 0) await settled(db.transaction('datasets', 'readwrite').objectStore('datasets').delete(d.id));
            return lacks.length;
        }, d);
        if (stale > 0) console.log(`INFO  ${stale} entries of ${d.id} were stored without everything the served file has, so it is installed again`);
    }
}

const translationRow = (page, id) => page.locator('.translation-row', { hasText: `${id} - ` });

/** Press Download for a translation in Settings, which must be on show, unless it is installed. */
async function installTranslation(page, id) {
    const row = translationRow(page, id);
    await row.waitFor({ timeout: 60000 });
    const download = row.getByRole('button', { name: 'Download' });
    if (await download.count() === 0) return;
    await download.click();
    // While downloading the row shows a progress bar (no button), then the Installed label. Navigating away
    // earlier aborts the install mid-flight (issue #371).
    const failed = row.locator('.failed');
    await row.locator('.installed').or(failed).waitFor({ timeout: 600000 });
    if (await failed.count() > 0) throw new Error(`${id} download failed: ${await failed.textContent()}`);
}

/** Install a translation the fixture does not have, for the rest of this browser context, and reopen the reader. */
export async function ensureTranslationInstalled(page, id, fixture = STUDY) {
    if (fixture.translations.includes(id)) return openReader(page, fixture);
    if (!prepared.has(page.context())) await openReader(page, fixture);
    await page.goto(`${BASE}/settings#library`);
    await installTranslation(page, id);
    await openReader(page, { ...fixture, translations: [...fixture.translations, id] });
}

/**
 * The words of the first match as they are now, or '' when there is none.
 * Playwright's own innerText waits half a minute for what is rightly absent.
 */
export const textNow = (page, selector) => page.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').trim() ?? '', selector);

/**
 * Let every timer of the app's shorter than `ms` run. This one is the
 * page's own and is set after them, so it fires after them however slow the
 * machine is, which a wait in Node does not promise.
 */
export const letTimersRun = (page, ms) => page.evaluate((ms) => new Promise((r) => setTimeout(r, ms)), ms);

/** Let what the app has put off to its next frame run, and what that puts off to the one after. */
export const framesRun = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Wait until a setting changed just now has been saved: the app writes it 500 ms after the last change. */
export const settingsSaved = (page) => letTimersRun(page, 800);

/**
 * Wait until nothing in the page is part-way through a transition and the
 * box of every match of `selector` has been the same for five frames.
 */
export async function atRest(page, selector) {
    await page.evaluate((selector) => new Promise((resolve, reject) => {
        const until = performance.now() + 15000;
        let before = '', still = 0;
        const look = () => {
            const boxes = JSON.stringify([...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect()));
            const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity);
            still = boxes === before && !moving ? still + 1 : 0;
            before = boxes;
            if (still >= 5) resolve();
            else if (performance.now() > until) reject(new Error(`${selector} was still moving after 15 s: ${boxes}`));
            else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }), selector);
}

/**
 * Turn the wheel over the middle of a scrolling element and wait until that
 * has scrolled it and the scrolling is over. With nothing left to scroll
 * that way there is nothing to wait for.
 */
export async function wheelOver(page, selector, dy) {
    const scroller = page.locator(selector).first();
    const box = await scroller.boundingBox();
    const at = () => scroller.evaluate((el) => ({ top: el.scrollTop, below: el.scrollHeight - el.clientHeight - el.scrollTop }));
    const from = await at();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, dy);
    if ((dy < 0 ? from.top : from.below) >= 1) {
        for (const until = Date.now() + 5000; (await at()).top === from.top && Date.now() < until;) await page.waitForTimeout(20);
    }
    await atRest(page, `${selector} > *`);
}

/**
 * Wait for an async check in the page to come back true, polling from
 * Node. Do not use page.waitForFunction for this: it treats a predicate
 * that returns a Promise as done at once, because the Promise object is
 * itself truthy, whatever it later resolves to (issue #457).
 */
export async function waitForAsync(page, check, { timeout = 10000, interval = 100, what = 'condition' } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
        if (await page.evaluate(check)) return;
        if (Date.now() > deadline) throw new Error(`timed out after ${timeout}ms waiting for ${what}`);
        await page.waitForTimeout(interval);
    }
}

/**
 * Wait until the names in a pane's text are marked. A chapter's people and
 * places are read after it is on screen, and until they come a name is plain
 * text to a click and to a suite that looks for it. The lineage names of
 * Genesis come from a list in the app and are marked at once, so they do not
 * count. For a chapter that names somebody else.
 */
export async function namesMarked(page, root = '.pane-wrapper') {
    await page.waitForSelector(`${root} .verse mark:not(.lineage)`, { state: 'attached', timeout: 30000 }).catch(() => { throw new Error(`no name in the text of ${root} was marked within 30 s: the chapter's people and places did not arrive`); });
}

/** The id of the commentary passage on show, or null (issue #537). */
export const passageOnShow = (page) => page.evaluate(() => document.querySelector('.commentary-panel .entry')?.dataset.entry ?? null);

/** Open the commentary's outline if it is closed. */
export async function openOutline(page) {
    if (await page.getAttribute('.commentary-panel .passage-ref', 'aria-expanded') !== 'true') await page.click('.commentary-panel .passage-ref');
    await page.waitForSelector('.commentary-panel .passage-outline', { timeout: 10000 });
}

/** Go to a passage the way a reader does: the bar's reference, then its row in the outline. */
export async function showPassage(page, id) {
    await openOutline(page);
    await page.click(`.commentary-panel .outline-row[data-entry="${id}"]`);
    await page.waitForSelector(`.commentary-panel .entry[data-entry="${id}"]`, { timeout: 10000 });
}

/**
 * Step with "next" from the first passage of the panel's chapter to the
 * last, calling `visit(id)` on each. Returns the ids in the order shown.
 */
export async function eachPassage(page, visit = async () => {}) {
    await openOutline(page);
    const first = await page.locator('.commentary-panel .outline-row').first().getAttribute('data-entry');
    await showPassage(page, first);
    const seen = [];
    for (;;) {
        const id = await passageOnShow(page);
        seen.push(id);
        await visit(id);
        if (await page.getAttribute('.commentary-panel .passage-next', 'aria-disabled') === 'true') return seen;
        await page.click('.commentary-panel .passage-next');
        await page.waitForFunction((prev) => { const id = document.querySelector('.commentary-panel .entry')?.dataset.entry; return !!id && id !== prev; }, id, { timeout: 10000 });
    }
}

/**
 * Check collector: `check(name, ok, detail)`, then `finish()`, which exits 0
 * or 1. `plan` is how many checks the suite has; a run with fewer or more
 * fails, so a part that was skipped cannot pass unseen. What a run cannot
 * measure is said with `notMeasured(what, why, checks)`: it is no pass, and
 * the summary lists it. A suite that ends any other way, by an exception, a
 * stray return or an exit of its own, has not finished, and says so.
 */
export function makeChecker({ plan } = {}) {
    const results = [], unmeasured = [];
    let reported = false, crash = '';
    const failed = () => results.filter((r) => !r.ok).length;
    const ran = () => `${results.length}${plan === undefined ? '' : ` of ${plan} planned`} checks ran, ${failed()} failed`;
    const listUnmeasured = () => { for (const u of unmeasured) console.log(`NOT MEASURED  ${u.what}: ${u.why}`); };
    process.on('uncaughtExceptionMonitor', (e) => { crash = String(e?.message ?? e).split('\n')[0]; });
    process.on('exit', (code) => {
        if (reported) return;
        listUnmeasured();
        console.log(`\nABORTED: the suite did not finish${crash ? `: ${crash}` : ''} (${ran()})`);
        if (code === 0) process.exitCode = 1;
    });
    return {
        check(name, ok, detail = '') {
            // Only true: a forgotten await hands over a promise, which counts as true elsewhere
            const passed = ok === true;
            results.push({ name, ok: passed });
            console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
        },
        notMeasured(what, why, checks = 1) {
            unmeasured.push({ what, why, checks });
            console.log(`NOT MEASURED  ${what}: ${why}`);
        },
        finish() {
            reported = true;
            const fails = failed();
            const skipped = unmeasured.reduce((n, u) => n + u.checks, 0);
            console.log('');
            if (results.length === 0) {
                console.log('ABORTED: no checks ran');
                process.exit(1);
            }
            const offPlan = plan !== undefined && results.length + skipped !== plan;
            console.log(`${results.length - fails}/${results.length} checks passed${fails ? ' - FAILURES ABOVE' : offPlan || skipped ? '' : ' - ALL PASS'}`);
            if (skipped) {
                console.log(`${skipped} more were NOT MEASURED:`);
                listUnmeasured();
            }
            if (offPlan) console.log(`ABORTED: ${plan} checks were planned and ${results.length + skipped} are accounted for. A part did not run, or the suite's plan needs the new number.`);
            process.exit(fails || offPlan ? 1 : 0);
        },
        /** Stop a suite that cannot go on. It has not checked everything, so it fails whatever passed so far. */
        abort(reason) {
            reported = true;
            listUnmeasured();
            console.log(`\nABORTED: ${reason} (${ran()})`);
            process.exit(1);
        },
    };
}
