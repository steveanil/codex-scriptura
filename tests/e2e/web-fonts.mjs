/**
 * Web font suite (issue #596), against a production build.
 *
 * Run with `pnpm build && pnpm test:e2e:fonts`. The fonts come from another
 * host, and the app must paint and run whatever that host does. Chrome is
 * told that the host is a port on this machine which takes connections and
 * never answers. Serves the built app with `vite preview` on :5198
 * (E2E_PREVIEW_PORT to change it), service worker included, and uses a fresh
 * browser profile each time.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { makeChecker } from './harness.mjs';

const PORT = Number(process.env.E2E_PREVIEW_PORT || 5198);
const BASE = `http://localhost:${PORT}`;
const LIMIT = 10_000;
const { check, finish, abort } = makeChecker({ plan: 4 });

// ── The build ──
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const built = files('build').filter((f) => !f.startsWith(path.join('build', 'data')));
const pages = built.filter((f) => f.endsWith('.html')), sheets = built.filter((f) => f.endsWith('.css'));
const blocking = [
    ...sheets.filter((f) => /@import\s*(url\()?\s*['"]?(https?:)?\/\//.test(fs.readFileSync(f, 'utf8'))),
    ...pages.filter((f) => (fs.readFileSync(f, 'utf8').match(/<(link|script)\b[^>]*>/g) ?? []).some((tag) => /(href|src)="(https?:)?\/\//.test(tag) && (/rel="stylesheet"/.test(tag) || tag.startsWith('<script')))),
];
check('no built page or stylesheet makes the browser wait for another host', pages.length > 3 && sheets.length > 3 && blocking.length === 0, blocking.join(', ') || `${pages.length} pages, ${sheets.length} stylesheets`);

// ── A host that never answers ──
const up = () => fetch(`${BASE}/read`).then((r) => r.ok).catch(() => false);
if (await up()) abort(`something already answers on :${PORT}. This suite serves its own build, so set E2E_PREVIEW_PORT to a free port`);
const server = spawn('pnpm', ['preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-fonts-'));
process.on('exit', () => {
    try { process.kill(-server.pid); } catch { /* already stopped */ }
    fs.rmSync(profile, { recursive: true, force: true });
});
for (let i = 0; i < 60 && !(await up()); i++) await new Promise((r) => setTimeout(r, 1000));
if (!(await up())) abort(`the built app did not come up on :${PORT}; run pnpm build first`);
let asked = 0;
const held = new Set();
const silent = net.createServer((s) => { asked++; held.add(s); s.on('error', () => {}); });
await new Promise((r) => silent.listen(0, '127.0.0.1', r));
async function start(name, ready) {
    const ctx = await chromium.launchPersistentContext(profile, {
        executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true, viewport: { width: 1440, height: 900 },
        args: [`--host-resolver-rules=MAP fonts.googleapis.com:443 127.0.0.1:${silent.address().port},MAP * ~NOTFOUND,EXCLUDE localhost,EXCLUDE 127.0.0.1`],
    });
    const page = ctx.pages()[0];
    const before = asked, t0 = Date.now();
    await page.goto(`${BASE}/read?book=Gen&chapter=1`, { waitUntil: 'commit' });
    const shown = await page.waitForFunction(ready, null, { timeout: LIMIT, polling: 50 }).then(() => true, () => false);
    check(`${name}, with the font host silent`, shown && asked > before, shown ? `${Date.now() - t0} ms, fonts asked for: ${asked > before}` : `nothing after ${LIMIT} ms`);
    return { ctx, page };
}
{
    const { ctx, page } = await start('a first start paints and runs', () => performance.getEntriesByName('first-contentful-paint').length > 0 && !!document.querySelector('.boot-datasets, .verse'));
    const worker = await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: LIMIT }).then(() => true, () => false);
    check('  and its service worker is in charge without waiting for the fonts', worker);
    // The reader opens once its translation is installed, which is all the next start needs
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 120000 });
    await ctx.close();
}
{
    const { ctx } = await start('an installed Bible opens', () => (document.querySelector('.verse[data-verse="1"]')?.textContent.trim().length ?? 0) > 5);
    await ctx.close();
}
for (const s of held) s.destroy();
silent.close();
finish();
