/**
 * Commentary at the phone sheet's peek stop (issue #566): how many complete
 * lines of commentary can be read, in every ordinary state, at three phone
 * sizes and three text sizes. Chrome phone emulation with emulated touch;
 * every state is reached by taps and a double-click on a word. The states
 * built at 390x844 are then turned on their side, at four landscape sizes.
 * The grip between the sheet's stops is driven by keys, a plain click,
 * taps and drags (#592).
 *
 * Run with `pnpm test:e2e:commentary:peek` after static/data/ holds the
 * Catena. A complete line is a line box of excerpt text (`.commentary > p`,
 * from Range.getClientRects()) wholly inside the visible part of the
 * scroller, clipped by the sheet and the window, whose middle a hit test
 * gives to that paragraph. Lines are counted, never pixels.
 *
 * Text size is Chrome's own default font size (Page.setFontSizes), the
 * setting a person changes in the browser: 24px is 150%, 32px is 200%.
 */
import os from 'node:os';
import path from 'node:path';
import { BASE, ensureServer, launch, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker();
const pageErrors = [];
const PANEL = '.commentary-panel';

// width, height, text size, complete lines required, whether Scripture must keep 40% of the window
const ROWS = [
    [320, 568, 100, 3], [360, 640, 100, 3], [390, 844, 100, 5],
    [360, 640, 150, 2], [320, 568, 150, 2],
    [360, 640, 200, 1], [390, 844, 200, 1],
];
const P = {
    'Matthew 1:1': { book: 'Matt', ch: 1, id: 'catena-matt-1-1', word: [1, 'Abraham'], other: 12 },
    'John 1:1': { book: 'John', ch: 1, id: 'catena-john-1-1', word: [1, 'God'], other: 14 },
    'Luke 1:71': { book: 'Luke', ch: 1, id: 'catena-luke-1-71', word: [3, 'Theophilus'], other: 74 },
    'Matthew 5:14': { book: 'Matt', ch: 5, id: 'catena-matt-5-14', word: [1, 'mountain'], uncovered: 15 },
};
// "John 1:14 (1 of 2)" is the longest passage name in the Catena; it is named in the Go there line
const STATES = [
    ['one tab', 'Matthew 1:1'], ['one tab', 'John 1:1'], ['one tab', 'Luke 1:71'],
    ['three tabs', 'Matthew 1:1'],
    ['Follow off, Go there', 'Matthew 1:1'],
    ['uncovered-verse notice', 'Matthew 5:14'],
    ['Follow off, Go there naming John 1:14 (1 of 2)', 'John 1:1'],
    ['three tabs, Follow off, Go there', 'Matthew 1:1'],
    ['three tabs, uncovered-verse notice', 'Matthew 5:14'],
    ['three tabs, Follow off, Go there naming John 1:14 (1 of 2)', 'John 1:1'],
];
// The rule for the 320x568 states that have both a tab strip and a reader line (#566, decided 2026-12-22):
// four rows of 44px controls leave no room for three lines within the 40% Scripture limit, so there the
// sheet may grow past that limit up to its height before #566 (45vh) and no further, for at least two
// complete lines. Scripture there is at least what that 45vh peek left, computed from this window.
const COMBINED = new Set(['320x568 100% three tabs, Follow off, Go there', '320x568 100% three tabs, uncovered-verse notice', '320x568 100% three tabs, Follow off, Go there naming John 1:14 (1 of 2)']);

// Phones on their side: the same states at the default text size, at least two complete lines at 45vh.
// Wider phones on their side get the side rail, not the sheet.
const SIDE = [[568, 320], [640, 360], [667, 375], [736, 414]];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;

async function tapAt(x, y) { await page.touchscreen.tap(Math.round(x), Math.round(y)); }
async function tap(selector) {
    const el = page.locator(selector).first();
    await el.waitFor({ state: 'visible', timeout: 15000 }).catch(() => { throw new Error(`${selector} was not on show within 15 s`); });
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    if (!await el.evaluate((n, [x, y]) => n.contains(document.elementFromPoint(x, y)), [x, y])) throw new Error(`${selector} does not take a tap at its centre`);
    await tapAt(x, y);
}
async function load(book, ch) {
    await page.goto(`${BASE}/read?book=${book}&chapter=${ch}`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 120000 });
    // A dataset still installing shows a strip above the bar, which moves everything measured here
    await page.waitForSelector('.seed-progress-strip', { state: 'detached', timeout: 300000 }).catch(() => {
        throw new Error('the "Preparing your library" strip (.seed-progress-strip) was still on show after 5 minutes');
    });
    if (await page.locator('.wn-got-it').count()) {
        await page.click('.wn-got-it');
        await page.waitForSelector('.wn-overlay', { state: 'detached', timeout: 5000 }).catch(() => {});
    }
    await sleep(300);
    for (let i = 0; i < 3 && await page.locator('.study-rail').count(); i++) {
        if (await page.locator('.study-rail [aria-label="Rail options"]').count()) {
            await tap('.study-rail [aria-label="Rail options"]');
            await tap('.rail-menu button:text-is("Close all tabs")');
        } else await tap('.study-rail .rail-close');
        await sleep(300);
    }
}
async function openRail() {
    if (await page.locator('.study-rail').count() === 0) await tap('.rail-toggle-btn');
    await page.waitForSelector('.study-rail');
    await sleep(350);
}
/** A tap on the scrim above the sheet hides the rail and keeps its tabs. */
async function hideRail() {
    const top = await page.locator('.study-rail').evaluate((el) => el.getBoundingClientRect().top);
    await tapAt(page.viewportSize().width / 2, Math.max(70, top / 2));
    await page.waitForSelector('.study-rail', { state: 'detached', timeout: 5000 });
    await sleep(250);
}
async function openCommentary() {
    await openRail();
    if (await page.locator(PANEL).count() === 0) {
        if (await page.locator('.rail-empty-item:has-text("Commentary")').count()) await tap('.rail-empty-item:has-text("Commentary")');
        else {
            await tap('.study-rail [aria-label="Rail options"]');
            await tap('.rail-menu button:text-is("Open commentary")');
        }
    }
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 30000 });
    await sleep(300);
}
async function goPassage(id) {
    if (await page.locator(`${PANEL} .entry[data-entry="${id}"]`).count()) return;
    await tap(`${PANEL} .passage-ref`);
    const row = `${PANEL} .outline-row[data-entry="${id}"]`;
    await page.waitForSelector(row);
    await tap(row);
    await page.waitForSelector(`${PANEL} .entry[data-entry="${id}"]`, { timeout: 10000 });
    await sleep(300);
}
async function bringVerse(n) {
    await page.locator(`.reader-content .verse[data-verse="${n}"]`).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await sleep(300);
}
async function tapVerse(n) {
    await bringVerse(n);
    const p = await page.evaluate((n) => {
        const v = document.querySelector(`.reader-content .verse[data-verse="${n}"]`);
        // Plain text only: a name, a footnote callout or a shaded word opens something of its own
        for (const r of v.getClientRects()) {
            for (let x = r.left + 4; x < r.right - 4; x += 8) {
                const y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
                if (v.contains(hit) && !hit.closest('mark, a, button, sup, .dv, [role="button"]')) return { x, y };
            }
        }
        return null;
    }, n);
    if (!p) throw new Error(`verse ${n} takes no tap`);
    await tapAt(p.x, p.y);
    await sleep(400);
}
async function doubleClickWord(verse, word) {
    await bringVerse(verse);
    const p = await page.evaluate(([n, word]) => {
        const walk = document.createTreeWalker(document.querySelector(`.reader-content .verse[data-verse="${n}"]`), NodeFilter.SHOW_TEXT);
        for (let t; (t = walk.nextNode());) {
            const i = t.data.search(new RegExp(`\\b${word}\\b`));
            if (i < 0) continue;
            const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + word.length);
            const b = r.getClientRects()[0];
            return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
    }, [verse, word]);
    if (!p) throw new Error(`no "${word}" in verse ${verse}`);
    await page.mouse.dblclick(p.x, p.y);
    await page.waitForSelector('.study-rail .rail-tab', { timeout: 10000 });
}

/** A finger on the grip: a drag of dy, sent as the touch points a finger gives. */
let cdp;
async function touchDrag(dy) {
    const b = await page.locator('.study-rail .sheet-handle').boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy * i / 6 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

let step = '';
async function build(state, key) {
    const at = `building "${state}" on ${key}`;
    const p = P[key];
    step = `${at}: loading ${p.book} ${p.ch}`;
    await load(p.book, p.ch);
    if (state.startsWith('three tabs')) {
        step = `${at}: opening Who's here`;
        await openRail();
        await tap('.rail-empty-item:has-text("Who\'s here")');
        await sleep(400);
        await hideRail();
        step = `${at}: a word lookup by double-click`;
        await doubleClickWord(p.word[0], p.word[1]);
        await page.locator('.reader-content').evaluate((el) => { el.scrollTop = 0; });
    }
    step = `${at}: opening the commentary`;
    await openCommentary();
    await goPassage(p.id);
    if (state.includes('Go there')) {
        step = `${at}: Follow off`;
        await tap(`${PANEL} .follow-toggle`);
        await sleep(300);
        step = `${at}: hiding the rail`;
        await hideRail();
        step = `${at}: selecting a verse`;
        await tapVerse(state.includes('John 1:14') ? 14 : p.other);
        step = `${at}: reopening the rail`;
        await openRail();
    } else if (state.includes('notice')) {
        step = `${at}: hiding the rail`;
        await hideRail();
        step = `${at}: selecting a verse`;
        await tapVerse(p.uncovered);
        step = `${at}: reopening the rail`;
        await openRail();
    }
    step = `${at}: waiting for the passage`;
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 15000 });
    await sleep(700);
}

function measure() {
    return page.evaluate(() => {
        const sheet = document.querySelector('.study-rail'), scroller = document.querySelector('.commentary-panel .passage-scroll');
        const sh = sheet.getBoundingClientRect(), sc = scroller.getBoundingClientRect();
        const vTop = Math.max(sh.top, sc.top, 0), vBottom = Math.min(sh.bottom, sc.bottom, innerHeight);
        let complete = 0;
        for (const p of document.querySelectorAll('.commentary-panel .entry .commentary > p')) {
            const range = document.createRange();
            range.selectNodeContents(p);
            const lines = [];
            for (const r of [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top)) {
                const mid = (r.top + r.bottom) / 2;
                const line = lines.find((l) => mid > l.top && mid < l.bottom);
                if (line) Object.assign(line, { top: Math.min(line.top, r.top), bottom: Math.max(line.bottom, r.bottom), left: Math.min(line.left, r.left), right: Math.max(line.right, r.right) });
                else lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right });
            }
            for (const l of lines) {
                if (l.top < vTop - 0.5 || l.bottom > vBottom + 0.5) continue;
                if (p.contains(document.elementFromPoint((l.left + l.right) / 2, (l.top + l.bottom) / 2))) complete++;
            }
        }
        const header = document.querySelector('.reader-header').getBoundingClientRect();
        return {
            complete,
            peek: !sheet.classList.contains('sheet-full'),
            scripture: Math.round(sh.top - header.bottom),
            // What a 45vh peek, the height before #566, leaves above the sheet
            scripture45: Math.round(sh.bottom - 0.45 * innerHeight - header.bottom),
            vh: innerHeight,
            rootPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
            sheet: sh.height,
            line: document.querySelector('.commentary-panel .reader-line')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
            tabs: document.querySelectorAll('.study-rail .rail-tab').length,
        };
    });
}

/**
 * The sheet's controls as they lie on the screen: too small a target, a centre that a tap does not reach,
 * out of the window sideways, or on show in another order than the document's (which Tab and a screen
 * reader follow). A tab may be scrolled out of its strip, except the selected one. Chrome scrolls by whole
 * pixels, so at the strip's far end a tab can lie a fraction of one past its edge.
 */
function controls() {
    return page.evaluate(() => {
        const sheet = document.querySelector('.study-rail'), strip = sheet.querySelector('.rail-tabs')?.getBoundingClientRect();
        const all = [...sheet.querySelectorAll('.sheet-handle, .rail-header button, .rail-tab, .passage-bar button, .reader-line button')].map((el) => {
            const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            return { el, r, x, y, tab: el.matches('.rail-tab'), selected: el.getAttribute('aria-selected') === 'true', name: el.getAttribute('aria-label') ?? el.textContent.replace(/\s+/g, ' ').trim() };
        });
        const scrolledOut = (c) => c.tab && !c.selected && (c.x <= strip.left || c.x >= strip.right);
        // A tab's place in the row is the part of it the strip shows
        const inRow = (c) => c.tab ? { left: Math.min(Math.max(c.r.left, strip.left), strip.right), right: Math.min(Math.max(c.r.right, strip.left), strip.right) } : c.r;
        const past = (c, box, by = 0.5) => c.r.left < box.left - by || c.r.right > box.right + by;
        const top = (s) => { const el = sheet.querySelector(s); return el && Math.round(el.getBoundingClientRect().top); };
        return {
            names: all.map((c) => c.name),
            small: all.filter((c) => c.r.width < 43.5 || c.r.height < 43.5).map((c) => `${c.name} ${Math.round(c.r.width)}x${Math.round(c.r.height)}`),
            untappable: all.filter((c) => !scrolledOut(c) && !c.el.contains(document.elementFromPoint(c.x, c.y))).map((c) => c.name),
            outside: all.filter((c) => c.tab ? c.selected && past(c, strip, 1) : past(c, { left: 0, right: innerWidth })).map((c) => `${c.name} ${Math.round(c.r.left)}..${Math.round(c.r.right)}`),
            cut: [...sheet.querySelectorAll('.rail-tabs, .rail-header, .passage-bar')].filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => `${el.classList[0]} ${el.scrollHeight} tall in ${el.clientHeight}`),
            disordered: all.filter((c, i) => i && inRow(c).left < inRow(all[i - 1]).right - 0.5 && c.r.top < all[i - 1].r.bottom - 0.5).map((c) => c.name),
            wide: [document.scrollingElement, sheet, ...sheet.querySelectorAll('.rail-header, .rail-body, .commentary-panel, .passage-bar, .reader-line, .passage-scroll')]
                .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.tagName}.${el.classList[0] ?? ''} ${el.scrollWidth} in ${el.clientWidth}`),
            topRow: [top('.sheet-handle'), top('.rail-header'), top('.rail-tabs')].filter((t) => t !== null),
            barRow: [top('.passage-bar'), top('.reader-line')].filter((t) => t !== null),
            titleCut: (() => { const t = sheet.querySelector('.rail-title'); return t.scrollWidth > t.clientWidth; })(),
        };
    });
}
const faults = (c) => ['small', 'untappable', 'outside', 'cut', 'disordered', 'wide'].filter((k) => c[k].length).map((k) => `${k}: ${c[k].join(', ')}`).join('; ');
const oneRow = (tops) => tops.every((t) => t === tops[0]);

const sideReport = [];
/** The state on show, turned on its side at each landscape size: lines and height first, then real taps. */
async function onItsSide(state, key, id) {
    const at = (w, h) => `[${w}x${h} landscape, ${state}, ${key}]`;
    const counts = [];
    for (const [w, h] of SIDE) {
        step = `${at(w, h)}: measuring`;
        await page.setViewportSize({ width: w, height: h });
        await sleep(500);
        const m = await measure(), c = await controls();
        counts.push(m.complete);
        check(`${at(w, h)} at least 2 complete lines of commentary at the peek stop`, m.peek && m.complete >= 2, `${m.complete} complete lines`);
        check(`${at(w, h)} the sheet is 45vh`, Math.abs(m.sheet - 0.45 * h) <= 1, `${m.sheet.toFixed(1)}px, 45vh is ${(0.45 * h).toFixed(1)}px`);
        check(`${at(w, h)} every control is a 44px target that takes a tap at its centre, in the document's order, and nothing is wider than the window`, !faults(c), faults(c) || c.names.join(' | '));
    }
    sideReport.push(`${state} ${key}: ${counts.join(', ')}`);
    const read = () => page.evaluate(() => ({
        outline: document.querySelector('.commentary-panel .passage-ref')?.getAttribute('aria-expanded'),
        follow: document.querySelector('.commentary-panel .follow-toggle')?.getAttribute('aria-pressed'),
        entry: document.querySelector('.commentary-panel .entry')?.dataset.entry ?? null,
        line: !!document.querySelector('.commentary-panel .reader-line'),
    }));
    for (const [w, h] of SIDE) {
        const seen = [];
        const tapped = async (selector) => { await tap(selector); await sleep(300); const r = await read(); seen.push(JSON.stringify(r)); return r; };
        let ok = true;
        try {
            step = `${at(w, h)}: tapping`;
            await page.setViewportSize({ width: w, height: h });
            await sleep(500);
            ok = (await tapped(`${PANEL} .passage-ref`)).outline === 'true' && ok;
            const closed = await tapped(`${PANEL} .passage-ref`);
            ok = closed.outline === 'false' && closed.entry === id && ok;
            if (state.includes('Go there')) {
                // The panel moves to the reader's passage and the line goes; the outline brings both back
                const there = await tapped(`${PANEL} .go-there`);
                ok = there.entry !== id && !there.line && there.follow === 'false' && ok;
                await goPassage(id);
                const on = await tapped(`${PANEL} .follow-toggle`);
                ok = on.follow === 'true' && on.entry === there.entry && !on.line && ok;
                ok = (await tapped(`${PANEL} .follow-toggle`)).follow === 'false' && ok;
                await goPassage(id);
                ok = (await read()).line && ok;
            } else if (!state.includes('notice') || w === SIDE.at(-1)[0]) {
                // Turning Follow off takes the notice away for good, so there it is the last thing done
                ok = (await tapped(`${PANEL} .follow-toggle`)).follow === 'false' && ok;
                ok = (await tapped(`${PANEL} .follow-toggle`)).follow === 'true' && ok;
                if (!state.includes('notice')) await goPassage(id);
            }
        } catch (e) { ok = false; seen.push(String(e).split('\n')[0]); }
        check(`${at(w, h)} taps on the passage reference${state.includes('notice') && w !== SIDE.at(-1)[0] ? '' : ', Follow'}${state.includes('Go there') ? ' and Go there' : ''} do what they say`, ok, ok ? '' : seen.join(' '));
    }
}

/**
 * Whether the served Catena still leaves Matthew 5:15 uncovered, read from the app's own outline of
 * Matthew 5: the notice states need a verse of a covered chapter that no passage covers (#546). Once
 * the corpus covers it, those states cannot be built and are left out, said so, not passed.
 */
async function noticeVerseUncovered() {
    step = 'reading the Matthew 5 outline to see whether verse 15 is uncovered';
    await load('Matt', 5);
    await openCommentary();
    await tap(`${PANEL} .passage-ref`);
    await page.waitForSelector(`${PANEL} .outline-row[data-entry]`, { timeout: 15000 });
    const ids = await page.locator(`${PANEL} .outline-row[data-entry]`).evaluateAll((rows) => rows.map((r) => r.dataset.entry));
    const covers15 = ids.some((id) => {
        const m = /^catena-matt-5-(\d+)(?:-(\d+))?(?:_\d+)?$/.exec(id);
        return !!m && Number(m[1]) <= 15 && 15 <= Number(m[2] ?? m[1]);
    });
    if (covers15) return false;
    if (!ids.includes(P['Matthew 5:14'].id)) throw new Error(`Matthew 5:15 is uncovered but there is no passage ${P['Matthew 5:14'].id} to read from (${ids.join(', ')})`);
    return true;
}
const NOTICE_SKIPPED = 'the served Catena leaves no verse of Matthew 5 uncovered (#546), so the uncovered-verse notice cannot be shown';
let noticeShown = true;

const report = [];
let ctx = null;
try {
    let ctxPct = null;
    for (const [w, h, pct, need] of ROWS) {
        if (ctxPct !== pct) {
            if (ctx) await ctx.close();
            ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: w, height: h } });
            page = await ctx.newPage();
            page.on('pageerror', (e) => pageErrors.push(String(e)));
            cdp = await ctx.newCDPSession(page);
            await cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * pct / 100), fixed: Math.round(13 * pct / 100) } });
            // A profile keeps what earlier suites left: a split, another translation
            step = 'opening the reader on KJV, solo';
            await openReader(page);
            if (ctxPct === null) {
                noticeShown = await noticeVerseUncovered();
                if (!noticeShown) console.log(`NOT MEASURED  the states "uncovered-verse notice" and "three tabs, uncovered-verse notice", in every row: ${NOTICE_SKIPPED}`);
            }
            ctxPct = pct;
        }
        await page.setViewportSize({ width: w, height: h });
        for (const [state, key] of STATES) {
            if (!noticeShown && state.includes('notice')) continue;
            const at = `${w}x${h} ${pct}%`;
            const name = `${at} ${state}`;
            await build(state, key);
            const m = await measure();
            const wantLine = state.includes('Go there') ? 'Go there' : state.includes('notice') ? 'Nothing in this commentary covers verse 15' : '';
            const setUp = m.rootPx === 16 * pct / 100 && m.peek && m.tabs === (state.startsWith('three tabs') ? 3 : 0) && (wantLine ? m.line.includes(wantLine) : m.line === '');
            check(`[${name}, ${key}] the state is set up: root ${16 * pct / 100}px, sheet at peek, the reader line as named`, setUp, `root ${m.rootPx}px, peek ${m.peek}, ${m.tabs} tabs, line "${m.line}"`);
            const min = COMBINED.has(name) ? 2 : need;
            check(`[${name}, ${key}] at least ${min} complete line${min > 1 ? 's' : ''} of commentary at the peek stop${COMBINED.has(name) ? ' (tab strip and reader line: the 45vh rule)' : ''}`, m.complete >= min, `${m.complete} complete lines`);
            const pctScripture = Math.round(1000 * m.scripture / m.vh) / 10;
            if (COMBINED.has(name)) check(`[${name}] Scripture keeps at least what the 45vh peek left (${m.scripture45}px)`, m.scripture >= m.scripture45, `${m.scripture}px, ${pctScripture}%`);
            else if (pct === 100) check(`[${name}] Scripture keeps at least 40% of the window above the sheet`, m.scripture >= 0.4 * m.vh - 0.5, `${m.scripture}px, ${pctScripture}%`);
            else check(`[${name}] some Scripture stays above the sheet`, m.scripture > 40, `${m.scripture}px, ${pctScripture}%`);
            report.push(`${name} ${key}: ${m.complete} lines, Scripture ${pctScripture}%`);
            if (w === 390 && pct === 100) {
                await onItsSide(state, key, P[key].id);
                await page.setViewportSize({ width: w, height: h });
            }
        }
    }

    // Reading continuity between the stops (#566): the lemma shows at the full stop only, and the line being
    // read stays where it was when the stop changes, by grip taps and by drags, also where the browser cannot
    // animate the sheet to its content height and it changes at once. A tap on the grip is never taken by
    // the scrim the sheet uncovers, and a tap that begins on the scrim still hides the rail.
    const firstLine = () => page.evaluate(() => {
        const rail = document.querySelector('.study-rail');
        if (!rail) return { stop: 'hidden' };
        const sc = document.querySelector('.commentary-panel .passage-scroll');
        const sh = rail.getBoundingClientRect(), sr = sc.getBoundingClientRect();
        const vTop = Math.max(sh.top, sr.top), vBottom = Math.min(sh.bottom, sr.bottom);
        const ps = [...document.querySelectorAll('.commentary-panel .entry .commentary > p')];
        for (let k = 0; k < ps.length; k++) {
            const range = document.createRange();
            range.selectNodeContents(ps[k]);
            const tops = [];
            for (const r of [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top)) {
                if (!tops.some((t) => Math.abs(t.mid - (r.top + r.bottom) / 2) < r.height / 2)) tops.push({ top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 });
            }
            const i = tops.findIndex((t) => t.top >= vTop - 0.5 && t.bottom <= vBottom + 0.5);
            if (i >= 0) {
                const lemma = document.querySelector('.commentary-panel .lemma');
                return { stop: rail.classList.contains('sheet-full') ? 'full' : 'peek', p: k, line: i, offset: Math.round(tops[i].top - vTop), scrollTop: Math.round(sc.scrollTop), lemmaInView: !!lemma && lemma.offsetHeight > 0 && lemma.getBoundingClientRect().top >= vTop - 0.5, lemmaOpened: !!lemma?.classList.contains('open') };
            }
        }
        return { stop: 'no line' };
    });
    const show = (l) => l.p === undefined ? l.stop : `${l.stop} p${l.p}.${l.line} at ${l.offset}px, scroll ${l.scrollTop}`;
    const same = (a, b) => a.p === b.p && a.line === b.line && Math.abs(a.offset - b.offset) <= 1;
    async function dragGrip(dy) {
        const g = await page.locator('.study-rail .sheet-handle').boundingBox();
        const x = g.x + g.width / 2, y = g.y + g.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + dy, { steps: 6 });
        await page.mouse.up();
        await sleep(700);
    }
    async function gripTap() { await tap('.study-rail .sheet-handle'); await sleep(700); }
    async function wheel(dy) {
        const b = await page.locator(`${PANEL} .passage-scroll`).boundingBox();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, dy / 4); await sleep(100); }
        await sleep(500);
    }

    // The grip (#592): a tap, Enter, Space and a plain click each move the sheet once, a drag moves it a stop
    // and the click a mouse drag ends in does not take it back. The sheet is watched for a second after each.
    const onKey = (key) => async () => { await page.locator('.study-rail .sheet-handle').focus(); await page.keyboard.press(key); };
    async function gripMove(at, what, act, to) {
        await page.evaluate(() => {
            const rail = document.querySelector('.study-rail');
            const now = () => rail.classList.contains('sheet-full') ? 'full' : 'peek';
            window.__stops = [now()];
            window.__watch?.disconnect();
            window.__watch = new MutationObserver(() => { if (window.__stops.at(-1) !== now()) window.__stops.push(now()); });
            window.__watch.observe(rail, { attributes: true, attributeFilter: ['class'] });
        });
        await act();
        await sleep(1000);
        const r = await page.evaluate(() => {
            const g = document.querySelector('.study-rail .sheet-handle'), lemma = document.querySelector('.commentary-panel .lemma');
            const box = lemma?.getBoundingClientRect();
            return {
                stops: window.__stops, expanded: g?.getAttribute('aria-expanded'), name: g?.getAttribute('aria-label'), focused: !!g && document.activeElement === g,
                quoted: !!box && box.height > 0 && lemma.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 8)),
            };
        });
        const from = to === 'full' ? 'peek' : 'full';
        check(`[${at}] ${what} moves the sheet from ${from} to ${to}, once, and the grip says so`, r.stops.join() === `${from},${to}` && r.expanded === String(to === 'full') && r.name === 'Study rail at full height', `${r.stops.join(' > ')}, aria-expanded ${r.expanded}, "${r.name}"`);
        return r;
    }
    /** A press with a pen, moved by each dy in turn before it is let go. */
    async function penPress(...dys) {
        const b = await page.locator('.study-rail .sheet-handle').boundingBox();
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2, button: 'left', clickCount: 1, pointerType: 'pen' };
        await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', buttons: 1 });
        for (const dy of dys) await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', buttons: 1, y: at.y + dy });
        await cdp.send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', buttons: 0, y: at.y + dys.at(-1) });
    }
    async function mouseOutAndBack() {
        const b = await page.locator('.study-rail .sheet-handle').boundingBox();
        const x = b.x + b.width / 2, y = b.y + b.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + (y > 200 ? -120 : 120), { steps: 6 });
        await page.mouse.move(x, y + 5, { steps: 6 });
        await page.mouse.up();
    }
    async function gripChecks(at) {
        for (const [what, act] of [['Enter', onKey('Enter')], ['Space', onKey('Space')], ['a click with no press', () => page.evaluate(() => document.querySelector('.study-rail .sheet-handle').click())], ['a tap', () => tap('.study-rail .sheet-handle')], ['a tap that wobbles by 8px', () => touchDrag(-8)],
            // Under 40px is a press, not a drag, whatever pressed it; a mouse taken out and back ends as one
            ['a mouse press that moves 20px', () => dragGrip(-20)], ['a pen press that moves 20px', () => penPress(-10, -20)], ['a mouse taken out and back', mouseOutAndBack]]) {
            for (const to of ['full', 'peek']) {
                const r = await gripMove(at, what, act, to);
                if (what === 'Enter' || what === 'Space') check(`[${at}] focus stays on the grip after ${what} to ${to}`, r.focused);
                if (what === 'Enter' && to === 'full') check(`[${at}] after Enter to the full stop the quoted verse is on show`, r.quoted);
            }
        }
        for (const [what, drag] of [['a mouse drag', dragGrip], ['a touch drag', touchDrag]]) {
            for (const to of ['full', 'peek']) await gripMove(at, what, () => drag(to === 'full' ? -120 : 120), to);
        }
        // A touch drag ends in no click, so the next key press must not be taken for one
        await gripMove(at, 'a touch drag', () => touchDrag(-120), 'full');
        await gripMove(at, 'Enter after a touch drag', onKey('Enter'), 'peek');
        await page.locator('.study-rail [aria-label="Rail options"]').focus();
        await page.keyboard.press('Shift+Tab');
        await sleep(200);
        const ring = await page.evaluate(() => {
            const g = document.querySelector('.study-rail .sheet-handle'), sheet = document.querySelector('.study-rail').getBoundingClientRect();
            const el = [g, ...g.querySelectorAll('*')].find((e) => getComputedStyle(e).boxShadow !== 'none');
            const r = el?.getBoundingClientRect();
            // The ring reaches 4px out from its box, and the sheet clips what is past its own edge
            return { focused: document.activeElement === g, drawn: !!el, clipped: !!r && (r.left - 4 < sheet.left || r.right + 4 > sheet.right || r.top - 4 < sheet.top) };
        });
        check(`[${at}] reached with Shift+Tab, the grip has a focus ring and the sheet clips none of it`, ring.focused && ring.drawn && !ring.clipped, JSON.stringify(ring));
    }
    /** Tab from the grip: Rail options, then the close button. Which edges of each one's focus ring the sheet clips. */
    async function headerRings() {
        await page.locator('.study-rail .sheet-handle').focus();
        const seen = [];
        for (const want of ['Rail options', 'Close']) {
            await page.keyboard.press('Tab');
            await sleep(200);
            seen.push(await page.evaluate((want) => {
                const b = document.activeElement, sheet = document.querySelector('.study-rail').getBoundingClientRect();
                const el = [b, ...b.querySelectorAll('*')].find((e) => getComputedStyle(e).boxShadow !== 'none'), r = el?.getBoundingClientRect();
                const clipped = r ? [['top', r.top - 4 < sheet.top], ['left', r.left - 4 < sheet.left], ['right', r.right + 4 > sheet.right]].filter(([, c]) => c).map(([side]) => side) : ['no ring'];
                return { name: b.getAttribute('aria-label'), ok: b.getAttribute('aria-label')?.startsWith(want) && !clipped.length, clipped };
            }, want));
        }
        return seen;
    }
    for (const [w, h, pct, animate] of [[360, 640, 100, true], [320, 568, 150, true], [320, 568, 150, false]]) {
        if (ctx) await ctx.close();
        ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: w, height: h } });
        page = await ctx.newPage();
        page.on('pageerror', (e) => pageErrors.push(String(e)));
        cdp = await ctx.newCDPSession(page);
        await cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * pct / 100), fixed: Math.round(13 * pct / 100) } });
        step = 'opening the reader on KJV, solo';
        await openReader(page);
        await build('Follow off, Go there', 'Matthew 1:1');
        if (!animate) await page.addStyleTag({ content: '.study-rail { interpolate-size: numeric-only !important; }' });
        const at = `${w}x${h} ${pct}%, the sheet ${animate ? 'animated' : 'changing at once'}`;
        // Scrolled into the passage
        await wheel(600);
        const was = await firstLine();
        const steps = [];
        for (const [what, move, stop] of [['grip tap', gripTap, 'full'], ['grip tap', gripTap, 'peek'], ['drag up', () => dragGrip(-120), 'full'], ['drag down', () => dragGrip(120), 'peek']]) {
            await move();
            const now = await firstLine();
            steps.push(`${what}: ${show(now)}`);
            check(`[${at}] scrolled: after a ${what} the sheet is at ${stop} and the line being read is where it was`, now.stop === stop && same(now, was), `${show(was)} then ${show(now)}`);
        }
        // At the top of the passage: going to the full stop the lemma appears above the text, and coming back
        // to the peek the text is where it was
        await wheel(-20000);
        const top = await firstLine();
        await gripTap();
        const full = await firstLine();
        check(`[${at}] at the top: the full stop shows the lemma, still clamped, above the passage's first line, nothing scrolled`, full.stop === 'full' && full.scrollTop === 0 && full.lemmaInView && !full.lemmaOpened && full.p === top.p && full.line === top.line, `${show(top)} then ${show(full)}, lemma in view ${full.lemmaInView}, opened by the tap ${full.lemmaOpened}`);
        await dragGrip(120);
        const back = await firstLine();
        check(`[${at}] at the top: back at the peek stop the first line is where it was`, back.stop === 'peek' && same(back, top), `${show(top)} then ${show(back)}`);
        // The keys and gestures do not depend on the text size: once animated, once changing at once
        if (pct === 100 || !animate) await gripChecks(at);
        // A tap that begins on the scrim hides the rail
        const sheetTop = await page.locator('.study-rail').evaluate((el) => el.getBoundingClientRect().top);
        await tapAt(w / 2, Math.max(70, sheetTop / 2));
        await sleep(500);
        check(`[${at}] a tap on the scrim hides the rail`, await page.locator('.study-rail').count() === 0);
    }

    // On its side the peek is 45vh for every tab, as on develop (the 40% cap is for portrait only), and the
    // grip, the header and the tab strip share a row, at both stops
    if (ctx) await ctx.close();
    ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: 640, height: 360 } });
    page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    cdp = await ctx.newCDPSession(page);
    step = 'landscape 640x360: opening the reader on KJV, solo';
    await openReader(page);
    step = 'landscape 640x360: Who\'s here';
    await load('Matt', 1);
    await openRail();
    await tap('.rail-empty-item:has-text("Who\'s here")');
    await sleep(600);
    const sheet = () => page.locator('.study-rail').evaluate((el) => ({ h: el.getBoundingClientRect().height, want: 0.45 * innerHeight, full: el.classList.contains('sheet-full') }));
    const who = await sheet();
    check('[640x360 landscape] Who\'s here at the peek stop is 45vh, as on develop', !who.full && Math.abs(who.h - who.want) <= 1, `${who.h.toFixed(1)}px, 45vh is ${who.want.toFixed(1)}px`);
    let c = await controls();
    check('[640x360 landscape] Who\'s here: the grip and the header share one row', c.topRow.length === 2 && oneRow(c.topRow) && !faults(c), `tops ${c.topRow.join(', ')}; ${faults(c) || 'no faults'}`);

    // The longest passage name in the bar, with the reader line naming another book
    step = 'landscape: reading John 1:14 (1 of 2) with the reader at 1 Thessalonians 5';
    await load('John', 1);
    await openCommentary();
    await sleep(300);
    const com = await sheet();
    check('[640x360 landscape] Commentary at the peek stop is 45vh, as on develop', !com.full && Math.abs(com.h - com.want) <= 1, `${com.h.toFixed(1)}px, 45vh is ${com.want.toFixed(1)}px`);
    await goPassage('catena-john-1-14');
    await tap(`${PANEL} .follow-toggle`);
    await sleep(300);
    await hideRail();

    // The longest name with the least room: a smaller window, and text at 200%. The sheet is 45vh, except that
    // under 20em wide (568px at 200%) it may take what its rows and the scroller's 72px need, and no more.
    step = 'landscape: John 1:14 (1 of 2) with John 1:1 selected';
    await tapVerse(1);
    await openRail();
    const text = (pct) => cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * pct / 100), fixed: Math.round(13 * pct / 100) } });
    for (const [w, h, pct, need] of [[480, 320, 100, 2], [568, 320, 200, 1], [736, 414, 200, 1]]) {
        const at = `[${w}x${h} landscape, ${pct}% text, John 1:14 (1 of 2) with John 1:1 selected]`;
        step = at;
        await text(pct);
        await page.setViewportSize({ width: w, height: h });
        await sleep(600);
        const m = await measure();
        c = await controls();
        const rows = await page.locator('.study-rail').evaluate((el) => el.clientTop + ['.rail-header', '.passage-bar'].reduce((sum, s) => sum + el.querySelector(s).getBoundingClientRect().height, 0));
        const want = Math.max(0.45 * h, w < 20 * m.rootPx ? rows + 72 : 0);
        check(`${at} the state is set up`, m.peek && m.rootPx === 16 * pct / 100 && m.line === 'Selected: John 1:1. Go there', `root ${m.rootPx}px, "${m.line}"`);
        check(`${at} nothing passes the window's edge and every control takes a tap at its centre`, !faults(c), faults(c));
        check(`${at} at least ${need} complete line${need > 1 ? 's' : ''}, and the sheet is ${want > 0.45 * h ? 'as tall as its rows and 72px of text' : '45vh'}`, m.complete >= need && Math.abs(m.sheet - want) <= 1, `${m.complete} complete lines, ${m.sheet.toFixed(1)}px, wanted ${want.toFixed(1)}px`);
        const go = await page.locator(`${PANEL} .go-there`).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        await tapAt(go.x, go.y);
        await sleep(400);
        const entry = await page.evaluate(() => document.querySelector('.commentary-panel .entry')?.dataset.entry ?? null);
        check(`${at} a tap on Go there goes there`, entry === 'catena-john-1-1', String(entry));
        await text(100);
        await sleep(300);
        await goPassage('catena-john-1-14');
    }
    await page.setViewportSize({ width: 640, height: 360 });
    await sleep(500);
    await hideRail();
    await tap('#book-selector-toggle');
    await page.locator('.passage-picker .picker-input').waitFor({ timeout: 5000 });
    await page.locator('.passage-picker .picker-input').pressSequentially('1 Thessalonians 5');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.reader-content .verse[data-osis^="1Thess.5."]', { timeout: 30000 });
    await sleep(500);
    await openRail();
    await page.waitForSelector(`${PANEL} .entry`, { timeout: 15000 });
    const bar = await page.locator(`${PANEL} .passage-bar .ref-name`).textContent();
    const words = await page.locator(`${PANEL} .reader-line`).textContent();
    check('[landscape, the longest names] the state is set up', bar === 'John 1:14 (1 of 2)' && words.includes('Reader is at 1 Thessalonians 5.'), `"${bar}", "${words}"`);
    for (const [w, h] of SIDE) {
        const at = `[${w}x${h} landscape, John 1:14 (1 of 2) with the reader at 1 Thessalonians 5]`;
        step = at;
        await page.setViewportSize({ width: w, height: h });
        await sleep(500);
        const m = await measure();
        c = await controls();
        const cut = await page.locator(`${PANEL} .ref-name`).evaluate((el) => el.scrollWidth > el.clientWidth);
        check(`${at} at least 2 complete lines at 45vh, the passage's name whole, nothing wider than the window`, m.peek && m.complete >= 2 && Math.abs(m.sheet - 0.45 * h) <= 1 && !cut && !faults(c), `${m.complete} complete lines, ${m.sheet.toFixed(1)}px, name ${cut ? 'cut' : 'whole'}; ${faults(c) || 'no faults'}`);
        check(`${at} the bar and the reader line share one row`, c.barRow.length === 2 && oneRow(c.barRow), `tops ${c.barRow.join(', ')}`);
    }

    // Both stops with every row there is, moved by a finger on the grip
    await page.setViewportSize({ width: 568, height: 320 });
    await build('three tabs, Follow off, Go there', 'Matthew 1:1');
    for (const [what, act, to] of [['a touch drag', () => touchDrag(-60), 'full'], ['a touch drag', () => touchDrag(60), 'peek'], ['a tap', () => tap('.study-rail .sheet-handle'), 'full'], ['a tap', () => tap('.study-rail .sheet-handle'), 'peek']]) {
        step = `568x320 landscape: ${what} to ${to}`;
        await gripMove('568x320 landscape, three tabs, Follow off, Go there', what, act, to);
        c = await controls();
        const box = await sheet();
        check(`[568x320 landscape, three tabs, Follow off, Go there] at the ${to} stop the grip, header and tabs share a row with the title whole, and the bar and the line another`, c.topRow.length === 3 && oneRow(c.topRow) && c.barRow.length === 2 && oneRow(c.barRow) && !c.titleCut && !faults(c) && Math.abs(box.h - (to === 'full' ? 320 - 56 - 48 : box.want)) <= 1, `tops ${c.topRow.join(', ')} and ${c.barRow.join(', ')}, title ${c.titleCut ? 'cut' : 'whole'}, sheet ${box.h.toFixed(1)}px; ${faults(c) || 'no faults'}`);
    }
    // Settings, Density changes the height of a list's rows; the app says it on the root element
    for (const density of ['compact', 'relaxed']) {
        for (const to of ['peek', 'full']) {
            step = `568x320 landscape: ${density} density at ${to}`;
            await page.evaluate((d) => { document.documentElement.dataset.density = d; }, density);
            if ((await sheet()).full !== (to === 'full')) await tap('.study-rail .sheet-handle');
            await sleep(600);
            c = await controls();
            const box = await sheet();
            check(`[568x320 landscape, three tabs, Follow off, Go there] ${density} density, ${to} stop: both rows keep their height and cut nothing off`, c.topRow.length === 3 && oneRow(c.topRow) && c.barRow.length === 2 && oneRow(c.barRow) && !faults(c) && Math.abs(box.h - (to === 'full' ? 320 - 56 - 48 : box.want)) <= 1, `tops ${c.topRow.join(', ')} and ${c.barRow.join(', ')}, sheet ${box.h.toFixed(1)}px; ${faults(c) || 'no faults'}`);
        }
    }
    await page.evaluate(() => { document.documentElement.dataset.density = 'normal'; });
    await tap('.study-rail .sheet-handle');
    await sleep(600);
    const rings = await headerRings();
    check('[568x320 landscape] reached with Tab, Rail options and Close have a focus ring and the sheet clips none of it', rings.every((r) => r.ok), rings.map((r) => `${r.name}: ${r.clipped.join(', ') || 'whole'}`).join('; '));
    // Beside the strip a short title leaves the menu's button near the left edge
    step = '568x320 landscape: the rail menu on the Abraham tab';
    await page.locator('.study-rail .rail-tab', { hasText: 'Abraham' }).tap();
    await sleep(300);
    await tap('.study-rail [aria-label="Rail options"]');
    await sleep(200);
    const items = await page.locator('.rail-menu button').evaluateAll((all) => all.map((b) => {
        const r = b.getBoundingClientRect();
        return { name: b.textContent, left: Math.round(r.left), right: Math.round(r.right), reached: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
    }));
    check('[568x320 landscape, three tabs, Abraham in front] the rail menu opens inside the window and every item takes a tap', items.length === 3 && items.every((i) => i.left >= 0 && i.right <= 568 && i.reached), items.map((i) => `${i.name} ${i.left}..${i.right}${i.reached ? '' : ' not reached'}`).join(', '));
    await tap('.rail-menu button:text-is("Hide rail, keep tabs")');
    await sleep(300);
    check('[568x320 landscape] a tap on the menu\'s last item does what it says', await page.locator('.study-rail').count() === 0);

    // Four tabs, the most the rail holds, are wider than the strip: the selected one is brought into view when
    // it is chosen, opened or the phone is turned, and a strip scrolled by hand stays where it was put
    step = '568x320 landscape: opening four tabs';
    await load('Matt', 1);
    await openRail();
    await tap('.rail-empty-item:has-text("Who\'s here")');
    await sleep(300);
    await hideRail();
    await doubleClickWord(1, 'Abraham');
    await sleep(300);
    await hideRail();
    await doubleClickWord(1, 'generation');
    await openCommentary();
    await sleep(400);
    const strip = () => page.evaluate(() => {
        const el = document.querySelector('.rail-tabs'), s = el.getBoundingClientRect(), t = el.querySelector('[aria-selected="true"]'), r = t.getBoundingClientRect();
        return { tabs: el.children.length, selected: t.querySelector('.rail-tab-title').textContent, seen: r.left >= s.left - 1 && r.right <= s.right + 1 && t.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), at: `${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(s.left)}..${Math.round(s.right)}`, scroll: Math.round(el.scrollLeft), most: el.scrollWidth - el.clientWidth };
    });
    const four = '[568x320 landscape, four tabs]';
    let s = await strip();
    c = await controls();
    check(`${four} the commentary, opened last, has its tab in view, and it takes a tap at its centre`, s.tabs === 4 && s.selected === 'Commentary' && s.seen && !faults(c), `${s.selected} ${s.at}; ${faults(c) || 'no faults'}`);
    // By exactly what is left to scroll: a wheel past the strip's start is Chrome's gesture for going back
    const scrollStrip = async (to) => {
        const b = await page.locator('.study-rail .rail-tabs').boundingBox(), now = await strip();
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.mouse.wheel(to === 'start' ? -now.scroll : now.most - now.scroll, 0);
        await sleep(400);
    };
    step = `${four}: scrolling the strip by hand`;
    await scrollStrip('start');
    const put = await strip();
    // The commentary saves its place in its tab once its own scroll rests, which must not move the strip
    await wheel(60);
    await sleep(400);
    s = await strip();
    check(`${four} a strip scrolled by hand to its start stays there while the commentary is read`, put.most > 20 && put.scroll === 0 && s.scroll === 0, `scrolled to ${put.scroll} of ${put.most}, then ${s.scroll}`);
    const tapTab = async (name) => {
        const p = await page.locator('.study-rail .rail-tab', { hasText: name }).evaluate((el) => { const r = el.getBoundingClientRect(), box = el.parentElement.getBoundingClientRect(); return { x: (Math.max(r.left, box.left) + Math.min(r.right, box.right)) / 2, y: r.top + r.height / 2 }; });
        await tapAt(p.x, p.y);
        await sleep(400);
        return strip();
    };
    step = `${four}: tapping tabs`;
    s = await tapTab('Who\'s here');
    check(`${four} a tap on Who's here selects it, in view`, s.selected === 'Who\'s here' && s.seen, `${s.selected} ${s.at}`);
    await scrollStrip('end');
    s = await tapTab('Commentary');
    check(`${four} and one on Commentary, after a scroll by hand, selects that, in view`, s.selected === 'Commentary' && s.seen, `${s.selected} ${s.at}`);
    for (const [w, h] of [[320, 480], ...SIDE]) {
        const at = w < 480 ? '[480x320 landscape, four tabs]' : `[${w}x${h} landscape, four tabs]`;
        step = `${at}: turning`;
        await page.setViewportSize({ width: Math.min(w, h), height: Math.max(w, h) });
        await sleep(400);
        const upright = await strip();
        await page.setViewportSize({ width: Math.max(w, h), height: Math.min(w, h) });
        await sleep(500);
        s = await strip();
        c = await controls();
        check(`${at} turned from portrait, the selected tab is in view both ways and takes a tap at its centre`, upright.seen && s.seen && s.selected === 'Commentary' && !faults(c), `portrait ${upright.at}, landscape ${s.at}; ${faults(c) || 'no faults'}`);
    }
} catch (e) {
    check(`the suite ran to the end`, false, `${step}: ${String(e).split('\n')[0]}`);
    if (page) {
        const shot = path.join(os.tmpdir(), `commentary-peek-failure-${Date.now()}.png`);
        await page.screenshot({ path: shot }).then(() => console.log(`screenshot: ${shot}`), () => {});
    }
}
check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
console.log(`\nPeek stop: ${report.join('; ')}`);
console.log(`\nLandscape, complete lines at ${SIDE.map((s) => s.join('x')).join(', ')}: ${sideReport.join('; ')}`);
if (!noticeShown) console.log(`NOT MEASURED  the two uncovered-verse notice states (22 measurements, 74 checks): ${NOTICE_SKIPPED}`);
if (ctx) await ctx.close();
if (server) process.kill(-server.pid);
finish();
