/**
 * Commentary in the Study Rail: tabs, the phone layout, and switching
 * between two commentaries (issue #366).
 *
 * Run with `pnpm test:e2e:commentary:rail` after static/data/ holds the
 * Catena. The first two parts use the shared profile. The third needs a
 * second commentary, which no build ships yet, so it serves a small
 * fixture resource through the manifest by request interception and uses a
 * throwaway profile, which the fixture never leaves.
 *
 * Pass a directory as the first argument to keep screenshots of the phone
 * layout there.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { BASE, eachPassage, ensureServer, launch, makeChecker, openOutline, openReader, passageOnShow, showPassage } from './harness.mjs';

const shots = process.argv[2];
const server = await ensureServer();
const { check, finish } = makeChecker();
const pageErrors = [];
const watch = (page) => page.on('pageerror', (e) => pageErrors.push(String(e)));
const entryIds = (page) => page.locator('.commentary-panel .entry').evaluateAll((els) => els.map((e) => e.dataset.entry));
// At least one entry, and every one from the chapter, so a check cannot pass on an empty panel
const allFrom = (ids, prefix) => ids.length > 0 && ids.every((id) => id.startsWith(prefix));
const tabs = (page) => page.locator('.study-rail .rail-tab').evaluateAll((els) => els.map((e) => `${e.querySelector('.rail-tab-title').textContent}${e.getAttribute('aria-selected') === 'true' ? '*' : ''}`));

// ── Tabs ──
let ctx = await launch();
let page = await ctx.newPage();
watch(page);
await openReader(page);
await page.goto(`${BASE}/read?book=John&chapter=3`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
if (await page.locator('.study-rail').count() === 0) await page.click('.rail-toggle-btn');
await page.waitForSelector('.study-rail');
if (await page.locator('.rail-empty').count() === 0) {
    await page.click('[aria-label="Rail options"]');
    await page.getByRole('menuitem', { name: 'Close all tabs' }).click();
}
await page.waitForSelector('.rail-empty');
check('the empty rail offers the commentary beside its other sections', await page.locator('.rail-empty-item', { hasText: 'Commentary' }).count() === 1);
await page.locator('.rail-empty-item').first().click();
await page.waitForFunction(() => /Who's here/.test(document.querySelector('.study-rail .rail-header')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
check('another section opens first', /Who's here/.test(await page.locator('.study-rail .rail-header').innerText()));
await page.click('[aria-label="Rail options"]');
await page.getByRole('menuitem', { name: 'Open commentary' }).click();
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
check('the commentary opens as a second tab and becomes the active one', JSON.stringify(await tabs(page)) === JSON.stringify(["Who's here", 'Commentary*']), (await tabs(page)).join(' | '));
await page.click('[aria-label="Rail options"]');
check('the menu no longer offers to open a commentary that is open', await page.getByRole('menuitem', { name: 'Open commentary' }).count() === 0);
await page.keyboard.press('Escape');
await page.locator('.rail-menu-overlay').click().catch(() => {});
await page.locator('.study-rail .rail-tab', { hasText: "Who's here" }).click();
await page.waitForFunction(() => !document.querySelector('.commentary-panel'), null, { timeout: 5000 }).catch(() => {});
check('switching tabs shows the other section', await page.locator('.commentary-panel').count() === 0 && (await tabs(page))[0] === "Who's here*");
await page.click('#next-chapter');
await page.waitForFunction(() => /John\s+4/.test(document.querySelector('.reader-content')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).click();
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry?.startsWith('catena-john-4-'), null, { timeout: 20000 }).catch(() => {});
check('a commentary tab left in the background has followed the chapter when it is brought back, named on the bar, with the header naming the commentary', allFrom(await entryIds(page), 'catena-john-4-') && /^John 4:/.test(await page.locator('.commentary-panel .ref-name').innerText()) && await page.locator('.study-rail .rail-qualifier').innerText() === 'Catena Aurea', (await entryIds(page))[0]);
await page.locator('.study-rail .rail-tab[aria-selected="true"]').focus();
await page.keyboard.press('ArrowLeft');
check('the arrow keys move between tabs', (await tabs(page))[0] === "Who's here*", (await tabs(page)).join(' | '));
await page.keyboard.press('ArrowRight');
await page.click('.rail-close');
await page.waitForFunction(() => !document.querySelector('.commentary-panel'), null, { timeout: 5000 }).catch(() => {});
check('closing the commentary tab leaves the other tab open', await page.locator('.commentary-panel').count() === 0 && /Who's here/.test(await page.locator('.study-rail .rail-header').innerText()));
await page.click('[aria-label="Rail options"]');
await page.getByRole('menuitem', { name: 'Open commentary' }).click();
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
await page.click('[aria-label="Rail options"]');
await page.getByRole('menuitem', { name: 'Hide rail, keep tabs' }).click();
check('hiding the rail takes the section off the page', await page.locator('.study-rail').count() === 0);
await page.click('.rail-toggle-btn');
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
check('showing the rail again brings the commentary back as it was', allFrom(await entryIds(page), 'catena-john-4-'));

// ── Scrolling ──
// Real wheel input. scrollIntoView, which the rest of this suite uses, also moves a clipped box that a person cannot scroll (issue #505).
const textTop = () => page.locator('.commentary-panel .entry').evaluate((e) => e.getBoundingClientRect().top);
const wheelOverCommentary = async (dy) => {
    const body = await page.locator('.commentary-panel .passage-scroll').boundingBox();
    const before = await textTop();
    await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(300);
    return Math.round(before - await textTop());
};
let moved = await wheelOverCommentary(600);
check('a wheel over the commentary scrolls it', moved === 600, `moved ${moved}px`);
// Going to another passage swaps the text under the reader, who should land on its lemma and not partway down it
await page.locator('.verse[data-verse="8"]').click();
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'catena-john-4-7-12', null, { timeout: 10000 }).catch(() => {});
const narrowed = await page.evaluate(() => { const p = document.querySelector('.commentary-panel .passage-scroll'); return { entries: p.querySelectorAll('.entry').length, top: Math.round(p.scrollTop), room: p.scrollHeight - p.clientHeight }; });
check('selecting a verse in another passage starts that passage at the top', narrowed.entries === 1 && narrowed.room > 600 && narrowed.top === 0, JSON.stringify(narrowed));
await page.locator('.verse[data-verse="8"]').click();
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(400);
moved = await wheelOverCommentary(300);
check('and in the phone sheet', moved === 300, `moved ${moved}px`);
await page.setViewportSize({ width: 1440, height: 900 });

// ── Phone layout ──
// Links to scans open a new tab. This records which link a click reached and keeps the tab from opening.
await page.addInitScript(() => {
    addEventListener('click', (e) => {
        const a = e.target instanceof Element ? e.target.closest('a[target="_blank"]') : null;
        window.__tapped = a ? a.href : 'no link';
        if (a) e.preventDefault();
    }, true);
});
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/read?book=Matt&chapter=5`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
const toggle = page.locator('.rail-toggle-btn');
check('the rail toggle is reachable on a phone', await toggle.isVisible());
async function openSheetCommentary() {
    if (await page.locator('.study-rail').count() === 0) await toggle.click();
    await page.waitForSelector('.study-rail');
    if (await page.locator('.commentary-panel').count() === 0) {
        const item = page.locator('.rail-empty-item', { hasText: 'Commentary' });
        if (await item.count()) await item.click();
        else if (await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).count()) await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).click();
        else {
            await page.click('[aria-label="Rail options"]');
            await page.getByRole('menuitem', { name: 'Open commentary' }).click();
        }
    }
    await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
    await page.waitForTimeout(600);
}
await openSheetCommentary();
const box = await page.locator('.study-rail').boundingBox();
check('on a phone the rail is a sheet across the foot of the screen', box.x === 0 && Math.round(box.width) === 390 && box.y > 200 && box.y + box.height <= 844, JSON.stringify(box));
const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth, panel: document.querySelector('.commentary-panel').scrollWidth, panelBox: document.querySelector('.commentary-panel').clientWidth }));
check('nothing overflows sideways', overflow.doc <= overflow.win && overflow.panel <= overflow.panelBox, JSON.stringify(overflow));
const wide = await page.locator('.commentary-panel .excerpt-meta, .commentary-panel .page-link, .commentary-panel .passage-bar, .commentary-panel .passage-foot, .commentary-panel p').evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.right > window.innerWidth + 1 || r.left < -1; }).length);
check('every status line, link and paragraph sits inside the screen', wide === 0, `${wide} outside`);
check('the bar and the first passage can be read in the sheet', await page.locator('.commentary-panel .passage-bar').isVisible() && await page.locator('.commentary-panel .entry .commentary > p').first().isVisible());
// The header and the notice are one step away, in the outline
await openOutline(page);
await page.click('.commentary-panel details.about summary');
check('the header and the notice can be read in the sheet from the outline', await page.locator('.commentary-panel header.resource h3').isVisible() && await page.locator('.commentary-panel .provenance-note').isVisible());
await page.click('.commentary-panel .passage-ref');
await page.waitForSelector('.commentary-panel .entry');
const link = page.locator('.commentary-panel .page-link').first();
await link.scrollIntoViewIfNeeded();
const lb = await link.boundingBox();
check('a scanned-page link is big enough to tap and inside the sheet', lb.height >= 44 && lb.width >= 44 && lb.y >= box.y && lb.y + lb.height <= box.y + box.height + 1, JSON.stringify(lb));
// Every link to a scan, under an excerpt or at a passage's foot, is a 44px target on a phone, in every passage of the chapter
const targetSizes = (sel) => page.locator(sel).evaluateAll((els) => els.map((a) => { const words = document.createRange(); words.selectNodeContents(a); const r = a.getBoundingClientRect(); return { label: a.textContent.trim(), words: words.getBoundingClientRect().width, w: r.width, h: r.height }; }));
const chapterTargets = async (sel) => { const all = []; await eachPassage(page, async () => { all.push(...await targetSizes(sel)); }); return all; };
const targets = await chapterTargets('.commentary-panel .page-link, .commentary-panel .passage-foot .foot-link');
check('every scanned-page link and foot link in the chapter is a 44px target', targets.length > 40 && targets.every((t) => t.w >= 44 && t.h >= 44), `${targets.filter((t) => t.w < 44 || t.h < 44).length} of ${targets.length} smaller`);
check('the verses stay readable above the sheet', await page.locator('.verse[data-verse="1"]').isVisible());
if (shots) await page.screenshot({ path: path.join(shots, 'phone-sheet.png') });
await page.locator('.rail-scrim').click({ position: { x: 195, y: 80 } }).catch(() => {});
await page.waitForTimeout(400);
check('tapping outside the sheet puts it away', await page.locator('.study-rail').count() === 0);
// Luke 1 has entries that sit on one page, whose label ("p. 42") is narrower than a target
await page.goto(`${BASE}/read?book=Luke&chapter=1`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
await openSheetCommentary();
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry?.startsWith('catena-luke-1-'), null, { timeout: 20000 }).catch(() => {});
const narrow = (await chapterTargets('.commentary-panel .passage-foot .scan-link')).filter((t) => t.words < 44);
check('a page label narrower than a target is still a 44px target', narrow.length > 0 && narrow.every((t) => t.w >= 44 && t.h >= 44), narrow.slice(0, 2).map((t) => `"${t.label}" ${Math.round(t.words)}px of text, target ${t.w}x${t.h}`).join('; '));

// A box's size says nothing about what a tap inside it reaches, so the rest asks the browser.
// Chrome hit-tests a point as a 1px square and gives a square on a boundary to the later element,
// so points are taken 2px inside an edge, never on it.
// The survey covers the buttons at a passage's foot too; only the links to scans are tapped, since a button moves the panel
const LINKS = '.page-link, .passage-foot .foot-link';
const TAPPED = '.page-link, .passage-foot a';
const surveyPassage = () => page.evaluate((LINKS) => {
    // The text that scrolls: the bar above it stays put, so it is measured apart
    const panel = document.querySelector('.commentary-panel .passage-scroll');
    const origin = () => panel.getBoundingClientRect().top;
    const name = (a) => `${a.closest('.entry').dataset.entry} "${a.textContent.trim()}"`;
    // Every rendered line of text that is not a link's own label, measured from the section's top so scrolling cannot skew it
    const lines = [];
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
        if (!n.textContent.trim() || n.parentElement.closest(LINKS)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        // A clamped lemma still reports the lines it hides; only those inside its box are on screen
        const clamp = n.parentElement.closest('.lemma-text')?.getBoundingClientRect();
        for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0 && (!clamp || r.bottom <= clamp.bottom + 0.5)) lines.push({ top: r.top - origin(), bottom: r.bottom - origin(), left: r.left, right: r.right });
    }
    const boxes = [...panel.querySelectorAll(LINKS)].map((a) => { const r = a.getBoundingClientRect(); return { a, w: r.width, h: r.height, top: r.top - origin(), bottom: r.bottom - origin(), left: r.left, right: r.right }; });
    const meet = (p, q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5;
    const small = [], lost = [], cut = [], overText = [], overLink = [];
    boxes.forEach((b, i) => {
        if (b.w < 44 || b.h < 44) small.push(name(b.a));
        if (b.a.scrollHeight > b.a.clientHeight + 1) cut.push(name(b.a));
        if (lines.some((t) => meet(b, t))) overText.push(name(b.a));
        if (boxes.some((c, j) => j > i && meet(b, c))) overLink.push(name(b.a));
        b.a.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = b.a.getBoundingClientRect();
        const mine = (x, y) => b.a.contains(document.elementFromPoint(x, y));
        if (![r.left + 2, r.left + r.width / 2, r.right - 2].every((x) => [r.top + 2, r.top + r.height / 2, r.bottom - 2].every((y) => mine(x, y)))) lost.push(name(b.a));
    });
    return { links: boxes.length, small, lost, cut, overText, overLink };
}, LINKS);
const surveyTargets = async () => {
    const all = { links: 0, small: [], lost: [], cut: [], overText: [], overLink: [] };
    await eachPassage(page, async () => {
        const s = await surveyPassage();
        all.links += s.links;
        for (const k of ['small', 'lost', 'cut', 'overText', 'overLink']) all[k].push(...s[k]);
    });
    return all;
};
const tapAt = async (x, y) => {
    await page.evaluate(() => { window.__tapped = 'nothing'; });
    await page.mouse.click(x, y);
    return page.evaluate(() => window.__tapped);
};
// Where to tap for one link: 2px inside one of its edges, or on the nearest point of the text above, below or beside it.
// The point is scrolled to the middle of the sheet first, so a tap cannot land outside it and close it.
const tapPoint = (link, which) => link.evaluate((a, which) => {
    // The box the section moves in, whether or not a person can scroll it
    let scroller = a.closest('.passage-scroll');
    while (scroller.parentElement && !(scroller.scrollHeight > scroller.clientHeight + 1 && getComputedStyle(scroller).overflowY !== 'visible')) scroller = scroller.parentElement;
    const firstAndLast = (el) => { if (!el) return []; const range = document.createRange(); range.selectNodeContents(el); return [...range.getClientRects()].filter((q) => q.width > 0 && q.height > 0); };
    const meta = a.closest('.excerpt-meta');
    const foot = a.closest('.passage-foot');
    // At the foot the line above is the last block of text, never the status row with its own link
    const lastText = () => [...(foot.previousElementSibling?.matches('.commentary') ? foot.previousElementSibling.children : [foot.previousElementSibling])].filter((el) => el && !el.classList.contains('excerpt-meta')).at(-1);
    const find = () => {
        const r = a.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const near = (q, y) => q && { x: Math.min(Math.max(cx, q.left + 2), q.right - 2), y: y(q) };
        if (which === 'top') return { x: cx, y: r.top + 2 };
        if (which === 'bottom') return { x: cx, y: r.bottom - 2 };
        if (which === 'left') return { x: r.left + 2, y: cy };
        if (which === 'right') return { x: r.right - 2, y: cy };
        if (which === 'above') return near(firstAndLast(meta ? meta.previousElementSibling : lastText()).at(-1), (q) => q.bottom - 2);
        if (which === 'below') return meta ? near(firstAndLast(meta.querySelector('.question') ?? meta.nextElementSibling)[0], (q) => q.top + 2) : undefined;
        if (foot) return undefined;
        const q = firstAndLast(meta.querySelector('.status'))[0];
        return q && { x: q.left + q.width / 2, y: q.top + q.height / 2 };
    };
    let at = find();
    if (!at) return null;
    const view = scroller.getBoundingClientRect();
    scroller.scrollBy({ top: at.y - (view.top + view.height / 2), behavior: 'instant' });
    at = find();
    return { ...at, href: a.href, label: a.textContent.trim(), inSheet: !!document.elementFromPoint(at.x, at.y)?.closest('.commentary-panel'), together: [...(meta?.querySelectorAll('.page-link') ?? [])].map((x) => x.href) };
}, which);
// Real clicks around every scanned-page link of one entry
async function tapAround(entryId) {
    const links = page.locator(`.commentary-panel .entry[data-entry="${entryId}"]`).locator(TAPPED);
    const out = { links: await links.count(), together: 0, wrong: [], opened: [], onText: 0 };
    for (let i = 0; i < out.links; i++) {
        for (const edge of ['top', 'bottom', 'left', 'right']) {
            const at = await tapPoint(links.nth(i), edge);
            out.together = Math.max(out.together, at.together.length);
            if (edge === 'top' && new Set(at.together).size !== at.together.length) out.wrong.push('two links under one excerpt go to the same page');
            const got = at.inSheet ? await tapAt(at.x, at.y) : 'nothing';
            if (got !== at.href) out.wrong.push(`"${at.label}" ${edge} edge reached ${got === 'no link' || got === 'nothing' ? got : 'another link'}`);
        }
        for (const [which, what] of [['above', 'the line above'], ['below', 'the line below'], ['beside', 'the text beside']]) {
            const at = await tapPoint(links.nth(i), which);
            if (!at) continue;
            out.onText++;
            const got = at.inSheet ? await tapAt(at.x, at.y) : 'nothing';
            if (got !== 'no link') out.opened.push(`${what} "${at.label}" ${got === 'nothing' ? 'could not be tapped' : 'opened a scan'}`);
        }
    }
    return out;
}
// In a status line that has an open question, the question keeps a row of its own under the status and the links
const questionRows = (entryId) => page.locator(`.commentary-panel .entry[data-entry="${entryId}"] .excerpt-meta:has(.question)`).evaluateAll((metas) => metas.map((meta) => {
    const q = meta.querySelector('.question').getBoundingClientRect();
    const others = [...meta.children].filter((c) => !c.classList.contains('question')).map((c) => c.getBoundingClientRect());
    return { below: others.every((r) => r.bottom <= q.top + 0.5), inside: [q, ...others].every((r) => r.left >= -1 && r.right <= window.innerWidth + 1), wrapped: others.some((r) => others.some((o) => r.top >= o.bottom - 0.5)) };
}));
// The two passages most likely to break the layout, down to a 320px phone and up to double-size text
const hard = [
    { book: 'Mark', chapter: 14, entry: 'catena-mark-14-3-9', together: 1 },   // an unresolved citation with its open question
    { book: 'Matt', chapter: 15, entry: 'catena-matt-15-32-38', together: 2 }, // one excerpt on two scanned pages, so two links side by side, with a question
];
let wrapped = 0;
for (const [w, h] of [[390, 844], [320, 568]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const c of hard) {
        await page.goto(`${BASE}/read?book=${c.book}&chapter=${c.chapter}`);
        await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
        await openSheetCommentary();
        await page.waitForFunction((p) => document.querySelector('.commentary-panel .entry')?.dataset.entry?.startsWith(p), `catena-${c.book.toLowerCase()}-${c.chapter}-`, { timeout: 20000 }).catch(() => {});
        for (const scale of [100, 150, 200]) {
            const bigger = await page.addStyleTag({ content: `html { font-size: ${scale}%; }` });
            await page.waitForTimeout(300);
            const where = `${c.book} ${c.chapter} at ${w}px, text ${scale}%`;
            const s = await surveyTargets();
            await showPassage(page, c.entry);
            check(`${where}: every scanned-page link is a 44px target and its whole box takes its taps`, s.links > 40 && s.small.length + s.lost.length + s.cut.length === 0, `${s.links} links: ${s.small.length} small, ${s.lost.length} lose part of their box, ${s.cut.length} with a label taller than the box${s.lost.length ? `, first ${s.lost[0]}` : ''}`);
            check(`${where}: no target lies over other text or another link`, s.overText.length + s.overLink.length === 0, `${s.overText.length} over text, ${s.overLink.length} over a link${s.overText.length ? `, first ${s.overText[0]}` : ''}`);
            const t = await tapAround(c.entry);
            check(`${where}: a tap inside any edge of a link in ${c.entry} opens that link and no other`, t.links > 1 && t.together === c.together && t.wrong.length === 0, `${t.links} links, up to ${t.together} under one excerpt${t.wrong.length ? `; ${t.wrong.slice(0, 2).join('; ')}` : ''}`);
            check(`${where}: a tap on the text around them opens nothing`, t.onText > t.links && t.opened.length === 0, `${t.onText} taps${t.opened.length ? `; ${t.opened.slice(0, 2).join('; ')}` : ''}`);
            const q = await questionRows(c.entry);
            wrapped += q.filter((m) => m.wrapped).length;
            check(`${where}: the open question keeps its own row under the status and links`, q.length > 0 && q.every((m) => m.below && m.inside), JSON.stringify(q));
            await bigger.evaluate((node) => node.remove());
        }
    }
}
check('the status line wraps onto a second row in at least one of those layouts', wrapped > 0, `${wrapped} wrapped`);
await page.locator('.rail-scrim').click({ position: { x: 195, y: 80 } }).catch(() => {});
await page.setViewportSize({ width: 1440, height: 900 });
await ctx.close();

// ── From the command palette (issue #570) ──
// Typed with real keys: the shortcut, the word, Enter. The rail opens on the chapter's first passage, focus goes into it.
const inRail = () => page.evaluate(() => !!document.activeElement?.closest('.study-rail'));
const focusedClass = () => page.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'the page' : e.classList[0] ?? e.tagName; });
async function typeInPalette(text, delay = 30) {
    await page.keyboard.press('Control+k');
    await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'), null, { timeout: 10000 });
    await page.keyboard.type(text, { delay });
    await page.waitForSelector('.result-item:has-text("Open commentary")', { timeout: 10000 });
}
const paletteEntry = () => page.locator('.result-item', { hasText: 'Open commentary' });
async function fromPalette(text) {
    await typeInPalette(text);
    const top = await page.locator('.result-item .result-label').first().innerText();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
    await page.waitForFunction(() => !!document.activeElement?.closest('.study-rail'), null, { timeout: 5000 }).catch(() => {});
    return top;
}
const firstPassageOfJohn3 = async () => {
    const id = await passageOnShow(page);
    const ref = await page.locator('.commentary-panel .ref-name').first().innerText();
    return { ok: !!id?.startsWith('catena-john-3-') && /^John 3:1(\D|$)/.test(ref), detail: `${id} ${ref}` };
};
async function soloJohn3() {
    await page.goto(`${BASE}/read?book=John&chapter=3`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
    if (await page.locator('.wn-got-it').count() > 0) await page.click('.wn-got-it');
    if (await page.locator('.study-rail').count() > 0) await page.click('.study-rail .rail-close');
}

ctx = await launch();
page = await ctx.newPage();
watch(page);
await openReader(page);
await soloJohn3();
check('palette: "commentary" puts Open commentary first', await fromPalette('commentary') === 'Open commentary');
let shown = await firstPassageOfJohn3();
check('palette: Enter opens the Commentary tab on the first passage of the chapter being read', shown.ok, shown.detail);
check('palette: focus is inside the rail once the palette closes', await inRail(), await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName));
await page.keyboard.press('Tab');
check('palette: the next Tab stays inside the rail', await inRail(), await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName));

// A tab already open keeps its own place, so the entry names no passage
await page.goto(`${BASE}/read?book=Matt&chapter=5`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
await fromPalette('commentary');
await page.click('.commentary-panel .follow-toggle');
const pinned = await passageOnShow(page);
await page.click('#book-selector-toggle');
await page.fill('.picker-input', 'John 3');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.chapter-heading')?.textContent?.trim() === 'John 3', null, { timeout: 20000 });
await typeInPalette('commentary');
const pinnedSub = await paletteEntry().locator('.result-sublabel').innerText();
check('palette: with the commentary pinned to Matthew 5 and the reader on John 3, the entry says only where it opens', !!pinned?.startsWith('catena-matt-5-') && pinnedSub === 'In the Study rail', `${pinned}: "${pinnedSub}"`);
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.activeElement?.classList.contains('passage-ref'), null, { timeout: 5000 }).catch(() => {});
check('palette: and it opens on the place the tab kept', await passageOnShow(page) === pinned && await focusedClass() === 'passage-ref', `${await passageOnShow(page)}, focus on ${await focusedClass()}`);

// The annotation drawer lies over the rail, so the entry waits until it is closed, and the note being written is left alone
await soloJohn3();
await page.locator('.verse[data-verse="3"]').click();
await page.locator('.selection-toolbar').getByRole('button', { name: 'Note', exact: true }).click();
const draft = page.locator('.annotation-sidebar.open .note-textarea');
await draft.click();
await page.keyboard.type('half a note');
await page.keyboard.press('Control+k');
await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'), null, { timeout: 10000 });
await page.keyboard.type('commentary', { delay: 30 });
// The verse hits, or that there are none, say the list has been worked out
await page.waitForSelector('.palette .result-item, .palette-empty', { timeout: 10000 });
await page.waitForTimeout(500);
const offeredOverDrawer = await paletteEntry().count();
await page.keyboard.press('Escape');
await page.waitForSelector('.palette', { state: 'detached', timeout: 5000 });
const draftText = await draft.inputValue().catch(() => 'the drawer is gone');
check('annotation drawer open: the palette does not offer the commentary, and the half typed note is as it was', offeredOverDrawer === 0 && draftText === 'half a note', `${offeredOverDrawer} entries, "${draftText}"`);
await page.locator('.annotation-sidebar .close-btn').click();
await page.waitForSelector('.annotation-sidebar', { state: 'detached', timeout: 5000 });
await fromPalette('commentary');
const reached = await page.evaluate(() => {
    const ref = document.querySelector('.commentary-panel .passage-ref');
    const r = ref.getBoundingClientRect();
    return document.activeElement === ref && ref.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
});
check('annotation drawer closed: the entry is back, and it opens the commentary with nothing over it', reached);

// Two panes: the first pane opens it, and the entry says so
await soloJohn3();
await page.keyboard.press('Control+\\');
await page.waitForSelector('.pane-extra', { timeout: 10000 });
await page.waitForTimeout(600);
await typeInPalette('commentary');
const splitSub = await paletteEntry().locator('.result-sublabel').innerText();
check('two panes: the entry names the first pane, and no chapter', splitSub === "In the first pane's Study rail", splitSub);
await page.keyboard.press('Enter');
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
const panes = await page.evaluate(() => ({ panels: document.querySelectorAll('.commentary-panel').length, inExtra: !!document.querySelector('.commentary-panel')?.closest('.pane-extra') }));
shown = await firstPassageOfJohn3();
check('two panes: the commentary opens in the first pane only, on its first passage', panes.panels === 1 && !panes.inExtra && shown.ok, `${JSON.stringify(panes)} ${shown.detail}`);
await page.keyboard.press('Control+\\');
await page.waitForSelector('.pane-extra', { state: 'detached', timeout: 10000 });
await ctx.close();

ctx = await launch({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
page = await ctx.newPage();
watch(page);
await soloJohn3();
await fromPalette('catena');
shown = await firstPassageOfJohn3();
const sheet = await page.locator('.study-rail').boundingBox();
check('phone (emulated touch): the palette opens the commentary sheet on the first passage', shown.ok && !!sheet && sheet.width <= 390, `${shown.detail} ${JSON.stringify(sheet)}`);
check('phone: focus is inside the sheet', await inRail());
await ctx.close();

// ── From the palette, with the list of commentaries slow to come ──
// With no network the panel reads its list from the resources table. A held transaction keeps that table waiting, as a
// long write would; the panel then has no passage bar for as long as the test likes, and what the reader does meanwhile decides.
ctx = await launch();
await ctx.route('**/data/manifest.json', (route) => route.abort());
page = await ctx.newPage();
watch(page);
await openReader(page);
const holdList = () => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('codex-scriptura');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const store = open.result.transaction('resources', 'readwrite').objectStore('resources');
        window.__listHeld = true;
        const keep = () => { store.count().onsuccess = () => { if (window.__listHeld) keep(); else open.result.close(); }; };
        keep();
        resolve();
    };
}));
const letListCome = async () => {
    const waited = /Loading the commentary list/.test(await page.locator('.commentary-panel').innerText().catch(() => ''));
    await page.evaluate(() => { window.__listHeld = false; });
    return waited;
};
const barDrawn = async () => { await page.waitForSelector('.commentary-panel .passage-ref', { timeout: 10000 }).catch(() => {}); await page.waitForTimeout(400); };
async function askWhileHeld() {
    await soloJohn3();
    await holdList();
    await typeInPalette('commentary');
}

await askWhileHeld();
const entryBox = await paletteEntry().boundingBox();
await page.mouse.click(entryBox.x + entryBox.width / 2, entryBox.y + entryBox.height / 2);
await page.waitForTimeout(3500);
const meanwhile = await focusedClass();
let waited = await letListCome();
await barDrawn();
check('slow list, the entry clicked and nothing done since: focus lands on the passage reference when it comes, 3.5 s later', waited && meanwhile === 'the page' && await focusedClass() === 'passage-ref', `meanwhile on ${meanwhile}, then on ${await focusedClass()}`);

await soloJohn3();
await page.click('.rail-toggle-btn');
await page.locator('.rail-empty-item').first().click();
await holdList();
await typeInPalette('commentary');
await page.keyboard.press('Enter');
await page.waitForSelector('.commentary-panel');
await page.locator('.study-rail .rail-tab', { hasText: "Who's here" }).click();
await page.click('#book-selector-toggle');
await page.locator('.picker-input').click();
const sentence = 'words typed for longer than three seconds';
await page.keyboard.type(sentence, { delay: 90 });
const typedIn = await page.locator('.picker-input').inputValue().catch(() => 'the input is gone');
await letListCome();
await page.waitForTimeout(400);
check('slow list, another tab opened and typing in an input: every letter lands there and focus stays', typedIn === sentence && await focusedClass() === 'picker-input', `"${typedIn}", focus on ${await focusedClass()}`);

await askWhileHeld();
await page.keyboard.press('Enter');
await page.waitForSelector('.commentary-panel');
const versePoint = await page.locator('.verse[data-verse="3"]').evaluate((v) => { const r = v.getClientRects()[0]; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.mouse.click(versePoint.x, versePoint.y);
await page.waitForSelector('.verse[data-verse="3"].selected', { timeout: 5000 }).catch(() => {});
waited = await letListCome();
await barDrawn();
check('slow list, a verse clicked: it is selected and focus is not taken from the text', waited && await page.locator('.verse[data-verse="3"].selected').count() === 1 && await focusedClass() === 'the page', `focus on ${await focusedClass()}`);

await askWhileHeld();
await page.keyboard.press('Enter');
await page.waitForSelector('.commentary-panel');
// The palette was the last thing on the page, so a first Tab can leave it before the next comes in at the top
for (let i = 0; i < 4 && await focusedClass() === 'the page'; i++) await page.keyboard.press('Tab');
const tabbedTo = await focusedClass();
waited = await letListCome();
await barDrawn();
check('slow list, Tab to another control: focus stays on it', waited && tabbedTo !== 'the page' && await focusedClass() === tabbedTo, `on ${tabbedTo}, then on ${await focusedClass()}`);

await askWhileHeld();
await page.keyboard.press('Enter');
await page.waitForSelector('.commentary-panel');
await typeInPalette('commentary', 380);
const askedAgain = { text: await page.locator('.palette-input').inputValue(), focus: await focusedClass() };
await page.keyboard.press('Enter');
await page.waitForSelector('.palette', { state: 'detached', timeout: 5000 }).catch(() => {});
waited = await letListCome();
await barDrawn();
check('slow list, asked a second time: the palette keeps focus while it is typed in, and the second is answered', waited && askedAgain.text === 'commentary' && askedAgain.focus === 'palette-input' && await focusedClass() === 'passage-ref', `"${askedAgain.text}" on ${askedAgain.focus}, then on ${await focusedClass()}`);
await ctx.close();

// ── Two commentaries ──
const FIX = { resource: 'fixture-commentary', dataset: 'commentary:fixture', file: 'commentary-fixture.json' };
const paragraphs = (about) => Array.from({ length: 16 }, (_, i) => `**Fixture Father.** ${about}, paragraph ${i}. ${'And they that did eat were four thousand men, beside women and children. '.repeat(5)}`).join('\n\n');
const entries = [
    { id: 'fx-john-3-16', startRef: 'John.3.16', endRef: 'John.3.17', content: '> For God so loved the world.\n\n**Fixture Father.** (*Fix. Hom. i.*) A second commentary speaks here, in its own words.' },
    { id: 'fx-matt-5-1', startRef: 'Matt.5.1', endRef: 'Matt.5.2', content: '**Fixture Father.** On the mount.' },
    // Nothing covers Mark 2:4-5, so a selection can start on a verse with no passage whatever the Catena's gaps
    { id: 'fx-mark-2-1-3', startRef: 'Mark.2.1', endRef: 'Mark.2.3', content: '> And again he entered into Capernaum.\n\n**Fixture Father.** On the house.' },
    { id: 'fx-mark-2-6-8', startRef: 'Mark.2.6', endRef: 'Mark.2.8', content: '> But there were certain of the scribes.\n\n**Fixture Father.** On the scribes.' },
    // One passage over a chapter end (#541's shape), long enough to scroll
    { id: 'fx-matt-15-32-38', startRef: 'Matt.15.32', endRef: 'Matt.15.38', content: `> I have compassion on the multitude.\n\n${paragraphs('On the loaves')}` },
    { id: 'fx-matt-15-39-16-4', startRef: 'Matt.15.39', endRef: 'Matt.16.4', content: `> And he sent away the multitude.\n\n${paragraphs('On the sign')}` },
    { id: 'fx-matt-16-5-12', startRef: 'Matt.16.5', endRef: 'Matt.16.12', content: `> Beware of the leaven.\n\n${paragraphs('On the leaven')}` },
];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-two-commentaries-'));
ctx = await chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', headless: true, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
await ctx.route('**/data/manifest.json', async (route) => {
    const manifest = await (await route.fetch()).json();
    const catena = manifest.resources.find((r) => r.id === 'catena-aurea');
    const dataset = manifest.datasets.find((d) => d.id === 'commentary:catena-aurea');
    manifest.resources.push({ ...catena, id: FIX.resource, title: 'Fixture Commentary', author: 'Fixture Author', publisher: 'Fixture Press, 1900', description: 'A second commentary for the switcher test', provenance: [{ ...catena.provenance[0], sourceId: 'fixture-source', name: 'Fixture source', url: 'https://example.org/fixture' }] });
    // The Catena's own hashes are not this file's
    manifest.datasets.push({ ...dataset, fileHashes: undefined, id: FIX.dataset, resourceId: FIX.resource, version: 'fixture00001', contentHash: 'f'.repeat(64), recordCount: entries.length, bytes: JSON.stringify(entries).length, files: [FIX.file] });
    await route.fulfill({ json: manifest });
});
await ctx.route(`**/data/${FIX.file}`, (route) => route.fulfill({ json: entries }));
page = await ctx.newPage();
watch(page);
await openReader(page);
const installed = () => page.evaluate(async (ids) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const got = await Promise.all(ids.map((id) => new Promise((res) => { const q = db.transaction('datasets').objectStore('datasets').get(id); q.onsuccess = () => res(!!q.result); q.onerror = () => res(false); })));
    db.close();
    return got.every(Boolean);
}, ['commentary:catena-aurea', FIX.dataset]);
let both = await installed();
for (let i = 0; i < 150 && !both; i++) { await page.waitForTimeout(2000); both = await installed(); }
check('two commentaries install side by side', both);
await page.goto(`${BASE}/read?book=John&chapter=3`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
await page.click('.rail-toggle-btn');
await page.locator('.rail-empty-item', { hasText: 'Commentary' }).click();
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
const pick = page.locator('.commentary-panel .resource-pick select');
const openAbout = async () => {
    await openOutline(page);
    if (!(await page.locator('.commentary-panel details.about').evaluate((d) => d.open))) await page.click('.commentary-panel details.about summary');
};
const allCatena = allFrom(await entryIds(page), 'catena-john-3-');
await openAbout();
check('with two installed the section offers a choice', await pick.count() === 1 && JSON.stringify(await pick.locator('option').allInnerTexts()) === JSON.stringify(['Catena Aurea', 'Fixture Commentary']));
check('it opens on the first, the Catena', allCatena && /Thomas Aquinas/.test(await page.locator('.commentary-panel header.resource').innerText()));
await page.evaluate(() => { window.__sameDocument = true; });
// selectOption does not focus the control, so it is focused first, as a keyboard user's choice would be
await pick.focus();
await pick.selectOption(FIX.resource);
// The choice is made in the outline, which stays open on the other commentary's passages with the selector still focused
await page.waitForSelector('.commentary-panel .outline-row[data-entry="fx-john-3-16"]', { timeout: 10000 }).catch(() => {});
const outlineKept = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.commentary-panel .outline-row')].map((r) => r.dataset.entry).join(','), focus: !!document.activeElement?.matches('.commentary-panel .resource-pick select') }));
check('choosing the other keeps the outline open on its passages, and focus on the selector', outlineKept.rows === 'fx-john-3-16' && outlineKept.focus, JSON.stringify(outlineKept));
await page.click('.commentary-panel .passage-ref');
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'fx-john-3-16', null, { timeout: 10000 }).catch(() => {});
const fixtureIds = await entryIds(page);
const fixtureText = await page.locator('.commentary-panel').innerText();
const fixtureMeta = await page.locator('.commentary-panel .excerpt-meta').count();
await openAbout();
let head = await page.locator('.commentary-panel header.resource').innerText();
check('choosing the other shows its entries and its own author, publisher and source', JSON.stringify(fixtureIds) === '["fx-john-3-16"]' && /Fixture Commentary/.test(head) && /Fixture Author/.test(head) && /Fixture Press, 1900/.test(head) && (await page.locator('.commentary-panel header.resource a').getAttribute('href')) === 'https://example.org/fixture', head.replace(/\s+/g, ' ').slice(0, 100));
check('nothing of the first commentary is left on show', !/Chrysostom|Augustine/.test(fixtureText) && /A second commentary speaks here/.test(fixtureText));
check('a commentary with no excerpt records shows no OCR notice or status lines', await page.locator('.commentary-panel .provenance-note').count() === 0 && fixtureMeta === 0);
await page.click('#next-chapter');
await page.waitForFunction(() => /nothing on John 4/.test(document.querySelector('.commentary-panel')?.textContent ?? ''), null, { timeout: 10000 }).catch(() => {});
check('the choice holds across a chapter change, with its own empty state', /This commentary has nothing on John 4/.test(await page.locator('.commentary-panel').innerText()) && (await pick.inputValue()) === FIX.resource);
// A selection whose lowest verse has no passage: the line and "Go there" agree
await page.click('#book-selector-toggle');
await page.fill('.picker-input', 'Mark 2');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.chapter-heading')?.textContent?.trim() === 'Mark 2', null, { timeout: 20000 });
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'fx-mark-2-1-3', null, { timeout: 10000 }).catch(() => {});
await page.click('.commentary-panel .follow-toggle');
await page.locator('.verse[data-verse="4"]').click();
await page.locator('.verse[data-verse="6"]').click();
const gapLine = (await page.locator('.commentary-panel .reader-line').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
await page.click('.commentary-panel .go-there').catch(() => {});
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'fx-mark-2-6-8', null, { timeout: 5000 }).catch(() => {});
check('with verses 4 (no passage) and 6 selected and Follow off, the line names Mark 2:6-8 and "Go there" goes there', gapLine === 'Selected: Mark 2:6-8. Go there' && (await entryIds(page))[0] === 'fx-mark-2-6-8', `"${gapLine}", on ${(await entryIds(page))[0]}`);
await page.click('.commentary-panel .follow-toggle');
await page.getByRole('button', { name: 'Clear', exact: true }).click();
// A passage over a chapter end, read some paragraphs down, keeps the paragraph at the top by each way to the other chapter (#572)
await page.click('#book-selector-toggle');
await page.fill('.picker-input', 'Matt 15');
await page.keyboard.press('Enter');
const readerAt = (chapter) => page.waitForSelector(`.verse[data-osis="Matt.${chapter}.1"]`, { timeout: 20000 });
await readerAt(15);
const panelAt = (chapter) => page.waitForFunction((title) => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'fx-matt-15-39-16-4' && document.querySelector('.commentary-panel .passage-ref').title === title, `Passages in Matthew ${chapter}`, { timeout: 10000 }).catch(() => {});
/** The panel's chapter and passage, and the block at the top of its view with how far it is scrolled past. */
const reading = () => page.locator('.commentary-panel .passage-scroll').evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const blocks = [...el.querySelectorAll('.entry .commentary > p')];
    const block = blocks.findIndex((b) => b.getBoundingClientRect().bottom > top);
    return { chapter: document.querySelector('.commentary-panel .passage-ref').title, id: el.querySelector('.entry')?.dataset.entry, block, offset: Math.round(top - (blocks[block]?.getBoundingClientRect().top ?? 0)) };
});
/** A real click on a verse's own text: the first line box the browser agrees is the verse's. */
const clickVerse = async (n) => {
    const at = await page.evaluate((n) => {
        const verse = document.querySelector(`.verse[data-verse="${n}"]`);
        verse.scrollIntoView({ block: 'center', behavior: 'instant' });
        for (const r of verse.getClientRects()) for (let x = r.left + 30; x < r.right - 6; x += 10) {
            const el = document.elementFromPoint(x, r.top + r.height / 2);
            if (el?.closest('.verse') === verse && !el.closest('sup, .verse-num, a, button')) return { x, y: r.top + r.height / 2 };
        }
        return null;
    }, n);
    await page.mouse.click(at.x, at.y);
};
await clickVerse(39);
await panelAt(15);
const view = await page.locator('.commentary-panel .passage-scroll').boundingBox();
await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
await page.mouse.wheel(0, 1500);
await page.waitForTimeout(400);
const start = await reading();
const wentTo = [];
await page.click('#next-chapter');
await readerAt(16);
await panelAt(16);
await page.waitForTimeout(300);
wentTo.push(['Next chapter while following', 16, await reading()]);
await page.click('.commentary-panel .follow-toggle');
for (const [how, chapter, button, verse, press] of [['Go there', 15, '#prev-chapter', 39, '.go-there'], ['Follow on', 16, '#next-chapter', 1, '.follow-toggle']]) {
    await page.click(button);
    await readerAt(chapter);
    await clickVerse(verse);
    await page.waitForSelector('.commentary-panel .go-there');
    await page.click(`.commentary-panel ${press}`);
    await panelAt(chapter);
    await page.waitForTimeout(300);
    wentTo.push([how, chapter, await reading()]);
}
const lostPlace = wentTo.filter(([, chapter, r]) => !(r.chapter === `Passages in Matthew ${chapter}` && r.id === start.id && r.block === start.block && Math.abs(r.offset - start.offset) <= 2));
check('a passage over a chapter end, read some paragraphs down, keeps its paragraph at the top through Next chapter while following, Go there and Follow on', start.id === 'fx-matt-15-39-16-4' && start.block > 2 && lostPlace.length === 0, `from ${JSON.stringify(start)}: ${wentTo.map(([how, , r]) => `${how} ${JSON.stringify(r)}`).join('; ')}`);
await page.getByRole('button', { name: 'Clear', exact: true }).click();
await page.click('#book-selector-toggle');
await page.fill('.picker-input', 'John 4');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.chapter-heading')?.textContent?.trim() === 'John 4', null, { timeout: 20000 });
await pick.selectOption('catena-aurea');
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry?.startsWith('catena-john-4-'), null, { timeout: 10000 }).catch(() => {});
check('switching back shows the Catena on the chapter now open', (await entryIds(page)).length > 0 && (await entryIds(page)).every((id) => id.startsWith('catena-john-4-')));
check('all of it without a reload', await page.evaluate(() => window.__sameDocument === true));
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true });

check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
if (server) process.kill(-server.pid);
finish();
