/**
 * Offline commentary suite (issue #366), against a production build.
 *
 * Run with `pnpm build && pnpm test:e2e:commentary:offline`. The dev suites
 * block the service worker, so this one serves the built app with
 * `vite preview` on :5198 (E2E_PREVIEW_PORT to change it) and uses a fresh
 * browser profile each time: the Catena must install without being asked
 * for, and after a full page load with the network off the reader and the
 * commentary must still open. The network goes off by stopping the server,
 * so nothing here can be answered by it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { makeChecker } from './harness.mjs';

const DATASET = 'commentary:catena-aurea';
const PORT = Number(process.env.E2E_PREVIEW_PORT || 5198);
const BASE = `http://localhost:${PORT}`;
const { check, finish, abort } = makeChecker({ plan: 8 });

const up = () => fetch(`${BASE}/read`).then((r) => r.ok).catch(() => false);
if (await up()) abort(`something already answers on :${PORT}. This suite serves and stops its own build, so set E2E_PREVIEW_PORT to a free port`);
const server = spawn('pnpm', ['preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
const stopServer = () => { try { process.kill(-server.pid); } catch { /* already stopped */ } };
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-offline-'));
process.on('exit', () => { stopServer(); fs.rmSync(profile, { recursive: true, force: true }); });
for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 1000));
if (!(await up())) abort(`the built app did not come up on :${PORT}; run pnpm build first`);

const manifest = await (await fetch(`${BASE}/data/manifest.json`)).json();
const entry = manifest.datasets.find((d) => d.id === DATASET);
if (!entry) abort('the served manifest has no Catena: run setup:catena and copy, then build');

const ctx = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true, viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
const stored = () => page.evaluate(async ([dataset, resource]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const get = (store, run) => new Promise((res, rej) => { const q = run(db.transaction(store).objectStore(store)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const receipt = await get('datasets', (s) => s.get(dataset));
    const rows = await get('commentaryEntries', (s) => s.index('resourceId').count(resource));
    db.close(); return { version: receipt?.version, rows };
}, [DATASET, entry.resourceId]);

const t0 = Date.now();
const elapsed = () => `${Math.round((Date.now() - t0) / 1000)} s`;
await page.goto(`${BASE}/read?book=John&chapter=1`);
const opened = await page.waitForSelector('.verse[data-verse="1"]', { timeout: 300000 }).then(() => true, () => false);
check('fresh profile: the reader opens', opened, elapsed());
// The receipt is the app's word that a dataset is in; it is written after the last row
let s = await stored();
for (const until = Date.now() + 480000; s.version !== entry.version && Date.now() < until; s = await stored()) await page.waitForTimeout(500);
check('fresh profile: the Catena installs without being asked for', s.version === entry.version && s.rows === entry.recordCount, `${s.rows} rows of ${entry.recordCount}, receipt ${s.version}, ${elapsed()} after first load`);
await page.waitForSelector('.seed-progress-strip', { state: 'detached', timeout: 60000 }).catch(() => {});
const worker = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then(async (r) => {
        const sw = r.active;
        if (sw.state !== 'activated') await new Promise((done) => sw.addEventListener('statechange', () => { if (sw.state === 'activated') done(); }));
        return sw.state;
    }),
    new Promise((r) => setTimeout(r, 60000, 'not ready after 60 s')),
]));
check('the service worker is active', worker === 'activated', worker);

stopServer();
for (const until = Date.now() + 20000; await up() && Date.now() < until;) await new Promise((r) => setTimeout(r, 200));
await ctx.setOffline(true);
// Past the HTTP cache: `vite preview` gives no lifetime, so Chrome answers by itself for a tenth of the file's age
const gone = !(await up()) && await page.evaluate(() => fetch('/data/manifest.json', { cache: 'no-store' }).then(() => false, () => true));
check('the network is off: neither the suite nor the page reaches the server', gone);
let failure = '';
await page.goto(`${BASE}/read?book=John&chapter=3`).catch((e) => { failure = String(e).split('\n')[0]; });
const reloaded = !failure && await page.waitForSelector('.verse[data-osis="John.3.1"]', { timeout: 60000 }).then(() => true, () => false);
check('offline: a full page load of the reader works', reloaded, failure);
if (!reloaded) abort('the reader did not open offline, so its commentary cannot be looked at');
await page.click('.rail-toggle-btn');
await page.locator('.rail-empty-item', { hasText: 'Commentary' }).click();
const shown = await page.waitForSelector('.commentary-panel .entry', { timeout: 30000 }).then(() => true, () => false);
const ids = await page.locator('.commentary-panel .entry').evaluateAll((els) => els.map((e) => e.dataset.entry));
check('offline: the commentary on John 3 is read from the device', shown && ids.length === 1 && ids[0].startsWith('catena-john-3-'), ids.join(', ') || 'no passage');
// One passage is on show (#537); the outline lists the rest of the chapter
if (shown) await page.click('.commentary-panel .passage-ref');
const rows = await page.locator('.commentary-panel .outline-row').evaluateAll((els) => els.map((e) => e.dataset.entry));
check('offline: its outline lists the chapter, the passage on show first', rows.length > 5 && ids[0] === rows[0] && rows.every((i) => i.startsWith('catena-john-3-')), `${rows.length} passages`);
check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
await ctx.close();
finish();
