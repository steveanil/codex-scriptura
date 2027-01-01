/**
 * The Study Rail is bounded by its own pane, not by the window. Beside the
 * text it leaves the pane a reading column of at least 20rem (320px at the
 * default size, padding included). A pane too narrow for
 * that and the rail's 320px minimum gets the rail laid over its text, inside
 * the pane, with its close button reachable. The saved width never changes
 * unless the reader drags the handle.
 *
 * Run with `pnpm test:e2e:rail-width`. Needs system Chrome (CHROME_PATH to
 * override). Desktop sizes only; the phone sheet is
 * covered by the commentary suites.
 */
import { atRest, BASE, ensureServer, launch, makeChecker, openReader, settingsSaved } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 396 });
const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

/** Wait until everything measured here has stopped moving: the sidebar, the panes, their text and the rail. */
const settle = () => atRest(page, '.sidebar, .panes-row, .pane-wrapper, .reader-content, .study-rail');
const pane = (i) => page.locator('.pane-wrapper').nth(i);
const RAIL_MIN = 320;

const savedWidth = () => page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    try {
        const rec = await new Promise((res) => { const r = db.transaction('settings').objectStore('settings').get('default'); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); });
        return rec?.studyRailWidth ?? 360;
    } finally { db.close(); }
});

/** Pane, body, rail and text boxes for pane i, and the minimum column in px at the current root size. */
const measure = (i) => page.evaluate((i) => {
    const pw = document.querySelectorAll('.pane-wrapper')[i];
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return { pane: box(pw), body: box(pw.querySelector('.reader-body')), rail: box(pw.querySelector('.study-rail')), text: box(pw.querySelector('.reader-content')), minColumn: 20 * rem };
}, i);

const inside = (a, b) => a.left >= b.left - 0.5 && a.right <= b.right + 0.5 && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
const r0 = (n) => Math.round(n);

async function openRail(i) {
    const solo = await page.locator('.pane-extra').count() === 0;
    const toggle = solo ? page.locator('#study-rail-toggle') : pane(i).locator('.pane-header .rail-toggle-btn');
    if (await pane(i).locator('.study-rail').count() === 0) await toggle.click();
    await pane(i).locator('.study-rail').waitFor({ timeout: 5000 });
    await settle();
}

/** A real click at the centre of pane i's rail close button, after a hit test there. */
async function clickClose(i) {
    const btn = pane(i).locator('.study-rail .rail-header button[aria-label^="Close"]').last();
    const p = await btn.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, ok: !!hit && el.contains(hit), got: hit ? `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}` : 'nothing' };
    });
    if (p.ok) await page.mouse.click(p.x, p.y);
    await settle();
    return { ...p, closed: await pane(i).locator('.study-rail').count() === 0 };
}

/** Drag the rail's handle from 2px inside its left edge to x, and wait for the width it is let go at to be saved. */
async function dragHandleTo(i, x) {
    const r = (await measure(i)).rail;
    const y = r.top + r.height / 2;
    await page.mouse.move(r.left + 2, y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 10 });
    await page.mouse.up();
    await settle();
    const shown = (await measure(i)).rail.width;
    for (const until = Date.now() + 5000; Math.abs(await savedWidth() - shown) > 1 && Date.now() < until;) await page.waitForTimeout(100);
}

async function setSoloWidth(target) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle();
    await openRail(0);
    for (let k = 0; k < 2; k++) {
        const r = (await measure(0)).rail;
        if (Math.abs(r.width - target) < 1) break;
        await dragHandleTo(0, r.left + 2 - (target - r.width));
    }
    return (await measure(0)).rail.width;
}

/** Every check for pane i with its rail open, then a click on its close button. */
async function checkPane(where, i) {
    const m = await measure(i);
    const wide = m.body.width >= RAIL_MIN + m.minColumn;
    const at = `${where}, pane ${i + 1} (${r0(m.body.width)}px)`;
    check(`${at}: the rail lies inside its pane`, inside(m.rail, m.pane), `rail ${r0(m.rail.left)}..${r0(m.rail.right)}, pane ${r0(m.pane.left)}..${r0(m.pane.right)}`);
    if (wide) {
        const column = m.rail.left - m.text.left;
        check(`${at}: the text keeps at least the ${r0(m.minColumn)}px column beside the rail`, column >= m.minColumn - 0.5 && m.rail.width >= RAIL_MIN - 0.5, `column ${r0(column)}px, rail ${r0(m.rail.width)}px`);
    } else {
        check(`${at}: too narrow for both, the rail covers the pane's body edge to edge`, Math.abs(m.rail.left - m.body.left) < 1 && Math.abs(m.rail.width - m.body.width) < 1, `rail ${r0(m.rail.left)}+${r0(m.rail.width)}, body ${r0(m.body.left)}+${r0(m.body.width)}`);
    }
    const c = await clickClose(i);
    check(`${at}: a click at the close button's centre closes the rail`, c.ok && c.closed, c.ok ? '' : `the centre reaches ${c.got}`);
    if (!wide && c.closed) {
        const after = await measure(i);
        check(`${at}: closed, the text is back at the full width of the pane`, Math.abs(after.text.width - after.body.width) < 1, `text ${r0(after.text.width)}, body ${r0(after.body.width)}`);
    }
}

async function setPanes(n) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle();
    let open = await page.locator('.pane-wrapper').count();
    if (open > n) {
        // One press closes every extra pane
        await page.keyboard.press('Control+\\');
        await panesShown(1);
        open = 1;
    }
    // Counted here and not after the click: the pane comes once the app has read which translations have the
    // book, so a count taken after the click finds it there or not by chance
    while (open < n) {
        await page.click('#split-pane-btn');
        await panesShown(++open);
    }
    await settle();
}
/** Wait for exactly n panes, each with its passage. */
const panesShown = (n) => page.waitForFunction((n) => {
    const panes = [...document.querySelectorAll('.pane-wrapper')];
    return panes.length === n && panes.every((pw) => pw.querySelector('.verse[data-verse="1"]'));
}, n, { timeout: 60000 }).catch(async (e) => {
    const shown = await page.evaluate(() => [...document.querySelectorAll('.pane-wrapper')].map((pw) => pw.querySelector('.verse')?.getAttribute('data-osis') ?? pw.querySelector('.reader-empty, .reader-loading')?.className ?? 'nothing'));
    throw new Error(`waited for ${n} panes with a passage each, and the row holds ${shown.length}: ${shown.join(', ')} (${e.message.split('\n')[0]})`);
});

try {
    await openReader(page);
    await page.goto(`${BASE}/read?book=Matt&chapter=1`);
    await page.waitForSelector('.verse[data-verse="2"]', { timeout: 60000 });

    for (const railWidth of [320, 360, 520]) {
        await setPanes(1);
        const got = await setSoloWidth(railWidth);
        check(`the rail is dragged to ${railWidth}px at 1440`, Math.abs(got - railWidth) < 1, `${got}px`);
        await clickClose(0);

        for (const w of [1024, 1280, 1440]) {
            await page.setViewportSize({ width: w, height: 800 });
            await settle();
            await openRail(0);
            await checkPane(`${w} solo, rail ${railWidth}`, 0);
        }

        for (const n of [2, 3]) {
            await setPanes(n);
            for (const w of [1024, 1100, 1280, 1440]) {
                await page.setViewportSize({ width: w, height: 800 });
                await settle();
                for (const each of [false, true]) {
                    const panes = each ? [...Array(n).keys()] : [0];
                    for (const i of panes) await openRail(i);
                    for (const i of panes) await checkPane(`${w}, ${n} panes, rail ${railWidth}${each ? ' in each' : ''}`, i);
                }
            }
        }
        await setPanes(1);
        await settingsSaved(page);
        check(`rail ${railWidth}: the narrow splits left the saved width as it was`, (await savedWidth()) === railWidth, `${await savedWidth()}`);
        await page.setViewportSize({ width: 1440, height: 900 });
        await settle();
        await openRail(0);
        const back = (await measure(0)).rail.width;
        check(`rail ${railWidth}: back at 1440 solo the rail is ${railWidth}px again`, Math.abs(back - railWidth) < 1, `${back}px`);
        await clickClose(0);
    }

    // Half-screen windows: the sidebar's state decides the pane's width.
    // 769 is the narrowest window with the desktop layout; 768 and under get the phone sheet.
    for (const [w, collapsed] of [[769, true], [769, false], [800, true], [800, false]]) {
        await setSoloWidth(360);
        await clickClose(0);
        await page.setViewportSize({ width: w, height: 800 });
        await settle();
        const isCollapsed = await page.locator('.app-shell.sidebar-collapsed').count() > 0;
        if (isCollapsed !== collapsed) {
            await page.locator('.sidebar-toggle').click();
            await settle();
        }
        await openRail(0);
        const m = await measure(0);
        const where = `${w} solo, sidebar ${collapsed ? 'collapsed' : 'expanded'}, rail 360`;
        const side = m.rail.left - m.text.left >= m.minColumn - 0.5 && m.rail.width >= RAIL_MIN - 0.5 && m.rail.left > m.body.left + 1;
        console.log(`INFO  ${where}: pane ${r0(m.body.width)}px, rail ${r0(m.rail.width)}px, text beside it ${r0(m.rail.left - m.text.left)}px, ${side ? 'side by side' : 'overlay'}`);
        if (w === 769 && collapsed) check(`${where}: rail and text side by side, each at least 320px`, side && m.rail.left - m.text.left >= 320 - 0.5);
        if (w === 769 && !collapsed) check(`${where}: too narrow for both, the rail lies over the text`, !side && Math.abs(m.rail.width - m.body.width) < 1);
        if (w === 800) check(`${where}: ${collapsed ? 'side by side' : 'too narrow for both, the rail lies over the text'}`, collapsed ? side : !side && Math.abs(m.rail.width - m.body.width) < 1);
        await checkPane(where, 0);
    }
    if (await page.locator('.app-shell.sidebar-collapsed').count() > 0) {
        await page.locator('.sidebar-toggle').click();
        await settle();
    }

    // Across the threshold and back with the rail open: nothing is saved, and the rail is its saved width again where there is room
    {
        await setSoloWidth(360);
        const before = await savedWidth();
        const seen = [];
        for (const w of [1024, 800, 1024, 800, 1440]) {
            await page.setViewportSize({ width: w, height: 800 });
            await settle();
            const m = await measure(0);
            seen.push(`${w}: ${Math.abs(m.rail.width - m.body.width) < 1 ? 'over the text' : `${r0(m.rail.width)}px beside it`}`);
        }
        const m = await measure(0);
        await settingsSaved(page);
        check('window narrowed past the threshold and widened again: the saved width is unchanged and shown again', (await savedWidth()) === before && Math.abs(m.rail.width - before) < 1, `${seen.join(', ')}; saved ${await savedWidth()}`);
        await clickClose(0);
    }

    // A drag in a pane that holds the rail under its saved width saves what was on screen
    {
        await setSoloWidth(360);
        await clickClose(0);
        await setPanes(2);
        await page.setViewportSize({ width: 1440, height: 900 });
        await settle();
        await openRail(0);
        await dragHandleTo(0, 60);
        const shown = (await measure(0)).rail.width;
        const stored = await savedWidth();
        check('two panes at 1440: a drag hard left saves the width the rail showed', Math.abs(stored - shown) <= 1, `on screen ${shown}px, saved ${stored}`);
        await clickClose(0);
        await setPanes(1);
        await page.setViewportSize({ width: 1440, height: 900 });
        await settle();
        await openRail(0);
        const solo = (await measure(0)).rail.width;
        check('then solo opens the rail at that saved width', Math.abs(solo - stored) <= 1, `solo ${solo}px, saved ${stored}`);
        await clickClose(0);
    }

    // The covered text is out of the tab order while the rail lies over it
    {
        await setSoloWidth(360);
        await clickClose(0);
        await setPanes(2);
        await page.setViewportSize({ width: 1024, height: 800 });
        await settle();
        await pane(0).locator('.reader-content').evaluate((e) => { e.scrollTop = 600; });
        await settle();
        const top = await pane(0).locator('.reader-content').evaluate((e) => e.scrollTop);
        await openRail(0);
        await pane(0).locator('.pane-header .rail-toggle-btn').focus();
        const covered = [];
        for (let k = 0; k < 30; k++) {
            await page.keyboard.press('Tab');
            const bad = await page.evaluate(() => {
                const e = document.activeElement;
                if (!e || e === document.body) return null;
                (window.__reached ??= new Set()).add(e);
                const r = e.getBoundingClientRect();
                const x = r.left + Math.min(r.width / 2, 4), y = r.top + Math.min(r.height / 2, 4);
                const hit = document.elementFromPoint(x, y);
                return hit && !e.contains(hit) && hit.closest('.study-rail') && !e.closest('.study-rail') ? (e.getAttribute('aria-label') || e.className || e.tagName) : null;
            });
            if (bad) covered.push(bad);
        }
        const reached = await page.evaluate(() => window.__reached?.size ?? 0);
        check('overlay: thirty Tab presses from the rail toggle land on nothing the rail covers', reached > 15 && covered.length === 0, `${reached} different controls; ${covered.slice(0, 4).join(', ') || 'none covered'}`);
        const c = await clickClose(0);
        const after = await pane(0).locator('.reader-content').evaluate((e) => e.scrollTop);
        check('overlay closed: the text is where it was scrolled to', c.closed && Math.abs(after - top) < 2, `scrollTop ${top} then ${after}`);
        await setPanes(1);
    }

    // Focus in the text when the rail comes to lie over it moves to the rail, not to the page
    {
        const focusNow = () => page.evaluate(() => {
            const e = document.activeElement;
            if (!e || e === document.body) return { where: 'the page (body)', ok: false };
            const pw = e.closest('.pane-wrapper');
            const inRail = !!e.closest('.study-rail') && pw === document.querySelector('.pane-wrapper');
            return { where: `${e.tagName.toLowerCase()}.${[...e.classList][0] ?? ''}`, ok: inRail && e.checkVisibility({ visibilityProperty: true }) };
        });
        /** The focus follows the layout, so wait for both; where it ends is for the check. */
        async function focusInRail() {
            await settle();
            for (const until = Date.now() + 5000; !(await focusNow()).ok && Date.now() < until;) await page.waitForTimeout(50);
        }
        /** Tab from pane 0's rail toggle until focus is in pane 0's text. */
        async function tabIntoText() {
            const solo = await page.locator('.pane-extra').count() === 0;
            await (solo ? page.locator('#study-rail-toggle') : pane(0).locator('.pane-header .rail-toggle-btn')).focus();
            for (let k = 0; k < 40; k++) {
                await page.keyboard.press('Tab');
                if (await page.evaluate(() => !!document.activeElement?.closest('.reader-column') && document.activeElement.closest('.pane-wrapper') === document.querySelector('.pane-wrapper'))) return true;
            }
            return false;
        }
        async function openCommentary() {
            await openRail(0);
            const rail = pane(0).locator('.study-rail');
            if (await rail.locator('.commentary-panel').count() === 0) {
                const item = rail.locator('.rail-empty-item', { hasText: 'Commentary' });
                const tab = rail.locator('.rail-tab', { hasText: 'Commentary' });
                if (await item.count()) await item.click();
                else if (await tab.count()) await tab.click();
                else { await rail.locator('[aria-label="Rail options"]').click(); await rail.getByRole('menuitem', { name: 'Open commentary' }).click(); }
            }
            await rail.locator('.commentary-panel .entry').waitFor({ timeout: 20000 });
            await settle();
        }
        /** Press a key that scrolls the commentary and wait for the scroll to happen and to end. Where it stops. */
        async function scrollBy(key) {
            const from = await commentaryTop();
            await page.keyboard.press(key);
            for (const until = Date.now() + 5000; await commentaryTop() === from && Date.now() < until;) await page.waitForTimeout(50);
            await atRest(page, '.commentary-panel .entry');
            return commentaryTop();
        }
        const commentaryTop = () => pane(0).locator('.commentary-panel .passage-scroll').evaluate((e) => Math.round(e.scrollTop));
        /**
         * Rows of a 4px strip at the left edge of the box (the focused element, else pane 1's rail)
         * that show the accent colour on screen, read back from a screenshot.
         */
        async function accentRowsAtLeftEdge() {
            const box = await page.evaluate(() => {
                const e = document.activeElement;
                const el = e && e !== document.body && e.closest('.study-rail') ? e : document.querySelector('.pane-wrapper .study-rail');
                const r = el.getBoundingClientRect();
                const probe = document.createElement('div');
                probe.style.color = 'var(--color-accent)';
                document.body.append(probe);
                const accent = getComputedStyle(probe).color;
                probe.remove();
                return { x: r.left, y: r.top, height: Math.min(r.height, innerHeight - r.top), accent };
            });
            const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: 4, height: box.height } });
            return page.evaluate(async ([b64, accent]) => {
                const img = new Image();
                img.src = `data:image/png;base64,${b64}`;
                await img.decode();
                const c = document.createElement('canvas');
                c.width = img.width; c.height = img.height;
                const g = c.getContext('2d');
                g.drawImage(img, 0, 0);
                const d = g.getImageData(0, 0, c.width, c.height).data;
                const [ar, ag, ab] = accent.match(/\d+/g).map(Number);
                let rows = 0;
                for (let y = 0; y < c.height; y++) {
                    for (let x = 0; x < c.width; x++) {
                        const i = (y * c.width + x) * 4;
                        if (Math.abs(d[i] - ar) + Math.abs(d[i + 1] - ag) + Math.abs(d[i + 2] - ab) < 40) { rows++; break; }
                    }
                }
                return { rows, height: c.height };
            }, [png.toString('base64'), box.accent]);
        }

        await setSoloWidth(360);
        await clickClose(0);
        await setPanes(1);
        await page.setViewportSize({ width: 1100, height: 800 });
        await settle();
        await openCommentary();
        const inText = await tabIntoText();
        await page.keyboard.press('Control+\\');
        await panesShown(2);
        await focusInRail();
        const over = await measure(0);
        const covered = Math.abs(over.rail.width - over.body.width) < 1;
        const f1 = await focusNow();
        check('1100: focus in the text, Ctrl+\\ opens a pane and the rail covers the text: focus is on pane 1\'s rail', inText && covered && f1.ok, inText ? `${covered ? 'covered' : 'not covered'}, focus on ${f1.where}` : 'Tab never reached the text');
        const ring = await accentRowsAtLeftEdge();
        check('and a focus ring shows on screen along the left edge of what holds focus', f1.ok && ring.rows >= ring.height / 2, `${ring.rows} of ${ring.height} rows show the accent`);
        const top0 = await commentaryTop();
        const top1 = await scrollBy('PageDown');
        const top2 = await scrollBy('ArrowDown');
        check('then PageDown and ArrowDown scroll the commentary the rail shows', top1 > top0 && top2 > top1, `scrollTop ${top0}, ${top1}, ${top2}`);
        await page.keyboard.press('Tab');
        const next = await focusNow();
        check('and the next Tab stays in pane 1\'s rail', next.ok, `focus on ${next.where}`);

        await clickClose(0);
        await setPanes(2);
        await page.setViewportSize({ width: 1440, height: 900 });
        await settle();
        await openRail(0);
        const inText2 = await tabIntoText();
        await page.setViewportSize({ width: 1024, height: 800 });
        await focusInRail();
        const f2 = await focusNow();
        check('two panes: focus in the text, the window narrows until the rail covers it: focus is on pane 1\'s rail', inText2 && f2.ok, inText2 ? `focus on ${f2.where}` : 'Tab never reached the text');
        if (await pane(0).locator('.study-rail').count()) await clickClose(0);
        await setPanes(1);

        // A wide window: a click in the commentary's text leaves the keys scrolling it, and shows no ring
        await page.setViewportSize({ width: 1440, height: 900 });
        await settle();
        await openCommentary();
        await pane(0).locator('.commentary-panel .passage-scroll').evaluate((e) => { e.scrollTop = 0; });
        await settle();
        const at = await pane(0).locator('.commentary-panel .passage-scroll').evaluate((sc) => {
            for (const p of sc.querySelectorAll('p')) {
                const r = [...p.getClientRects()].find((q) => q.width > 40 && q.height > 0 && q.top > sc.getBoundingClientRect().top && q.bottom < sc.getBoundingClientRect().bottom);
                if (!r) continue;
                const x = r.left + 20, y = r.top + r.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (hit && sc.contains(hit) && !hit.closest('a, button, input, select, textarea, [role="button"], [role="tab"]')) return { x, y };
            }
            return null;
        });
        if (at) await page.mouse.click(at.x, at.y);
        await settle();
        const c0 = await commentaryTop();
        const c1 = await scrollBy('PageDown');
        const c2 = await scrollBy('ArrowDown');
        const clicked = await page.evaluate(() => { const e = document.activeElement; return e === document.body ? 'body' : `${e.tagName.toLowerCase()}.${[...e.classList][0] ?? ''}`; });
        check('1440 solo: after a click in the commentary\'s text, PageDown and ArrowDown scroll it', !!at && c1 > c0 && c2 > c1, at ? `scrollTop ${c0}, ${c1}, ${c2}; focus on ${clicked}` : 'no plain text to click');
        const ring2 = await accentRowsAtLeftEdge();
        const fv = await page.evaluate(() => !!document.querySelector('.study-rail:focus-visible, .study-rail :focus-visible'));
        check('and the click shows no focus ring in the rail', !fv && ring2.rows === 0, `:focus-visible in the rail ${fv}, ${ring2.rows} accent rows at its left edge`);
        await clickClose(0);
    }

    // Dragging the handle to the window's left edge stops at the bound
    {
        await setSoloWidth(360);
        await page.setViewportSize({ width: 1024, height: 800 });
        await settle();
        await dragHandleTo(0, 1);
        const m = await measure(0);
        const bound = m.body.width - m.minColumn;
        check('1024 solo: a drag to the far left stops where the text keeps its column', Math.abs(m.rail.width - Math.min(520, bound)) < 1 && m.rail.left - m.text.left >= m.minColumn - 0.5, `rail ${r0(m.rail.width)}px, bound ${r0(bound)}px, column ${r0(m.rail.left - m.text.left)}px`);
        check('1024 solo: the rail is still inside its pane', inside(m.rail, m.pane));
    }
} catch (e) {
    console.error(e);
    check('suite ran to the end', false, String(e).split('\n')[0]);
} finally {
    check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    await ctx.close();
    if (server) process.kill(-server.pid);
    finish();
}
