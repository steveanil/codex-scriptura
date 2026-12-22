/**
 * Shared harness for the headless e2e suites.
 *
 * Uses playwright-core with the system Chrome (no bundled browsers) and a
 * persistent profile in .e2e/chrome-profile so IndexedDB seeding (1-2 min
 * on first run) is paid once, not per run. The dev service worker serves
 * stale modules, so it is always blocked. Starts the dev server on :5199
 * itself if nothing is listening. E2E_PROFILE=/abs/dir runs on another
 * profile instead: an empty directory is a fresh one.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = 5199;
export const BASE = `http://localhost:${PORT}`;

const PROFILE_DIR = process.env.E2E_PROFILE || fileURLToPath(new URL('../../.e2e/chrome-profile', import.meta.url));

async function serverUp() {
    try {
        const res = await fetch(`${BASE}/read`);
        return res.ok;
    } catch {
        return false;
    }
}

/** Returns the spawned dev-server process, or null if one was already running. */
export async function ensureServer() {
    if (await serverUp()) return null;
    const proc = spawn('pnpm', ['dev', '--port', String(PORT), '--strictPort'], {
        stdio: 'ignore',
        detached: true,
    });
    proc.unref();
    for (let i = 0; i < 90; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        if (await serverUp()) return proc;
    }
    throw new Error(`dev server did not come up on :${PORT}`);
}

/** `options` adds context options, such as `{ hasTouch: true, isMobile: true }` for a touch phone. */
export async function launch(options = {}) {
    return chromium.launchPersistentContext(PROFILE_DIR, {
        executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
        headless: true,
        serviceWorkers: 'block',
        viewport: { width: 1440, height: 900 },
        ...options,
    });
}

/**
 * Open Genesis 1 in a solo reader on KJV, with KJV saved as the reader's
 * translation, or throw saying why not. The persistent profile restores
 * whatever a previous run left behind (a crashed suite never reaches its
 * own cleanup): a split in kv.splitPanes, whose solo header controls are
 * hidden while it is up (issue #261), another translation, one without
 * Genesis (OEB, issue #400), a profile where KJV was removed, or a saved
 * translation that is no longer installed, which the reader stands in for
 * with KJV without saving KJV (issue #401). The preference is checked
 * because it is written 500 ms after a switch and not on unload, and a
 * navigation that overtakes it opens the old translation (issue #481).
 */
export async function openReader(page) {
    await showGenesis(page);
    let offered = await readerTranslations(page);
    if (!offered.installed.includes('KJV')) {
        // Not ensureTranslationInstalled: that reopens the reader through this function
        await installTranslation(page, 'KJV');
        await showGenesis(page);
        offered = await readerTranslations(page);
        if (!offered.installed.includes('KJV')) {
            throw new Error(`openReader: the reader does not offer KJV after an attempt to install it in the Translation Manager (it offers ${offered.installed.join(', ') || 'nothing'})`);
        }
    }
    // Nothing saved is a profile that never chose: it opens on KJV, the default
    const opensOther = (saved) => !!saved && saved !== 'KJV';
    let stepped = false;
    if (offered.shown !== 'KJV') {
        await page.selectOption('#translation-picker', 'KJV');
        stepped = true;
    } else {
        const saved = await storedTranslation(page);
        if (opensOther(saved)) {
            // The reader shows KJV as a stand-in and keeps the saved choice. Only a
            // change in the picker saves one, so step to another translation and back.
            const others = offered.installed.filter((id) => id !== 'KJV');
            if (others.length === 0) {
                throw new Error(`openReader: the saved translation is ${saved}, which is not installed, and with KJV the only translation the picker cannot save KJV`);
            }
            // One with Genesis keeps the pane where it is; a partial one moves it to its first book
            const other = others.find((id) => !offered.partial.includes(id)) ?? others[0];
            await page.selectOption('#translation-picker', other);
            await page.waitForSelector(`.verse[data-verse="1"][data-translation="${other}"], .reader-empty`, { timeout: 30000 });
            await page.selectOption('#translation-picker', 'KJV');
            stepped = true;
        }
    }
    if (stepped) {
        await page.waitForSelector('.verse[data-verse="1"][data-translation="KJV"]', { timeout: 30000 }).catch(() => {
            throw new Error('openReader: the reader did not show KJV within 30 s of choosing it');
        });
        const deadline = Date.now() + 5000;
        for (let saved; opensOther(saved = await storedTranslation(page)); await page.waitForTimeout(100)) {
            if (Date.now() > deadline) throw new Error(`openReader: the reader shows KJV but its saved translation is still ${saved} after 5 s`);
        }
        // A step can move the pane to another book, so come back to Genesis 1
        await showGenesis(page);
    }
    const state = await page.evaluate(() => {
        const first = document.querySelector('.reader-content .verse[data-verse]');
        return { first: first ? `${first.dataset.osis} ${first.dataset.translation}` : 'no verse', extraPanes: document.querySelectorAll('.pane-extra').length };
    });
    const saved = await storedTranslation(page);
    const wrong = [];
    if (state.first !== 'Gen.1.1 KJV') wrong.push(`the first verse on screen is ${state.first}, not Gen.1.1 KJV`);
    if (state.extraPanes > 0) wrong.push(`${state.extraPanes + 1} panes are open`);
    if (opensOther(saved)) wrong.push(`the saved translation is ${saved}`);
    if (wrong.length) throw new Error(`openReader: ${wrong.join('; ')}`);
}

/** Load Genesis 1 and clear what a previous run may have left open: the What's New modal and a split. */
async function showGenesis(page) {
    await page.goto(`${BASE}/read?book=Gen&chapter=1`);
    await page.waitForSelector('.reader-content', { timeout: 200000 });
    await page.waitForSelector('.verse[data-verse="1"], .reader-empty', { timeout: 60000 });
    // A release entry opens the What's New modal once per profile; its
    // overlay would otherwise intercept every click below.
    if (await page.locator('.wn-got-it').count() > 0) {
        await page.click('.wn-got-it');
        await page.waitForSelector('.wn-overlay', { state: 'detached', timeout: 5000 }).catch(() => {});
    }
    if (await page.locator('.pane-extra').count() > 0) {
        await page.keyboard.press('Control+\\');
        await page.waitForSelector('.pane-extra', { state: 'detached', timeout: 10000 });
    }
    await page.waitForSelector('#book-selector-toggle', { timeout: 10000 });
}

/** The translation the solo reader shows and those it offers. With one installed the picker is a badge. */
function readerTranslations(page) {
    return page.evaluate(() => {
        const picker = document.querySelector('#translation-picker');
        if (picker) {
            const options = [...picker.options];
            // The picker labels a translation that lacks books "(partial)"
            return { shown: picker.value, installed: options.map((o) => o.value), partial: options.filter((o) => o.textContent.includes('(partial)')).map((o) => o.value) };
        }
        const badge = document.querySelector('.reader-nav-right .translation-badge')?.textContent?.trim() || null;
        return { shown: badge, installed: badge ? [badge] : [], partial: [] };
    });
}

/** The reader's saved translation (settings.activeTranslation), or undefined. */
function storedTranslation(page) {
    return page.evaluate(() => new Promise((resolve) => {
        const req = indexedDB.open('codex-scriptura');
        req.onsuccess = () => {
            const db = req.result;
            const get = db.transaction('settings').objectStore('settings').get('default');
            get.onsuccess = () => { resolve(get.result?.activeTranslation); db.close(); };
            get.onerror = () => { resolve(undefined); db.close(); };
        };
        req.onerror = () => resolve(undefined);
    }));
}

/**
 * Make sure a translation is installed. Fresh profiles seed only KJV since
 * on-demand seeding (#239), and the reader pickers list installed
 * translations only, so this drives the Settings Translation Manager's
 * Download button and then reopens the reader.
 */
export async function ensureTranslationInstalled(page, id) {
    await installTranslation(page, id);
    await openReader(page);
}

/** Download a translation in the Translation Manager unless it is installed. Leaves the page on Settings. */
async function installTranslation(page, id) {
    await page.goto(`${BASE}/settings#library`);
    const row = page.locator('.translation-row', { hasText: `${id} - ` });
    await row.waitFor({ timeout: 60000 });
    const download = row.getByRole('button', { name: 'Download' });
    if (await download.count() > 0) {
        await download.click();
        // While downloading the row shows a progress bar (no button), then
        // the Installed label. Navigating away earlier aborts the install
        // mid-flight (issue #371), so wait for the label itself, and fail
        // fast if the row reports a download error instead.
        const installed = row.locator('.installed');
        const failed = row.locator('.failed');
        await Promise.race([
            installed.waitFor({ timeout: 200000 }),
            failed.waitFor({ timeout: 200000 }).then(async () => {
                throw new Error(`${id} download failed: ${await failed.textContent()}`);
            }),
        ]);
    }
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

/** Tiny check collector: `check(name, ok, detail)`, then `finish()` exits 0/1. */
export function makeChecker() {
    const results = [];
    let reported = false;
    // A suite that stops without finish() or abort(), by a stray return or an exit of its own, has not checked everything
    process.on('exit', (code) => {
        if (reported || code !== 0) return;
        console.log(`\nABORTED: the suite ended without reaching finish() (after ${results.length} checks)`);
        process.exitCode = 1;
    });
    return {
        check(name, ok, detail = '') {
            results.push({ name, ok });
            console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  [' + detail + ']' : ''}`);
        },
        finish() {
            reported = true;
            const fails = results.filter((r) => !r.ok).length;
            if (results.length === 0) {
                console.log('\nABORTED: no checks ran');
                process.exit(1);
            }
            console.log(`\n${results.length - fails}/${results.length} checks passed${fails ? ' - FAILURES ABOVE' : ' - ALL PASS'}`);
            process.exit(fails ? 1 : 0);
        },
        /** Stop a suite that cannot go on. It has not checked everything, so it fails whatever passed so far. */
        abort(reason) {
            reported = true;
            const fails = results.filter((r) => !r.ok).length;
            console.log(`\n${results.length - fails}/${results.length} checks passed before the suite stopped`);
            console.log(`ABORTED: ${reason} (after ${results.length} checks)`);
            process.exit(1);
        },
    };
}
