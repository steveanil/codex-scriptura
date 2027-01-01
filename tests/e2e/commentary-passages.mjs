/**
 * Commentary one passage at a time (issue #537), on the real Catena Aurea
 * corpus with real input: mouse clicks, wheel scrolling and hit tests.
 *
 * Run with `pnpm test:e2e:commentary:passages` after static/data/ holds the
 * Catena. Covers: the first passage with nothing selected, any passage in
 * two activations and a neighbour in one, the bar naming the passage at
 * every scroll position, Following and not following, a boundary verse,
 * the place surviving the rail being hidden, another tab and the phone
 * sheet, a word lookup by double-click, the edges (a passage over a
 * chapter end, no passages, a long lemma and its toggle, excerpt counts), phones, large
 * text, the keyboard, every entry of three chapters shown once, in
 * order, with the text the parser reads from it, Follow staying on a
 * passage being read that overlaps another (John 1:14, Matthew 2:9, #572),
 * and the place in a chapter kept over a cross-reference and back, a
 * commentary that opens on the verse just gone to, and an outline that
 * opens at the passage being read (#635).
 */
import { fileURLToPath } from 'node:url';
import { atRest, BASE, ensureServer, launch, letTimersRun, makeChecker, openOutline, openReader, passageOnShow, textNow, wheelOver } from './harness.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 102 });
const ctx = await launch();
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

const PANEL = '.commentary-panel';
const SCROLL = `${PANEL} .passage-scroll`;
const BAR_CONTROLS = ['passage-prev', 'passage-ref', 'passage-next', 'follow-toggle'];

async function openCommentary() {
    if (await page.locator('.study-rail').count() === 0) await page.click('.rail-toggle-btn');
    await page.waitForSelector('.study-rail');
    if (await page.locator(PANEL).count() === 0) {
        const item = page.locator('.rail-empty-item', { hasText: 'Commentary' });
        const tab = page.locator('.study-rail .rail-tab', { hasText: 'Commentary' });
        if (await item.count()) await item.click();
        else if (await tab.count()) await tab.click();
        else {
            await page.click('[aria-label="Rail options"]');
            await page.getByRole('menuitem', { name: 'Open commentary' }).click();
        }
    }
    await page.waitForSelector(`${PANEL} .passage-bar`);
}
async function goto(book, chapter) {
    await page.goto(`${BASE}/read?book=${book}&chapter=${chapter}`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
    await openCommentary();
}
/** Move the reader inside the app, through the passage picker, so the rail and its tabs stay. */
async function moveReader(reference, heading) {
    await page.click('#book-selector-toggle');
    await page.fill('.picker-input', reference);
    await page.keyboard.press('Enter');
    await page.waitForFunction((h) => document.querySelector('.chapter-heading')?.textContent?.trim() === h, heading, { timeout: 20000 });
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 20000 });
}
const waitPassage = (id) => page.waitForFunction((id) => document.querySelector('.commentary-panel .entry')?.dataset.entry === id, id, { timeout: 10000 }).then(() => true, () => false);
/**
 * Wait for what a click or a new size of window did to the panel to be over:
 * the layout at rest, and the panel's own timer run, which keeps the place
 * 150 ms after a scroll.
 */
const settle = async () => { await atRest(page, '.study-rail, .commentary-panel .entry, .commentary-panel .passage-bar button'); await letTimersRun(page, 300); };
const scrollTop = () => page.locator(SCROLL).evaluate((el) => Math.round(el.scrollTop));
const following = async () => (await page.getAttribute(`${PANEL} .follow-toggle`, 'aria-pressed')) === 'true';
const railHeader = () => page.locator('.study-rail .rail-header').innerText();
const qualifier = () => textNow(page, '.study-rail .rail-qualifier');
const barName = () => page.locator(`${PANEL} .ref-name`).innerText();

/** A real click at the centre of an element, once the browser agrees that the point is that element's. */
async function clickAt(selector) {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`${selector} is not on the page`);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const mine = await page.evaluate(([sel, x, y]) => !!document.querySelector(sel)?.contains(document.elementFromPoint(x, y)), [selector, x, y]);
    if (!mine) throw new Error(`${selector} does not take a click at its centre`);
    await page.mouse.click(x, y);
}
/** Wheel the panel until an element in it is wholly inside its view. */
async function wheelInto(selector) {
    for (let i = 0; i < 80; i++) {
        const r = await page.evaluate(([sel, target]) => {
            const row = document.querySelector(target).getBoundingClientRect();
            const view = document.querySelector(sel).getBoundingClientRect();
            return { above: view.top - row.top, below: row.bottom - view.bottom };
        }, [SCROLL, selector]);
        if (r.above <= 0 && r.below <= 0) return;
        await wheelOver(page, SCROLL, r.above > 0 ? -Math.max(r.above + 8, 40) : Math.max(r.below + 8, 40));
    }
    throw new Error(`could not scroll the panel to ${selector}`);
}
/** Two activations: the reference on the bar, then the passage's row. */
async function byOutline(id) {
    await clickAt(`${PANEL} .passage-ref`);
    await page.waitForSelector(`${PANEL} .passage-outline`);
    await wheelInto(`${PANEL} .outline-row[data-entry="${id}"]`);
    await clickAt(`${PANEL} .outline-row[data-entry="${id}"]`);
    return waitPassage(id);
}
/** The block at the top of the passage's view and how far it is scrolled past, as the panel counts them. */
const topBlock = () => page.locator(SCROLL).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const blocks = [...el.querySelectorAll('.entry .commentary > p, .entry .commentary > blockquote, .entry .commentary > h4')];
    const i = blocks.findIndex((b) => b.getBoundingClientRect().bottom > top);
    return { block: i, offset: i < 0 ? null : Math.round(top - blocks[i].getBoundingClientRect().top) };
});
/** Wheel the passage's view by `dy` and let the panel keep the place. */
async function wheelPassage(dy) {
    await wheelOver(page, SCROLL, dy);
    await letTimersRun(page, 300);
}
/** A point on a letter of a word in verse `n`, clear of its number, badges and links, scrolled into view first. */
const wordIn = (n) => page.evaluate((n) => {
    const verse = document.querySelector(`.verse[data-verse="${n}"]`);
    verse.scrollIntoView({ block: 'center', behavior: 'instant' });
    for (const r of verse.getClientRects()) {
        for (let x = r.left + 40; x < r.right - 10; x += 12) {
            const y = r.top + r.height / 2;
            const el = document.elementFromPoint(x, y);
            if (el?.closest('.verse')?.dataset.verse !== String(n) || el.closest('sup, .verse-num, a, button')) continue;
            const range = document.caretRangeFromPoint(x, y);
            if (range && /\w/.test(range.startContainer.textContent?.[range.startOffset] ?? '')) return { x, y };
        }
    }
    return null;
}, n);
/** Back from a word lookup's tab to the commentary's. */
async function backToCommentary() {
    await page.waitForFunction(() => !document.querySelector('.commentary-panel'), null, { timeout: 10000 }).catch(() => {});
    const opened = await page.locator(PANEL).count() === 0;
    await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).click();
    await page.waitForSelector(`${PANEL} .entry`);
    await settle();
    return opened;
}
const isSelected = (n) => page.locator(`.verse[data-verse="${n}"]`).evaluate((el) => el.classList.contains('selected'));
const clearSelection = async () => { if (await page.locator('.selection-toolbar').count()) await page.getByRole('button', { name: 'Clear', exact: true }).click(); };
/** The chapter's entries as stored, in the order the app reads them. */
const storedEntries = (chapterId) => page.evaluate(async (chapterId) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rows = await new Promise((res, rej) => { const q = db.transaction('commentaryEntries').objectStore('commentaryEntries').index('chapters').getAll(chapterId); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    db.close();
    const at = (ref) => ref.split('.').slice(1).map(Number);
    const cmp = (a, b) => a[0] - b[0] || a[1] - b[1];
    return rows.filter((r) => r.resourceId === 'catena-aurea')
        .sort((a, b) => cmp(at(a.startRef), at(b.startRef)) || cmp(at(a.endRef), at(b.endRef)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((r) => ({ id: r.id, content: r.content }));
}, chapterId);

await openReader(page);

// ── Any passage in two activations, a neighbour in one ──
const CHAPTERS = [['Matt', 1, 14, 'Matthew 1'], ['John', 1, 23, 'John 1'], ['Luke', 1, 38, 'Luke 1']];
for (const [book, chapter, count, name] of CHAPTERS) {
    await goto(book, chapter);
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
    const stored = await storedEntries(`${book}.${chapter}`);
    const ids = stored.map((e) => e.id);
    check(`${name} has ${count} passages`, ids.length === count, `${ids.length}`);
    check(`${name} with nothing selected shows its first passage`, await passageOnShow(page) === ids[0], await passageOnShow(page));
    const inDom = await page.evaluate(() => ({ entries: document.querySelectorAll('.commentary-panel .entry').length, texts: document.querySelectorAll('.commentary-panel .commentary').length }));
    check(`${name}: only one passage's excerpts are in the page`, inDom.entries === 1 && inDom.texts === 1, JSON.stringify(inDom));
    const misses = [];
    for (const s of [0, Math.floor(ids.length / 2), ids.length - 1]) {
        if (!await byOutline(ids[s])) { misses.push(`could not start from ${ids[s]}`); continue; }
        for (const [t, id] of ids.entries()) {
            if (t === s) continue;
            if (!await byOutline(id)) misses.push(`${ids[s]} -> ${id}`);
            if (!await byOutline(ids[s])) misses.push(`back to ${ids[s]}`);
        }
        for (const [by, button, back] of [[-1, 'passage-prev', 'passage-next'], [1, 'passage-next', 'passage-prev']]) {
            const n = s + by;
            if (n < 0 || n >= ids.length) continue;
            await clickAt(`${PANEL} .${button}`);
            if (!await waitPassage(ids[n])) misses.push(`${button} from ${ids[s]}`);
            await clickAt(`${PANEL} .${back}`);
            await waitPassage(ids[s]);
        }
    }
    check(`${name}: from the first, a middle and the last passage, any other in two activations and a neighbour in one`, misses.length === 0, misses.slice(0, 3).join(' | '));
}

// ── The bar names the passage at every scroll position ──
await goto('John', 1);
await page.waitForSelector(`${PANEL} .entry[data-entry="catena-john-1-1"]`, { timeout: 20000 });
const stops = [];
for (let i = 0; i < 200; i++) {
    stops.push(await page.evaluate(() => {
        const panel = document.querySelector('.commentary-panel').getBoundingClientRect();
        const hit = document.elementFromPoint(panel.left + panel.width / 2, panel.top + 4);
        const view = document.querySelector('.commentary-panel .passage-scroll');
        return { bar: !!hit?.closest('.passage-bar'), name: document.querySelector('.commentary-panel .ref-name')?.textContent, top: Math.round(view.scrollTop), end: view.scrollTop + view.clientHeight >= view.scrollHeight - 1 };
    }));
    const before = stops.at(-1).top;
    await wheelPassage(400);
    if (await scrollTop() === before) break;
}
check('wheeling through John 1:1 to its end, the bar is at the top of the panel at every stop and names John 1:1', stops.length > 20 && stops.at(-1).end && stops.every((s) => s.bar && s.name === 'John 1:1'), `${stops.length} stops, ${stops.filter((s) => !s.bar || s.name !== 'John 1:1').length} wrong, last scrollTop ${stops.at(-1).top}`);

// ── Following ──
await goto('Matt', 1);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await page.locator('.verse[data-verse="3"]').click();
check('following: verse 3 goes to Matthew 1:3-6', await waitPassage('catena-matt-1-3-6'));
await wheelPassage(800);
await page.locator('.verse[data-verse="12"]').click();
check('following: verse 12 goes to Matthew 1:12-15, from its top', await waitPassage('catena-matt-1-12-15') && await scrollTop() === 0, `scrollTop ${await scrollTop()}`);
await wheelPassage(500);
let held = { id: await passageOnShow(page), top: await scrollTop() };
await page.getByRole('button', { name: 'Clear', exact: true }).click();
await settle();
check('following: Clear keeps the passage and its scroll position', await passageOnShow(page) === held.id && await scrollTop() === held.top && held.top > 0, `${await passageOnShow(page)} at ${await scrollTop()}, was ${held.top}`);
await wheelPassage(300);
held = { id: await passageOnShow(page), top: await scrollTop() };
await page.locator('.verse[data-verse="13"]').click();
await settle();
check('following: verse 13, inside the passage being read, moves nothing', await passageOnShow(page) === held.id && await scrollTop() === held.top, `${await passageOnShow(page)} at ${await scrollTop()}, was ${held.top}`);
await page.getByRole('button', { name: 'Clear', exact: true }).click();

// ── Not following ──
await byOutline('catena-matt-1-3-6');
await wheelPassage(2400);
await clickAt(`${PANEL} .follow-toggle`);
check('Follow turns off and says so', !await following());
held = { id: await passageOnShow(page), top: await scrollTop() };
const unmoved = async () => await passageOnShow(page) === held.id && await scrollTop() === held.top;
const steps = [];
await page.locator('.verse[data-verse="12"]').click();
await settle();
steps.push(['clicking verse 12', await unmoved()]);
const line = () => textNow(page, `${PANEL} .reader-line`);
check('not following: the line under the bar names the selected passage', await line() === 'Selected: Matthew 1:12-15. Go there', await line());
await page.locator('.selection-toolbar .color-btn').first().click();
await settle();
steps.push(['highlighting it', await unmoved()]);
await page.locator('.verse[data-verse="12"]').click();
await page.getByRole('button', { name: 'Remove highlight' }).click();
await settle();
steps.push(['removing the highlight', await unmoved()]);
await page.locator('.verse[data-verse="12"]').click();
await page.locator('.selection-toolbar .action-btn', { hasText: 'Copy' }).click();
await settle();
steps.push(['copying it', await unmoved()]);
await page.getByRole('button', { name: 'Clear', exact: true }).click();
await settle();
steps.push(['clearing it', await unmoved()]);
check('not following: selecting, highlighting, copying and clearing leave the passage and its scrollTop as they were', held.top > 1000 && steps.every(([, ok]) => ok), `${held.id} at ${held.top}; ${steps.filter(([, ok]) => !ok).map(([s]) => s).join(', ') || 'nothing moved'}`);
await page.locator('.verse[data-verse="12"]').click();
await page.waitForSelector(`${PANEL} .reader-line .go-there`);
await clickAt(`${PANEL} .reader-line .go-there`);
check('"Go there" goes to the selected passage and leaves Follow off', await waitPassage('catena-matt-1-12-15') && !await following());
await byOutline('catena-matt-1-3-6');
await clickAt(`${PANEL} .follow-toggle`);
check('turning Follow on goes to the selected passage', await waitPassage('catena-matt-1-12-15') && await following());
await page.getByRole('button', { name: 'Clear', exact: true }).click();

// ── Not following across a chapter change ──
await clickAt(`${PANEL} .follow-toggle`);
await moveReader('Luke 3', 'Luke 3');
await settle();
check('not following: the panel stays on Matthew 1 when the reader goes to Luke 3, and the rail header still names the commentary', await passageOnShow(page) === 'catena-matt-1-12-15' && await qualifier() === 'Catena Aurea' && /^Commentary\s+Catena Aurea/.test(await railHeader()), `${await passageOnShow(page)}, header ${(await railHeader()).replace(/\s+/g, ' ')}`);
check('the line under the bar says where the reader is', await line() === 'Reader is at Luke 3. Go there', await line());
await clickAt(`${PANEL} .follow-toggle`);
check('rejoining goes to Luke 3, named on the bar, with the header still naming the commentary', await waitPassage('catena-luke-3-1-2') && /^Luke 3:/.test(await barName()) && await qualifier() === 'Catena Aurea', `${await passageOnShow(page)}, bar ${await barName()}, header ${(await railHeader()).replace(/\s+/g, ' ')}`);

// ── A verse in two passages ──
await moveReader('Matt 1', 'Matthew 1');
check('following back to Matthew 1, the panel is on the passage it was left at there, not the first', await waitPassage('catena-matt-1-12-15'), await passageOnShow(page));
await page.locator('.verse[data-verse="6"]').click();
const toBoundary = await waitPassage('catena-matt-1-3-6');
const foot = (await page.locator(`${PANEL} .passage-foot`).innerText()).replace(/\s+/g, ' ');
await openOutline(page);
const marked = await page.locator(`${PANEL} .outline-row:has(.row-mark)`).evaluateAll((rows) => rows.map((r) => `${r.dataset.entry} ${r.querySelector('.row-mark').textContent}`));
check('verse 6 goes to Matthew 1:3-6, tags 1:3-6 and 1:6-8 "selected" in the outline, and names 1:6-8 at the foot', toBoundary && JSON.stringify(marked) === '["catena-matt-1-3-6 selected","catena-matt-1-6-8 selected"]' && foot.includes('Also selected: Matthew 1:6-8'), `${marked.join(', ')}; foot "${foot}"`);
await clickAt(`${PANEL} .passage-ref`);
await page.getByRole('button', { name: 'Clear', exact: true }).click();

// ── The place survives ──
await byOutline('catena-matt-1-3-6');
await clickAt(`${PANEL} .follow-toggle`);
await wheelPassage(1900);
const place = async () => ({ id: await passageOnShow(page), following: await following(), top: await topBlock() });
const same = (a, b) => a.id === b.id && a.following === b.following && a.top.block === b.top.block && Math.abs(a.top.offset - b.top.offset) <= 2;
let before = await place();
await page.click('.rail-toggle-btn');
await page.waitForSelector('.study-rail', { state: 'detached' });
await page.click('.rail-toggle-btn');
await page.waitForSelector(`${PANEL} .entry`);
await settle();
let after = await place();
check('hiding the rail and showing it keeps the passage, Following and the block at the top', before.top.block > 2 && same(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
// A double-click on a word opens its lookup as another tab
const word = await page.evaluate(() => {
    const verse = document.querySelector('.verse[data-verse="2"]');
    const walker = document.createTreeWalker(verse, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
        const at = n.textContent.indexOf('Abraham');
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + 7);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return null;
});
await page.mouse.dblclick(word.x, word.y);
await page.waitForFunction(() => !document.querySelector('.commentary-panel'), null, { timeout: 10000 });
await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).click();
await page.waitForSelector(`${PANEL} .entry`);
await settle();
after = await place();
check('another tab and back keeps the passage, Following and the block at the top', same(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
if (await page.locator('.selection-toolbar').count()) await page.getByRole('button', { name: 'Clear', exact: true }).click();
await page.setViewportSize({ width: 390, height: 844 });
await settle();
await wheelPassage(-300);
before = await place();
await clickAt('.sheet-handle');
await settle();
const raised = await page.locator('.study-rail').evaluate((r) => r.classList.contains('sheet-full'));
await clickAt('.sheet-handle');
await settle();
after = await place();
check('raising the phone sheet and dropping it keeps the passage, Following and the block at the top', raised && same(before, after), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
await page.setViewportSize({ width: 1440, height: 900 });

// ── Edges ──
// A passage over a chapter end (#541): the edition prints 15:39 and 16:1-4 as one lemma with one chain. A click on
// 15:39 in Matthew 15 and on 16:1 in Matthew 16 opens the same passage, the last of the one chapter's outline and the
// first of the other's. A passage with a lemma and no excerpts no longer occurs in the corpus (the gate refuses one);
// CommentaryPanel.dom.test.ts keeps that state covered on a fixture.
const CROSSING = 'catena-matt-15-39-16-4';
const crossing = [];
for (const [chapter, verse, place] of [[15, 39, 'last'], [16, 1, 'first']]) {
    await goto('Matt', chapter);
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
    if (!await following()) await clickAt(`${PANEL} .follow-toggle`);
    const at = await verseAt(verse);
    await page.mouse.click(at.x, at.y);
    const reached = await waitPassage(CROSSING);
    const name = await barName();
    const first = (await page.locator(`${PANEL} .entry .commentary > p`).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
    await clickAt(`${PANEL} .passage-ref`);
    await page.waitForSelector(`${PANEL} .passage-outline`);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.commentary-panel .outline-row')].map((r) => r.dataset.entry));
    const inPlace = place === 'last' ? rows.at(-1) === CROSSING : rows[0] === CROSSING;
    crossing.push({ chapter, verse, reached, name, first: first.slice(0, 60), inPlace, rows: rows.length });
}
check('Matthew 15:39 and Matthew 16:1 both open "Matthew 15:39-16:4", Chrysostom\'s "As the Lord sent the multitudes away" first, the last passage of chapter 15 and the first of chapter 16',
    crossing.length === 2 && crossing.every((c) => c.reached && c.name === 'Matthew 15:39-16:4' && /^Chrysostom\. As the Lord sent the multitudes away/.test(c.first) && c.inPlace), JSON.stringify(crossing));
await goto('Gen', 1);
await page.waitForFunction(() => /nothing on Genesis 1/.test(document.querySelector('.commentary-panel')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
check('Genesis 1 shows the empty message in the outline', /This commentary has nothing on Genesis 1\./.test(await page.locator(`${PANEL} .passage-outline`).innerText().catch(() => '')));
await goto('Luke', 3);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await byOutline('catena-luke-3-23-38');
const lemma = await page.evaluate(() => {
    const text = document.querySelector('.commentary-panel .lemma-text');
    const line = parseFloat(getComputedStyle(text).lineHeight);
    const view = document.querySelector('.commentary-panel .passage-scroll').getBoundingClientRect();
    const p = document.querySelector('.commentary-panel .entry .commentary > p').getBoundingClientRect();
    const x = p.left + 8, y = p.top + 6;
    return { lines: Math.round(text.getBoundingClientRect().height / line), words: text.textContent.split(/\s+/).length, inView: y < view.bottom, hit: !!document.elementFromPoint(x, y)?.closest('.commentary > p'), scrollTop: document.querySelector('.commentary-panel .passage-scroll').scrollTop };
});
check('the longest lemma (Luke 3:23-38) is clamped to two lines with commentary visible under it, unscrolled', lemma.lines === 2 && lemma.words > 400 && lemma.inView && lemma.hit && lemma.scrollTop === 0, JSON.stringify(lemma));
const toggle = page.getByRole('button', { name: 'Show all of the passage text', exact: true });
check('its toggle has a short name, not the lemma, and covers the clamped text without a row of its own', await toggle.count() === 1 && await page.evaluate(() => {
    const more = document.querySelector('.commentary-panel .lemma-more').getBoundingClientRect();
    const text = document.querySelector('.commentary-panel .lemma-text').getBoundingClientRect();
    return Math.abs(more.top - text.top) < 1 && Math.abs(more.bottom - text.bottom) < 1 && more.width >= text.width - 1;
}));
await clickAt(`${PANEL} .lemma-more`);
const lineCount = () => page.evaluate(() => { const t = document.querySelector('.commentary-panel .lemma-text'); return Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)); });
const opened = await lineCount();
check('the lemma opens to show all of it, with "Show less" after it', opened > 2 && await page.getAttribute(`${PANEL} .lemma-less`, 'aria-expanded') === 'true' && await page.locator(`${PANEL} .lemma-more`).count() === 0, `${opened} lines`);
// While open the text is text: a real drag selects it
const drag = await page.evaluate(() => {
    const r = document.querySelector('.commentary-panel .lemma-text').getClientRects()[0];
    return { x0: r.left + 16, y0: r.top + 8, x1: r.left + 16, y1: r.top + 60 };
});
await page.mouse.move(drag.x0, drag.y0);
await page.mouse.down();
await page.mouse.move(drag.x1, drag.y1, { steps: 6 });
await page.mouse.up();
const picked = await page.evaluate(() => getSelection().toString().replace(/\s+/g, ' ').trim());
const lemmaWords = (await page.locator(`${PANEL} .lemma-text`).innerText()).replace(/\s+/g, ' ');
check('the open lemma can be selected with a mouse drag', picked.length > 20 && lemmaWords.includes(picked.slice(0, 40)), picked.slice(0, 60));
await page.evaluate(() => getSelection().removeAllRanges());
await wheelInto(`${PANEL} .lemma-less`);
await clickAt(`${PANEL} .lemma-less`);
await page.waitForSelector(`${PANEL} .lemma-more`);
check('"Show less" clamps it to two lines again', await lineCount() === 2);
await goto('Matt', 1);
await page.waitForSelector(`${PANEL} .entry[data-entry="catena-matt-1-1"]`, { timeout: 20000 });
check('a lemma that fits in two lines (Matthew 1:1) has no toggle', await page.locator(`${PANEL} .lemma button`).count() === 0 && await page.locator(`${PANEL} .lemma-text`).count() === 1);
await goto('Matt', 3);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await openOutline(page);
const count3 = await page.locator(`${PANEL} .outline-row[data-entry="catena-matt-3-1-3"] .row-count`).innerText();
check('excerpts are counted as paragraphs: the row for Matthew 3:1-3 says 30 excerpts', count3 === '30 excerpts', count3);
const longest = await page.locator(`${PANEL} .row-lemma`).evaluateAll((els) => Math.max(...els.map((e) => e.textContent.length)));
check('an outline row carries only the start of its lemma', longest <= 111, `${longest} characters at most`);

// ── A word lookup does not move the commentary ──
// A double-click's second click puts the selection back as it was before the first, and the panel with it
await goto('Matt', 1);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await byOutline('catena-matt-1-12-15');
await wheelPassage(1200);
const reading = { id: await passageOnShow(page), top: await topBlock(), scrollTop: await scrollTop() };
const inVerse1 = await wordIn(1);
await page.mouse.dblclick(inVerse1.x, inVerse1.y);
const lookupOpened = await backToCommentary();
const back = { id: await passageOnShow(page), top: await topBlock() };
check('a double-click word lookup in verse 1 leaves the commentary on its passage and block', lookupOpened && reading.scrollTop > 1000 && back.id === reading.id && back.top.block === reading.top.block && Math.abs(back.top.offset - reading.top.offset) <= 2, `${JSON.stringify(reading)} -> ${JSON.stringify(back)}, lookup tab opened: ${lookupOpened}`);
await page.mouse.click(inVerse1.x, inVerse1.y);
check('one click on verse 1 still follows to Matthew 1:1', await waitPassage('catena-matt-1-1'));
await page.getByRole('button', { name: 'Clear', exact: true }).click();
// In a verse already selected, after stepping away from its passage by hand: the first click deselects, the second selects it again
await page.locator('.verse[data-verse="12"]').click();
await waitPassage('catena-matt-1-12-15');
await byOutline('catena-matt-1-8-11');
const inVerse12 = await wordIn(12);
await page.mouse.dblclick(inVerse12.x, inVerse12.y);
const lookup12 = await backToCommentary();
check('a double-click lookup in selected verse 12, after stepping by hand to Matthew 1:8-11, leaves the commentary there and verse 12 selected', lookup12 && await passageOnShow(page) === 'catena-matt-1-8-11' && await isSelected(12), `${await passageOnShow(page)}, verse 12 selected: ${await isSelected(12)}, lookup tab opened: ${lookup12}`);
await clearSelection();
// Clear or a highlight straight after a followed move empties the selection, and that is no revert
await page.locator('.verse[data-verse="3"]').click();
const toQ = await waitPassage('catena-matt-1-3-6');
await page.getByRole('button', { name: 'Clear', exact: true }).click();
await letTimersRun(page, 800);
const afterClear = await passageOnShow(page);
await page.locator('.verse[data-verse="12"]').click();
const toQ2 = await waitPassage('catena-matt-1-12-15');
await page.locator('.selection-toolbar .color-btn').first().click();
await letTimersRun(page, 800);
const afterHighlight = await passageOnShow(page);
check('Clear at once after following verse 3, and a highlight colour at once after following verse 12, keep the passage followed to', toQ && toQ2 && afterClear === 'catena-matt-1-3-6' && afterHighlight === 'catena-matt-1-12-15', `${afterClear}, ${afterHighlight}`);
await page.locator('.verse[data-verse="12"]').click();
await page.getByRole('button', { name: 'Remove highlight' }).click();
await page.waitForSelector('.selection-toolbar', { state: 'detached', timeout: 5000 });
// Two single clicks on one verse, not a double-click: the first follows, the second only deselects
const inVerse3 = await wordIn(3);
await page.mouse.click(inVerse3.x, inVerse3.y);
const firstClick = await waitPassage('catena-matt-1-3-6');
await page.mouse.click(inVerse3.x, inVerse3.y);
await letTimersRun(page, 800);
check('two single clicks on verse 3: the first follows to Matthew 1:3-6, the second deselects and the panel stays', firstClick && await passageOnShow(page) === 'catena-matt-1-3-6' && !await isSelected(3), `${await passageOnShow(page)}, verse 3 selected: ${await isSelected(3)}`);
await clearSelection();

// ── A scroll that has not rested yet survives the outline ──
await goto('John', 1);
await page.waitForSelector(`${PANEL} .entry[data-entry="catena-john-1-1"]`, { timeout: 20000 });
if (!await following()) await clickAt(`${PANEL} .follow-toggle`);
await wheelPassage(1500);
const restedTop = await scrollTop();
{
    const box = await page.locator(SCROLL).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 1800);
}
// Only until the scroll itself has happened: scrollTop has moved and held for a frame, so its scroll event is out
await page.evaluate((sel) => new Promise((done) => {
    const el = document.querySelector(sel);
    let before = el.scrollTop, moved = false;
    const tick = () => {
        const now = el.scrollTop;
        if (now !== before) moved = true;
        else if (moved) return done();
        before = now;
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}), SCROLL);
const scrolledTo = await topBlock();
await clickAt(`${PANEL} .passage-ref`);
await page.waitForSelector(`${PANEL} .passage-outline`);
await clickAt(`${PANEL} .passage-ref`);
await page.waitForSelector(`${PANEL} .entry`);
await settle();
const reopened = await topBlock();
check('opening the outline at once after a wheel, and closing it, comes back to the block scrolled to', restedTop > 0 && scrolledTo.block > 0 && reopened.block === scrolledTo.block && Math.abs(reopened.offset - scrolledTo.offset) <= 2, `rested at ${restedTop}, scrolled to ${JSON.stringify(scrolledTo)}, back at ${JSON.stringify(reopened)}`);

// ── Matthew 5:15 and 5:16 open the passage on 5:14 (#546) ──
// The edition prints 5:14 alone as the lemma and comments on 5:15 and 5:16 under it, so a click on either verse opens
// "Matthew 5:14-16", its lemma as printed, and no notice. The Catena no longer has a verse of a covered chapter that no
// passage covers; the notice's rules (it goes with Clear, with a covered verse of the passage being read, with Follow
// off, and names the newest uncovered verse) stay covered on a fixture in CommentaryPanel.dom.test.ts, "the notice for
// a verse no passage covers lasts until the reader's next change".
/** Wheel the reader until verse `n` is in view, then a point on its text that the browser agrees is the verse's. */
async function verseAt(n) {
    for (let i = 0; i < 40; i++) {
        const r = await page.evaluate((n) => {
            const view = document.querySelector('.reader-content').getBoundingClientRect();
            const verse = document.querySelector(`.verse[data-verse="${n}"]`);
            for (const q of verse.getClientRects()) {
                if (q.top < view.top || q.bottom > view.bottom) continue;
                for (let x = q.left + 30; x < q.right - 10; x += 12) {
                    const y = q.top + q.height / 2;
                    const el = document.elementFromPoint(x, y);
                    if (el?.closest('.verse')?.dataset.verse === String(n) && !el.closest('sup, .verse-num, a, button, .verse-badges, .xref-row, .quotation-row')) return { x, y };
                }
            }
            const first = verse.getClientRects()[0];
            return { dy: first.top < view.top ? first.top - view.top - 80 : first.bottom - view.bottom + 80 };
        }, n);
        if ('x' in r) return r;
        await wheelOver(page, '.reader-content', r.dy);
    }
    throw new Error(`verse ${n} could not be brought into view`);
}
const clickVerse = async (n) => { const p = await verseAt(n); await page.mouse.click(p.x, p.y); await settle(); };
await goto('Matt', 5);
await page.waitForSelector(`${PANEL} .entry[data-entry="catena-matt-5-1-3"]`, { timeout: 20000 });
if (!await following()) await clickAt(`${PANEL} .follow-toggle`);
const clear = async () => { await page.getByRole('button', { name: 'Clear', exact: true }).click(); await settle(); };
const fifteen = [];
for (const verses of [[15], [16], [15, 16]]) {
    // From another passage each time, so the move to 5:14-16 is the click's
    await clickVerse(2);
    const away = await waitPassage('catena-matt-5-1-3');
    await clear();
    for (const v of verses) await clickVerse(v);
    const reached = await waitPassage('catena-matt-5-14-16');
    fifteen.push({ verses: verses.join('+'), away, reached, name: await barName(), lemma: await textNow(page, `${PANEL} .lemma-text`), notice: await line() });
    await clear();
}
check('Matthew 5: selecting 5:15, 5:16 or both opens "Matthew 5:14-16" with the lemma as printed (verse 14) and no notice',
    fifteen.length === 3 && fifteen.every((f) => f.away && f.reached && f.name === 'Matthew 5:14-16' && f.lemma === 'Ye are the light of the world. A city that is set on an hill cannot be hid.' && f.notice === '') && await page.locator('.selection-toolbar').count() === 0,
    JSON.stringify(fifteen));

// ── Phones ──
const phoneNumbers = [];
// Complete lines of excerpt text in view, counted (#566): the full matrix of states and text sizes is commentary-peek.mjs
for (const [w, h, need] of [[390, 844, 5], [360, 640, 3], [320, 568, 3]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const [book, name] of [['Matt', 'Matthew 1'], ['John', 'John 1']]) {
        await goto(book, 1);
        await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
        await settle();
        const seen = await page.evaluate(() => {
            const rail = document.querySelector('.study-rail');
            const sh = rail.getBoundingClientRect(), sc = document.querySelector('.commentary-panel .passage-scroll').getBoundingClientRect();
            const vTop = Math.max(sh.top, sc.top, 0), vBottom = Math.min(sh.bottom, sc.bottom, innerHeight);
            let lines = 0;
            for (const p of document.querySelectorAll('.commentary-panel .entry .commentary > p')) {
                const range = document.createRange();
                range.selectNodeContents(p);
                const boxes = [];
                for (const r of [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top)) {
                    const mid = (r.top + r.bottom) / 2;
                    const line = boxes.find((l) => mid > l.top && mid < l.bottom);
                    if (line) Object.assign(line, { top: Math.min(line.top, r.top), bottom: Math.max(line.bottom, r.bottom), left: Math.min(line.left, r.left), right: Math.max(line.right, r.right) });
                    else boxes.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
                }
                for (const l of boxes) {
                    if (l.top >= vTop - 0.5 && l.bottom <= vBottom + 0.5 && p.contains(document.elementFromPoint((l.left + l.right) / 2, (l.top + l.bottom) / 2))) lines++;
                }
            }
            return { peek: !rail.classList.contains('sheet-full'), lines };
        });
        phoneNumbers.push(`${w}x${h} ${name}: ${seen.lines} complete lines`);
        check(`${w}x${h}, ${name}, sheet at peek: at least ${need} complete lines of excerpt text are in view`, seen.peek && seen.lines >= need, `${seen.lines} complete lines`);
    }
    // The bar on a middle passage, so every control does something when clicked
    await byOutline('catena-john-1-14');
    await page.evaluate(() => {
        window.__barHit = 'nothing';
        if (window.__barWatch) return;
        window.__barWatch = true;
        document.addEventListener('click', (e) => {
            const b = e.target instanceof Element ? e.target.closest('.passage-bar button') : null;
            window.__barHit = b ? ['passage-prev', 'passage-ref', 'passage-next', 'follow-toggle'].find((c) => b.classList.contains(c)) : 'no control';
        }, true);
    });
    const wrong = [], small = [];
    for (const control of BAR_CONTROLS) {
        const r = await page.locator(`${PANEL} .${control}`).boundingBox();
        if (r.width < 44 || r.height < 44) small.push(`${control} ${Math.round(r.width)}x${Math.round(r.height)}`);
        for (const [edge, x, y] of [['top', r.x + r.width / 2, r.y + 2], ['bottom', r.x + r.width / 2, r.y + r.height - 2], ['left', r.x + 2, r.y + r.height / 2], ['right', r.x + r.width - 2, r.y + r.height / 2]]) {
            const was = { id: await passageOnShow(page), following: await following() };
            await page.evaluate(() => { window.__barHit = 'nothing'; });
            await page.mouse.click(x, y);
            await settle();
            const hit = await page.evaluate(() => window.__barHit);
            if (hit !== control) wrong.push(`${control} ${edge}: ${hit}`);
            // Put back what the click did
            if (hit === 'passage-ref' || hit === 'follow-toggle') await clickAt(`${PANEL} .${hit}`);
            if (hit === 'passage-next') await clickAt(`${PANEL} .passage-prev`);
            if (hit === 'passage-prev') await clickAt(`${PANEL} .passage-next`);
            await waitPassage(was.id);
            if (await following() !== was.following) wrong.push(`${control} ${edge}: Follow left changed`);
        }
    }
    check(`${w}x${h}: every bar control is at least 44px`, small.length === 0, small.join(', '));
    if (w === 320 || w === 360) {
        const head = await page.evaluate(() => {
            const q = (s) => document.querySelector(`.study-rail ${s}`);
            const title = q('.rail-title'), qual = q('.rail-qualifier');
            return { title: title.textContent.trim(), titleWhole: title.scrollWidth <= title.clientWidth, qualifier: qual?.textContent.trim(), qualifierWhole: !!qual && qual.scrollWidth <= qual.clientWidth, qualifierEnd: Math.round(qual?.getBoundingClientRect().right ?? Infinity), actions: Math.round(q('.rail-actions').getBoundingClientRect().left), icon: getComputedStyle(q('.rail-kind')).display !== 'none' };
        });
        check(`${w}x${h}: the rail header shows "Commentary" and "Catena Aurea" whole, before its buttons, ${w === 320 ? 'without' : 'with'} the kind icon`, head.title === 'Commentary' && head.titleWhole && head.qualifier === 'Catena Aurea' && head.qualifierWhole && head.qualifierEnd <= head.actions && head.icon === (w !== 320), JSON.stringify(head));
    }
    check(`${w}x${h}: a click 2px inside each edge of a bar control activates it and no other`, wrong.length === 0, wrong.slice(0, 3).join(' | '));
}
await page.setViewportSize({ width: 1440, height: 900 });

// ── The reference at its narrowest, Follow, and the foot ──
// The passage buttons at the foot are one group at the right, wrapped or not
const footRow = () => page.evaluate(() => {
    const foot = document.querySelector('.commentary-panel .passage-foot');
    const cs = getComputedStyle(foot);
    const right = foot.getBoundingClientRect().right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
    const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, text: el.textContent.trim() }; };
    const scan = foot.querySelector('.scan-link');
    return { right, scan: scan && box(scan), navs: [...foot.querySelectorAll('.foot-nav')].map(box) };
});
const meets = (p, q) => Math.min(p.r, q.r) - Math.max(p.l, q.l) > 0.5 && Math.min(p.b, q.b) - Math.max(p.t, q.t) > 0.5;
const sameLine = (p, q) => Math.min(p.b, q.b) - Math.max(p.t, q.t) > 0.5;
await goto('Matt', 1);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await byOutline('catena-matt-1-1');
const usualFoot = await footRow();
check('at the foot of Matthew 1:1, "Next:" ends at the right edge on the scan link\'s line', usualFoot.navs.length === 1 && usualFoot.navs[0].text.startsWith('Next:') && Math.abs(usualFoot.navs[0].r - usualFoot.right) <= 1 && !!usualFoot.scan && sameLine(usualFoot.navs[0], usualFoot.scan) && !meets(usualFoot.navs[0], usualFoot.scan), JSON.stringify(usualFoot));
await clickAt(`${PANEL} .follow-toggle`);
await page.locator('.verse[data-verse="12"]').click();
await page.waitForFunction(() => document.querySelectorAll('.commentary-panel .passage-foot .foot-nav').length === 2, null, { timeout: 5000 }).catch(() => {});
const wrappedFoot = await footRow();
const [selBtn, nextBtn] = wrappedFoot.navs;
check('with Follow off and verse 12 selected, "Selected:" and "Next:" each end at the right edge on lines of their own, clear of the scan link', wrappedFoot.navs.length === 2 && selBtn.text.startsWith('Selected:') && nextBtn.text.startsWith('Next:') && wrappedFoot.navs.every((n) => Math.abs(n.r - wrappedFoot.right) <= 1 && !meets(n, wrappedFoot.scan)) && !sameLine(selBtn, nextBtn), JSON.stringify(wrappedFoot));
await clearSelection();
await clickAt(`${PANEL} .follow-toggle`);
await goto('Matt', 27);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
const m27 = (await storedEntries('Matt.27')).map((e) => e.id);
await byOutline(m27.at(-2));
const foot27 = await page.evaluate(() => {
    const look = (el) => { const cs = getComputedStyle(el); return { width: parseFloat(cs.borderTopWidth), style: cs.borderTopStyle, color: cs.borderTopColor, underline: cs.textDecorationLine }; };
    const seen = (l) => l.width >= 1 && l.style !== 'none' && !/rgba\(.*,\s*0\)$|transparent/.test(l.color);
    const next = [...document.querySelectorAll('.commentary-panel .passage-foot .foot-nav')].find((b) => b.textContent.startsWith('Next:'));
    const scan = document.querySelector('.commentary-panel .passage-foot .scan-link');
    return { next: next && { ...look(next), border: seen(look(next)), chevron: !!next.lastElementChild?.matches('svg[aria-hidden="true"]') }, scan: scan && { ...look(scan), border: seen(look(scan)) } };
});
check('at the foot, "Next:" looks like a button (a border, no underline, a chevron) and the scan link does not', foot27.next?.border && foot27.next.underline === 'none' && foot27.next.chevron && foot27.scan && !foot27.scan.border && foot27.scan.underline === 'underline', JSON.stringify(foot27));
await byOutline(m27.at(-1));
const refFit = () => page.evaluate(() => {
    const ref = document.querySelector('.commentary-panel .passage-ref');
    const name = ref.querySelector('.ref-name'), place = ref.querySelector('.ref-place');
    const b = ref.getBoundingClientRect(), line = ref.querySelector('.ref-text').getBoundingClientRect(), p = place.getBoundingClientRect(), svg = ref.querySelector('svg').getBoundingClientRect();
    const within = (q, r) => q.left >= r.left - 0.5 && q.right <= r.right + 0.5 && q.top >= r.top - 0.5 && q.bottom <= r.bottom + 0.5;
    const hit = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2);
    return { name: name.textContent, cut: name.scrollWidth > name.clientWidth, count: within(p, line) && within(p, b) && !!hit?.closest('.ref-place'), chevron: within(svg, b), h: Math.round(b.height), panel: Math.round(document.querySelector('.commentary-panel').getBoundingClientRect().width) };
});
const fits = [];
for (const [w, h] of [[1440, 900], [360, 640], [320, 568]]) {
    await page.setViewportSize({ width: w, height: h });
    await settle();
    fits.push([w, await refFit()]);
}
const fitAt = (w) => fits.find(([x]) => x === w)[1];
check('the longest reference, Matthew 27:62-66, shows whole with its count on the desktop rail and at 360x640', [1440, 360].every((w) => { const f = fitAt(w); return f.name === 'Matthew 27:62-66' && !f.cut && f.count && f.chevron; }), JSON.stringify(fits.slice(0, 2)));
check('at 320x568 the count gives way and the reference is still whole, with the chevron in the button', (() => { const f = fitAt(320); return f.name === 'Matthew 27:62-66' && !f.cut && !f.count && f.chevron && f.h === 44; })(), JSON.stringify(fitAt(320)));
await page.setViewportSize({ width: 360, height: 640 });
await settle();
const followBox = async () => {
    const f = await page.locator(`${PANEL} .follow-toggle`).boundingBox();
    return { text: await page.locator(`${PANEL} .follow-toggle`).innerText(), w: Math.round(f.width), h: Math.round(f.height), next: (await page.locator(`${PANEL} .passage-next`).boundingBox()).x };
};
const onBox = await followBox();
await clickAt(`${PANEL} .follow-toggle`);
const offBox = await followBox();
await clickAt(`${PANEL} .follow-toggle`);
check('Follow reads "Follow" on and off, is at least 44px on a phone, and toggling it does not move Next', onBox.text === 'Follow' && offBox.text === 'Follow' && onBox.h >= 44 && onBox.w >= 44 && onBox.next === offBox.next && onBox.w === offBox.w && await following(), `${JSON.stringify(onBox)} -> ${JSON.stringify(offBox)}`);
await page.setViewportSize({ width: 1440, height: 900 });

// ── Large text ──
const barLayout = () => page.evaluate((controls) => {
    const bar = document.querySelector('.commentary-panel .passage-bar').getBoundingClientRect();
    const boxes = controls.map((c) => [c, document.querySelector(`.commentary-panel .${c}`)]);
    const rects = boxes.map(([c, el]) => [c, el.getBoundingClientRect(), el]);
    const meet = (p, q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 0.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 0.5;
    const inside = (p, q) => p.left >= q.left - 0.5 && p.right <= q.right + 0.5 && p.top >= q.top - 0.5 && p.bottom <= q.bottom + 0.5;
    const problems = [];
    rects.forEach(([c, r, el], i) => {
        if (!inside(r, bar) || r.right > window.innerWidth + 0.5) problems.push(`${c} outside the bar`);
        for (const [d, q] of rects.slice(i + 1)) if (meet(r, q)) problems.push(`${c} over ${d}`);
        // Nothing inside a control is cut off, except the reference's own name, which ends in an ellipsis,
        // and its count, which is either wholly shown or wholly hidden on the clipped second line
        for (const part of el.querySelectorAll('svg')) if (!inside(part.getBoundingClientRect(), r)) problems.push(`${c} clips its icon`);
        for (const part of el.querySelectorAll('.ref-place')) {
            const p = part.getBoundingClientRect(), line = el.querySelector('.ref-text').getBoundingClientRect();
            if (!(inside(p, line) && inside(p, r)) && !(p.top >= line.bottom - 0.5)) problems.push(`${c} cuts its count`);
        }
    });
    const rows = new Set(rects.map(([, r]) => Math.round(r.top / 4))).size;
    const tallest = Math.max(...rects.map(([, r]) => r.height));
    return { problems, rows, height: Math.round(bar.height), tallest: Math.round(tallest), lines: Math.round(bar.height / tallest) };
}, BAR_CONTROLS);
await goto('Matt', 1);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
await byOutline('catena-matt-1-12-15');
for (const [w, h] of [[1440, 900], [320, 568]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const scale of [150, 200]) {
        const bigger = await page.addStyleTag({ content: `html { font-size: ${scale}%; }` });
        await settle();
        const b = await barLayout();
        check(`${w}px, text ${scale}%: the bar is at most two lines tall and no control is clipped or overlapped`, b.rows <= 2 && b.height <= 2 * b.tallest + 12 && b.problems.length === 0, JSON.stringify(b));
        await bigger.evaluate((node) => node.remove());
    }
}
await page.setViewportSize({ width: 1440, height: 900 });

// ── Keyboard ──
await page.locator('.study-rail .rail-close').focus();
const order = [];
for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate((controls) => { const el = document.activeElement; return controls.find((c) => el?.classList.contains(c)) ?? el?.className ?? 'nothing'; }, BAR_CONTROLS));
}
check('Tab reaches the bar controls in order', JSON.stringify(order) === JSON.stringify(BAR_CONTROLS), order.join(' > '));
await page.locator(`${PANEL} .passage-next`).focus();
await page.keyboard.press('Enter');
const enterNext = await waitPassage('catena-matt-1-16');
await page.locator(`${PANEL} .passage-prev`).focus();
await page.keyboard.press('Space');
const spacePrev = await waitPassage('catena-matt-1-12-15');
await page.locator(`${PANEL} .follow-toggle`).focus();
await page.keyboard.press('Space');
const spaceFollow = !await following();
await page.keyboard.press('Enter');
const enterFollow = await following();
check('Enter and Space work on the bar', enterNext && spacePrev && spaceFollow && enterFollow, JSON.stringify({ enterNext, spacePrev, spaceFollow, enterFollow }));
await page.locator(`${PANEL} .passage-ref`).focus();
await page.keyboard.press('Enter');
await page.waitForSelector(`${PANEL} .passage-outline`);
const rowInFocus = () => page.evaluate(() => document.activeElement?.closest('.outline-row')?.dataset.entry ?? null);
await page.waitForFunction(() => document.activeElement?.closest('.outline-row'), null, { timeout: 5000 }).catch(() => {});
const firstRow = await rowInFocus();
await page.keyboard.press('ArrowDown');
const onRow = await rowInFocus();
check('the outline opened from the keyboard has the focus on the passage being read, and Down goes to the next row', firstRow === await page.locator(`${PANEL} .outline-row.current`).getAttribute('data-entry') && !!onRow && onRow !== firstRow, `${firstRow}, then ${onRow}`);
await page.keyboard.press('Enter');
const chosen = onRow && await waitPassage(onRow);
const focusOnRef = await page.evaluate(() => document.activeElement?.classList.contains('passage-ref'));
check('a row chosen from the keyboard opens its passage and puts focus on the reference', !!chosen && focusOnRef, `${onRow}, focus on the reference: ${focusOnRef}`);
// "Go there" and the foot's "Next:" into the last passage each go away with the move; focus lands on the reference
const focusedRef = () => page.evaluate(() => document.activeElement?.classList.contains('passage-ref') ?? false);
const m1 = (await storedEntries('Matt.1')).map((e) => e.id);
await byOutline(m1.at(-2));
await clickAt(`${PANEL} .follow-toggle`);
await page.locator('.verse[data-verse="3"]').click();
await page.waitForSelector(`${PANEL} .reader-line .go-there`);
await page.locator(`${PANEL} .go-there`).focus();
await page.keyboard.press('Enter');
const wentThere = await waitPassage('catena-matt-1-3-6');
const focusAfterGo = await focusedRef();
check('"Go there" from the keyboard goes to the selected passage and leaves focus on the reference', wentThere && focusAfterGo, `went: ${wentThere}, focus on the reference: ${focusAfterGo}`);
await clearSelection();
await byOutline(m1.at(-2));
await page.locator(`${PANEL} .passage-foot .foot-nav`, { hasText: 'Next:' }).focus();
await page.keyboard.press('Enter');
const toLast = await waitPassage(m1.at(-1));
const focusAfterNext = await focusedRef();
check('the foot\'s "Next:" from the keyboard goes to the last passage and leaves focus on the reference', toLast && focusAfterNext, `went: ${toLast}, focus on the reference: ${focusAfterNext}`);
await clickAt(`${PANEL} .follow-toggle`);

// ── Nothing lost between passages ──
// The page loads the app's own parser and compares each block on show with what the parser reads from the stored text
const parserUrl = `/@fs${ROOT}packages/core/src/commentary.ts`;
const parserLoads = await page.evaluate(async (url) => { try { await import(/* @vite-ignore */ url); return true; } catch (e) { return String(e); } }, parserUrl);
check('the page can load the app\'s parser to compare with', parserLoads === true, String(parserLoads));
for (const [book, chapter, , name] of CHAPTERS) {
    await goto(book, chapter);
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
    const stored = await storedEntries(`${book}.${chapter}`);
    const visited = [], differ = [];
    let at = await passageOnShow(page);
    for (;;) {
        visited.push(at);
        const diff = await page.evaluate(async ([url, content]) => {
            const { parseCommentaryMarkdown, commentaryLemma } = await import(/* @vite-ignore */ url);
            const flat = (nodes) => nodes.map((n) => (n.type === 'text' ? n.text : n.type === 'break' ? '' : flat(n.children))).join('');
            const lemma = commentaryLemma(content);
            const want = [...(lemma === null ? [] : [lemma]), ...parseCommentaryMarkdown(content).slice(lemma === null ? 0 : 1).map((b) => flat(b.children))];
            const entry = document.querySelector('.commentary-panel .entry');
            const got = [entry.querySelector('.lemma-text'), ...entry.querySelectorAll('.commentary > p, .commentary > blockquote, .commentary > h4')].filter(Boolean).map((el) => el.textContent);
            const i = want.findIndex((t, k) => t !== got[k]);
            return want.length === got.length && i < 0 ? null : `${want.length} blocks stored, ${got.length} shown, first difference at ${i}`;
        }, [parserUrl, stored.find((e) => e.id === at)?.content ?? '']);
        if (diff) differ.push(`${at}: ${diff}`);
        if (await page.getAttribute(`${PANEL} .passage-next`, 'aria-disabled') === 'true') break;
        await clickAt(`${PANEL} .passage-next`);
        await page.waitForFunction((prev) => { const id = document.querySelector('.commentary-panel .entry')?.dataset.entry; return !!id && id !== prev; }, at, { timeout: 10000 });
        at = await passageOnShow(page);
    }
    check(`${name}: next from the first passage to the last visits every stored entry once, in stored order`, JSON.stringify(visited) === JSON.stringify(stored.map((e) => e.id)), `${visited.length} visited of ${stored.length}`);
    check(`${name}: each passage's blocks equal its stored content`, differ.length === 0, differ.slice(0, 2).join(' | '));
}

// ── Overlapping passages: Follow keeps the passage being read when it covers the selection (#572) ──
async function setFollow(on) {
    if (await following() !== on) await clickAt(`${PANEL} .follow-toggle`);
    await page.waitForFunction((on) => document.querySelector('.commentary-panel .follow-toggle')?.getAttribute('aria-pressed') === String(on), on, { timeout: 5000 });
}
/** Read `id` scrolled down by a wheel, select `verse` with Follow off, then turn Follow on: where the panel is before and after, and the line in between. */
async function followOnFrom(id, verse) {
    await setFollow(false);
    await clearSelection();
    await byOutline(id);
    await wheelPassage(600);
    const before = { id: await passageOnShow(page), name: await barName(), top: await scrollTop() };
    await clickVerse(verse);
    await settle();
    const selected = await isSelected(verse);
    const offered = await line();
    await clickAt(`${PANEL} .follow-toggle`);
    await settle();
    return { before, selected, offered, after: { id: await passageOnShow(page), name: await barName(), top: await scrollTop(), following: await following() } };
}
const kept = ({ before, selected, offered, after }) => selected && after.following && after.id === before.id && after.name === before.name && after.top === before.top && before.top > 0 && offered === '';
const told = (r) => `${r.before.name} at ${r.before.top}, verse selected ${r.selected}, line "${r.offered}", then ${r.after.name} at ${r.after.top}`;
await goto('John', 1);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
let r572 = await followOnFrom('catena-john-1-14_2', 14);
check('John 1:14 (2 of 2), scrolled, verse 14 selected: no "Go there", and Follow on keeps "(2 of 2)" and its scroll', kept(r572) && r572.before.name === 'John 1:14 (2 of 2)', told(r572));
r572 = await followOnFrom('catena-john-1-14', 14);
check('control: John 1:14 (1 of 2), scrolled, verse 14 selected: no "Go there", and Follow on keeps "(1 of 2)" and its scroll', kept(r572) && r572.before.name === 'John 1:14 (1 of 2)', told(r572));
await setFollow(false);
await clearSelection();
await byOutline('catena-john-1-15');
await clickVerse(14);
const johnLine = await line();
await clickAt(`${PANEL} .reader-line .go-there`);
check('reading John 1:15 with verse 14 selected, the line names "(1 of 2)" and Go there opens it', johnLine === 'Selected: John 1:14 (1 of 2). Go there' && await waitPassage('catena-john-1-14') && await barName() === 'John 1:14 (1 of 2)', `line "${johnLine}", bar ${await barName()}`);

await goto('Matt', 2);
await page.waitForSelector(`${PANEL} .entry`, { timeout: 20000 });
r572 = await followOnFrom('catena-matt-2-9', 9);
check('Matthew 2:9 read and scrolled, verse 9 selected: no "Go there", and Follow on stays on 2:9 with its scroll', kept(r572) && r572.before.id === 'catena-matt-2-9', told(r572));
await clickVerse(8);
check('following from 2:9, selecting verse 8 as well goes to Matthew 2:7-9 from its top', await waitPassage('catena-matt-2-7-9') && await scrollTop() === 0, `${await passageOnShow(page)} at ${await scrollTop()}`);
await setFollow(false);
await byOutline('catena-matt-2-9');
const bothLine = await line();
await clearSelection();
await clickVerse(8);
const eightLine = await line();
await clickAt(`${PANEL} .reader-line .go-there`);
check('not following on 2:9: with 8 and 9 selected no line; with 8 alone the line names Matthew 2:7-9 and Go there opens it', bothLine === '' && eightLine === 'Selected: Matthew 2:7-9. Go there' && await waitPassage('catena-matt-2-7-9') && !await following(), `8 and 9: "${bothLine}"; 8: "${eightLine}"; now ${await passageOnShow(page)}`);
await clearSelection();
await setFollow(true);

// ── The place in a chapter is kept, and a commentary opens on the verse just gone to (#635) ──
const readerAt = (book, chapter) => page.waitForFunction((at) => document.querySelector('.reader-content .verse[data-verse]')?.dataset.osis?.startsWith(at), `${book}.${chapter}.`, { timeout: 30000 });
/** Go to a reference by the command palette, which is a link the app follows. */
async function paletteTo(reference, book, chapter) {
    await page.keyboard.press('Control+k');
    await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'), null, { timeout: 15000 });
    await page.keyboard.type(reference);
    await page.waitForSelector('.result-item:has-text("Jump to reference")', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await readerAt(book, chapter);
    await settle();
}
/** Open verse 1's cross-references and press the one to `label`. */
async function followReference(label, book, chapter) {
    const pill = page.locator('.xref-pill', { hasText: label }).first();
    if (await page.locator('.xref-row').count() === 0) await page.locator('.reader-content .verse[data-verse="1"] .xref-indicator').click();
    await page.waitForSelector('.xref-pill');
    while (await pill.count() === 0) await page.locator('.xref-more-btn', { hasText: 'more' }).first().click();
    await pill.click();
    await readerAt(book, chapter);
    await settle();
}
await goto('John', 1);
await page.waitForSelector(`${PANEL} .entry[data-entry="catena-john-1-1"]`, { timeout: 20000 });
await page.click('.layers-btn');
await page.locator('.layer-row', { hasText: 'Cross-references' }).click();
await page.keyboard.press('Escape');
await page.waitForSelector('.reader-content .verse[data-verse="1"] .xref-indicator');
await wheelPassage(900);
const reading635 = await place();
const held635 = async () => { const now = await place(); return { ok: same(reading635, now) && reading635.top.block > 0, told: `${JSON.stringify(reading635)} -> ${JSON.stringify(now)}` }; };
await followReference('Gen 1:1', 'Gen', 1);
const nothing = await textNow(page, `${PANEL} .passage-outline`);
await page.keyboard.press('Alt+ArrowLeft');
await readerAt('John', 1);
await waitPassage('catena-john-1-1');
await settle();
let now635 = await held635();
check('following, a cross-reference to Genesis 1:1 and Back: John 1:1 at the line it was left at', /nothing on Genesis 1\./.test(nothing) && now635.ok, now635.told);
await page.click('#next-chapter');
await readerAt('John', 2);
await waitPassage('catena-john-2-1-4');
await page.click('#prev-chapter');
await readerAt('John', 1);
await waitPassage('catena-john-1-1');
await settle();
now635 = await held635();
check('the next chapter and back: the same', now635.ok, now635.told);
// The text breaks into other lines on the return, so the line is known by its letters: the one under a point near the top of the view
const letterAtTop = () => page.locator(SCROLL).evaluate((el) => {
    const view = el.getBoundingClientRect(), paragraphs = [...el.querySelectorAll('.entry .commentary > p')];
    const at = document.caretRangeFromPoint(view.left + view.width / 2, view.top + 12);
    const n = paragraphs.findIndex((p) => p.contains(at.startContainer));
    at.setStart(paragraphs[n], 0);
    return { n, letters: at.toString().length };
});
/** How many lines below the top of the view that letter is now. */
const linesDown = ({ n, letters }) => page.locator(SCROLL).evaluate((el, [n, letters]) => {
    const p = el.querySelectorAll('.entry .commentary > p')[n], walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let t, left = letters; (t = walker.nextNode()); left -= t.length) {
        if (left >= t.length) continue;
        const range = document.createRange();
        range.setStart(t, left);
        range.setEnd(t, left + 1);
        return (range.getBoundingClientRect().top - el.getBoundingClientRect().top) / parseFloat(getComputedStyle(p).lineHeight);
    }
    return NaN;
}, [n, letters]);
/** Most of the way down the longest paragraph, where a place kept in pixels is furthest off. */
async function deepInTheLongest() {
    const dy = await page.locator(SCROLL).evaluate((el) => {
        const p = [...el.querySelectorAll('.entry .commentary > p')].reduce((a, b) => (b.textContent.length > a.textContent.length ? b : a)).getBoundingClientRect();
        return p.top + p.height * 0.8 - el.getBoundingClientRect().top;
    });
    await wheelPassage(dy);
    return letterAtTop();
}
async function dragRail(dx) {
    const handle = await page.locator('.rail-resize-handle').boundingBox();
    await page.mouse.move(handle.x + 2, 400);
    await page.mouse.down();
    await page.mouse.move(handle.x + 2 + dx, 400, { steps: 5 });
    await page.mouse.up();
    await settle();
}
const textSize = (size) => page.evaluate((size) => { document.documentElement.style.fontSize = size; }, size).then(settle);
for (const [what, change, undo] of [['the rail 160 px wider', () => dragRail(-160), () => dragRail(160)], ['the text at 125%', () => textSize('125%'), () => textSize('')]]) {
    const letter = await deepInTheLongest(), from = await linesDown(letter);
    await page.click('#next-chapter');
    await readerAt('John', 2);
    await waitPassage('catena-john-2-1-4');
    await change();
    await page.click('#prev-chapter');
    await readerAt('John', 1);
    await waitPassage('catena-john-1-1');
    await settle();
    const now = await linesDown(letter);
    check(`the next chapter and back, ${what} in between: within a line and a half of where it was`, Math.abs(now - from) <= 1.5, `${from.toFixed(1)} -> ${now.toFixed(1)} lines down the view`);
    await undo();
}
await wheelPassage(-20000);
await wheelPassage(900);
await paletteTo('isa 7:14', 'Isa', 7);
await page.goBack();
await readerAt('John', 1);
await waitPassage('catena-john-1-1');
await settle();
now635 = await held635();
check("the palette to Isaiah 7:14 and the browser's Back: the same", now635.ok, now635.told);
await followReference('John 1:14', 'John', 1);
now635 = await held635();
check('a cross-reference inside the chapter, to John 1:14: the same', now635.ok, now635.told);
for (const [verse, word] of [[1, 'beginning'], [3, 'things'], [5, 'darkness'], [9, 'light'], [12, 'power']]) {
    const at = await page.evaluate(([n, word]) => {
        const verse = document.querySelector(`.verse[data-verse="${n}"]`);
        verse.scrollIntoView({ block: 'center', behavior: 'instant' });
        const walker = document.createTreeWalker(verse, NodeFilter.SHOW_TEXT);
        for (let t; (t = walker.nextNode());) {
            const i = t.textContent.toLowerCase().indexOf(word);
            if (i < 0) continue;
            const range = document.createRange();
            range.setStart(t, i);
            range.setEnd(t, i + word.length);
            const r = range.getClientRects()[0];
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
    }, [verse, word]);
    await page.mouse.dblclick(at.x, at.y);
    await page.waitForFunction((w) => document.querySelector('.study-rail .rail-tab[aria-selected="true"]')?.textContent.toLowerCase().includes(w), word, { timeout: 10000 });
}
const lookups = await page.locator('.study-rail .rail-tab').allInnerTexts();
await page.locator('.study-rail .rail-tab', { hasText: 'Commentary' }).click({ timeout: 5000 }).catch(() => {});
await settle();
now635 = lookups.includes('Commentary') ? await held635() : { ok: false, told: 'the commentary has no tab any more' };
check('five words looked up: four tabs, the commentary still one of them, at the same line', lookups.length === 4 && now635.ok, `${lookups.join(' | ')}; ${now635.told}`);
await paletteTo('john 1:14', 'John', 1);
check('the palette to John 1:14, the commentary on show: it goes there', await waitPassage('catena-john-1-14'), await passageOnShow(page));

await page.goto(`${BASE}/read?book=Gen&chapter=1`);
await readerAt('Gen', 1);
await moveReader('Luke 1:70', 'Luke 1');
await openCommentary();
check('the passage picker to Luke 1:70 and then the commentary: it opens on that verse', await waitPassage('catena-luke-1-70'), await passageOnShow(page));
/** Whether the outline's row for the passage being read lies wholly in the panel's view, and has the focus. */
const currentRow = () => page.evaluate(() => {
    const row = document.querySelector('.commentary-panel .outline-row.current'), view = document.querySelector('.commentary-panel .passage-scroll').getBoundingClientRect();
    const r = row.getBoundingClientRect();
    return { id: row.dataset.entry, inView: r.top >= view.top - 1 && r.bottom <= view.bottom + 1, focus: document.activeElement === row, at: Math.round(r.top - view.top) };
});
await clickAt(`${PANEL} .passage-ref`);
await page.waitForFunction(() => document.activeElement?.closest('.outline-row'));
await page.keyboard.press('ArrowDown');
await page.keyboard.press('Control+k');
await page.waitForFunction(() => document.activeElement?.classList.contains('palette-input'), null, { timeout: 15000 });
await page.keyboard.press('Escape');
await settle();
const underPalette = await rowInFocus();
await page.keyboard.press('Escape');
await settle();
check('the palette opened over the outline: one Escape closes it and gives the focus back to the row, the next one closes the outline', underPalette === 'catena-luke-1-71' && await passageOnShow(page) === 'catena-luke-1-70' && await focusedRef(), `${underPalette}, then ${await passageOnShow(page)}`);
const outlines = [];
for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await settle();
    await wheelPassage(60);
    const from = await place();
    await clickAt(`${PANEL} .passage-ref`);
    await page.waitForSelector(`${PANEL} .passage-outline`);
    await settle();
    const row = await currentRow();
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${PANEL} .entry`);
    await settle();
    outlines.push({ width, row, back: same(from, await place()) && await focusedRef() });
}
check('at 1440, 390 and 320 the outline opens with Luke 1:70, its 29th row, in view and focused, and Escape goes back to the line being read, focus on the reference', outlines.every((o) => o.row.id === 'catena-luke-1-70' && o.row.inView && o.row.focus && o.back), JSON.stringify(outlines));
await page.setViewportSize({ width: 1440, height: 900 });

check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
console.log(`\nPhones, complete lines of excerpt text at the peek stop: ${phoneNumbers.join('; ')}`);

await ctx.close();
if (server) process.kill(-server.pid);
finish();
