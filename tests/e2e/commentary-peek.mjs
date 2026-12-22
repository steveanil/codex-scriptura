/**
 * Commentary at the phone sheet's peek stop (issue #566): how many complete
 * lines of commentary can be read, in every ordinary state, at three phone
 * sizes and three text sizes. Chrome phone emulation with emulated touch;
 * every state is reached by taps and a double-click on a word.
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
            line: document.querySelector('.commentary-panel .reader-line')?.textContent.replace(/\s+/g, ' ').trim() ?? '',
            tabs: document.querySelectorAll('.study-rail .rail-tab').length,
        };
    });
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
            const cdp = await ctx.newCDPSession(page);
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
    for (const [w, h, pct, animate] of [[360, 640, 100, true], [320, 568, 150, true], [320, 568, 150, false]]) {
        if (ctx) await ctx.close();
        ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: w, height: h } });
        page = await ctx.newPage();
        page.on('pageerror', (e) => pageErrors.push(String(e)));
        await (await ctx.newCDPSession(page)).send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * pct / 100), fixed: Math.round(13 * pct / 100) } });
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
        // A tap that begins on the scrim hides the rail
        const sheetTop = await page.locator('.study-rail').evaluate((el) => el.getBoundingClientRect().top);
        await tapAt(w / 2, Math.max(70, sheetTop / 2));
        await sleep(500);
        check(`[${at}] a tap on the scrim hides the rail`, await page.locator('.study-rail').count() === 0);
    }

    // Landscape keeps the 45vh peek of develop, for every tab: the 40% cap is for portrait only
    if (ctx) await ctx.close();
    ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: 640, height: 360 } });
    page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e)));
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
    step = 'landscape 640x360: Commentary';
    await load('Matt', 1);
    await openCommentary();
    await sleep(600);
    const com = await sheet();
    check('[640x360 landscape] Commentary at the peek stop is 45vh, as on develop', !com.full && Math.abs(com.h - com.want) <= 1, `${com.h.toFixed(1)}px, 45vh is ${com.want.toFixed(1)}px`);
} catch (e) {
    check(`the suite ran to the end`, false, `${step}: ${String(e).split('\n')[0]}`);
    if (page) {
        const shot = path.join(os.tmpdir(), `commentary-peek-failure-${Date.now()}.png`);
        await page.screenshot({ path: shot }).then(() => console.log(`screenshot: ${shot}`), () => {});
    }
}
check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
console.log(`\nPeek stop: ${report.join('; ')}`);
if (!noticeShown) console.log(`NOT MEASURED  the two uncovered-verse notice states (14 measurements, 42 checks): ${NOTICE_SKIPPED}`);
if (ctx) await ctx.close();
if (server) process.kill(-server.pid);
finish();
