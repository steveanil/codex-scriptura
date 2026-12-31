/**
 * The selection toolbar belongs to its pane's text column (issues #544, #473).
 *
 * Run with `pnpm test:e2e:toolbar`. Covers: the toolbar stays inside the
 * text column and off the Study Rail at three desktop sizes and two rail
 * widths, every control fits and takes its own click, labels give way to
 * icons where the column is narrow and the actions still work there, the
 * phone tab bar and the commentary sheet take their own taps, and in a
 * split each pane's toolbar sits in its pane and acts on its own selection.
 *
 * Every click goes where a person would click, and a hit test at that point
 * comes first: a box's size says nothing about what a click there reaches.
 */
import { atRest, BASE, ensureServer, launch, makeChecker, namesMarked, openReader, settingsSaved } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 91 });

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

const ACTIONS = ['Note', 'Theme', 'Copy', 'Scratch', 'Graph', 'Clear'];
const DESKTOP = [[1440, 900], [1280, 800], [1024, 768]];
const PHONES = [[390, 844], [360, 640], [320, 568]];

const pane0 = () => page.locator('.pane-wrapper').first();
const pane1 = () => page.locator('.pane-extra');
/** The boxes of these elements, all from one frame, so they can be compared. */
const boxes = async (...locs) => page.evaluate((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }), await Promise.all(locs.map((l) => l.elementHandle())));
const box = async (loc) => (await boxes(loc))[0];
const fmt = (r) => `${Math.round(r.left)}..${Math.round(r.right)} x ${Math.round(r.top)}..${Math.round(r.bottom)}`;
const inside = (a, b, slack = 0.5) => a.left >= b.left - slack && a.right <= b.right + slack && a.top >= b.top - slack && a.bottom <= b.bottom + slack;
/** Wait until everything measured here has stopped moving. */
const settle = () => atRest(page, '.sidebar, .panes-row, .pane-wrapper, .reader-content, .study-rail, .selection-toolbar, .theme-popover, .annotation-sidebar, .scratch-pad');
/** Wait for a highlight or an erase in the first pane that matches to be over: the selection empties once it is saved, and verse n is tinted, or not, as it comes back from the database. Which it is in the end is for the check. */
const tint = (scope, n, on) => page.waitForFunction(([scope, n, on]) => {
    const pane = document.querySelector(scope);
    return !pane.querySelector('.verse.selected') && !!pane.querySelector(`.verse[data-verse="${n}"]`)?.style.backgroundColor === on;
}, [scope, n, on], { timeout: 5000 }).catch(() => {});

// What a click at the centre of an element would reach. A multi-line verse's box covers other verses, so
// verses go through versePoint instead.
const hitCentre = (loc) => loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const name = (n) => (n ? `${n.tagName.toLowerCase()}.${[...n.classList].join('.')}${n.textContent.trim() ? ` "${n.textContent.trim().slice(0, 20)}"` : ''}` : 'nothing');
    return { ok: !!hit && el.contains(hit), x, y, got: name(hit && (hit.closest('button, a') ?? hit)) };
});
async function realClick(loc) {
    const h = await hitCentre(loc);
    if (h.ok) await page.mouse.click(h.x, h.y);
    return h;
}

// A point on verse n's own text, away from names, markers and badges, confirmed by a hit test
async function tapVerse(scope, n, shift = false) {
    const v = scope.locator(`.verse[data-verse="${n}"]`);
    await v.scrollIntoViewIfNeeded();
    const p = await v.evaluate((el) => {
        const avoid = 'mark.entity, .dv, .verse-badges, .verse-num, .callout, button, a, sup';
        for (const r of el.getClientRects()) {
            if (r.width < 8 || r.height < 4) continue;
            for (let x = r.left + 4; x < r.right - 4; x += 6) {
                const y = r.top + r.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (hit && hit.closest('.verse') === el && !hit.closest(avoid)) return { x, y };
            }
        }
        return null;
    });
    if (!p) throw new Error(`no clickable point on verse ${n}`);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y);
    if (shift) await page.keyboard.up('Shift');
    await settle();
}

async function ensureSelected(scope = page, n = 2) {
    if (await scope.locator(`.verse[data-verse="${n}"].selected`).count() === 0) await tapVerse(scope, n);
    await scope.locator('.selection-toolbar').waitFor({ timeout: 5000 });
}

// Every control wholly inside the toolbar, no sideways scroll, and a hit test at each control's centre reaching it
async function fit(tbLoc) {
    const controls = await tbLoc.locator('button').evaluateAll((els) => {
        const t = els[0].closest('.selection-toolbar').getBoundingClientRect();
        return els.map((el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
                name: el.getAttribute('aria-label') ?? el.textContent.trim(),
                inBox: r.left >= t.left - 0.5 && r.right <= t.right + 0.5 && r.top >= t.top - 0.5 && r.bottom <= t.bottom + 0.5,
                hit: !!hit && el.contains(hit),
            };
        });
    });
    const scroll = await tbLoc.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    return { controls, scroll, outside: controls.filter((c) => !c.inBox).map((c) => c.name), missed: controls.filter((c) => !c.hit).map((c) => c.name) };
}

async function clearSelection() {
    const clear = page.locator('.selection-toolbar').getByRole('button', { name: 'Clear', exact: true });
    if (await clear.count()) await clear.first().click();
    await settle();
}

const TEST_NOTE = 'selection toolbar e2e note';
async function deleteTestNotes() {
    await ensureSelected(page, 20);
    await page.locator('.selection-toolbar').getByRole('button', { name: 'Note', exact: true }).click();
    await page.locator('.annotation-sidebar.open').waitFor({ timeout: 5000 });
    await settle();
    const card = page.locator('.annotation-sidebar .annotation-card', { hasText: TEST_NOTE });
    while (await card.count()) {
        const n = await card.count();
        await card.first().locator('.delete-btn').click();
        await page.waitForFunction(([note, n]) => [...document.querySelectorAll('.annotation-sidebar .annotation-card')].filter((c) => c.textContent.includes(note)).length < n, [TEST_NOTE, n], { timeout: 5000 });
    }
    await page.locator('.annotation-sidebar .close-btn').click();
    await page.waitForSelector('.annotation-sidebar.open', { state: 'detached', timeout: 5000 }).catch(() => {});
    await clearSelection();
}

async function openCommentary() {
    if (await page.locator('.study-rail').count() === 0) await page.locator('.rail-toggle-btn').first().click();
    await page.waitForSelector('.study-rail');
    if (await page.locator('.commentary-panel').count() === 0) {
        const item = page.locator('.rail-empty-item', { hasText: 'Commentary' });
        const tab = page.locator('.study-rail .rail-tab', { hasText: 'Commentary' });
        if (await item.count()) await item.click();
        else if (await tab.count()) await tab.click();
        else {
            await page.click('[aria-label="Rail options"]');
            await page.getByRole('menuitem', { name: 'Open commentary' }).click();
        }
    }
    await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
    await settle();
}

async function closeRail() {
    if (await page.locator('.study-rail').count() === 0) return;
    if (await page.locator('.rail-scrim').isVisible()) await page.locator('.rail-scrim').click({ position: { x: 20, y: 80 } });
    else await page.locator('.rail-toggle-btn').first().click();
    await page.waitForSelector('.study-rail', { state: 'detached', timeout: 5000 });
}

// Drag the rail's handle (2px inside its left edge) to the given width, then wait out the save debounce
async function setRailWidth(target) {
    for (let i = 0; i < 2; i++) {
        const r = await box(page.locator('.study-rail'));
        if (Math.abs(r.width - target) < 1) break;
        const x = r.left + 2, y = r.top + r.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - (target - r.width), y, { steps: 8 });
        await page.mouse.up();
        await settle();
    }
    await settingsSaved(page);
    return (await box(page.locator('.study-rail'))).width;
}

await openReader(page);
await page.goto(`${BASE}/read?book=Matt&chapter=1`);
await page.waitForSelector('.verse[data-verse="2"]', { timeout: 60000 });
await namesMarked(page);

// ── Desktop: the text column, never the rail ──
for (const railWidth of [360, 520]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle();
    await openCommentary();
    const got = await setRailWidth(railWidth);
    check(`the rail is dragged to ${railWidth}px`, Math.abs(got - railWidth) < 1, `${got}px`);

    for (const [w, h] of DESKTOP) {
        await page.setViewportSize({ width: w, height: h });
        await settle();
        await ensureSelected();
        const where = `${w}x${h}, rail ${railWidth}`;
        const tbLoc = page.locator('.selection-toolbar');
        const [tb, col, rail] = await boxes(tbLoc, page.locator('.reader-content'), page.locator('.study-rail'));

        check(`${where}: the toolbar is inside the text column, 16px clear of each side`, inside(tb, col) && tb.left >= col.left + 16 - 0.5 && tb.right <= col.right - 16 + 0.5, `toolbar ${fmt(tb)}, column ${fmt(col)}`);
        check(`${where}: the toolbar does not meet the rail`, tb.right <= rail.left + 0.5, `toolbar ends ${Math.round(tb.right)}, rail starts ${Math.round(rail.left)}`);

        // Rail text at the toolbar's height, leftmost first, so a toolbar that spills over the rail is what it meets
        const at = await page.evaluate((tb) => {
            const rail = document.querySelector('.study-rail');
            const rr = rail.getBoundingClientRect();
            const body = rail.querySelector('.rail-body') ?? rail;
            const cy = tb.top + tb.height / 2;
            const found = [];
            const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
            for (let n; (n = walker.nextNode());) {
                if (!n.textContent.trim() || n.parentElement.closest('a, button, select, input')) continue;
                const range = document.createRange();
                range.selectNodeContents(n);
                for (const r of range.getClientRects()) {
                    if (r.width < 6 || r.bottom < tb.top + 2 || r.top > tb.bottom - 2) continue;
                    const x = Math.max(r.left + 2, rr.left + 10);
                    if (x > r.right - 2) continue;
                    found.push({ x, y: Math.min(Math.max(cy, r.top + 2), r.bottom - 2) });
                }
            }
            found.sort((a, b) => a.x - b.x);
            const p = found[0];
            if (!p) return null;
            const hit = document.elementFromPoint(p.x, p.y);
            return { ...p, rail: !!hit?.closest('.study-rail'), got: hit ? `${hit.tagName.toLowerCase()}.${[...hit.classList].join('.')}` : 'nothing' };
        }, tb);
        let reached = at ? (at.rail ? 'hit test only' : at.got) : 'no rail text at that height';
        if (at?.rail) {
            await page.evaluate(() => { window.__clicked = 'nothing'; addEventListener('click', (e) => { window.__clicked = e.target.closest('.study-rail') ? 'rail' : e.target.closest('.selection-toolbar') ? 'toolbar' : 'elsewhere'; }, { capture: true, once: true }); });
            await page.mouse.click(at.x, at.y);
            reached = await page.evaluate(() => window.__clicked);
        }
        check(`${where}: a click on rail text at the toolbar's height reaches the rail`, reached === 'rail', at ? `(${Math.round(at.x)}, ${Math.round(at.y)}) reached ${reached}` : reached);

        await ensureSelected();
        const { controls, scroll, outside, missed } = await fit(tbLoc);
        check(`${where}: every control is wholly inside the toolbar, which does not scroll`, controls.length >= 10 && outside.length === 0 && scroll.sw <= scroll.cw, `${controls.length} controls${outside.length ? `, outside: ${outside.join(', ')}` : ''}, scrollWidth ${scroll.sw} / clientWidth ${scroll.cw}`);
        check(`${where}: a click at each control's centre reaches that control`, missed.length === 0, missed.length ? `missed: ${missed.join(', ')}` : `${controls.length} controls`);

        const labels = await tbLoc.locator('.action-btn').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width - (el.querySelector('svg')?.getBoundingClientRect().width ?? 0) > 20));
        const named = [];
        for (const name of ACTIONS) named.push(await tbLoc.getByRole('button', { name, exact: true }).count() === 1);
        if (w === 1440 && railWidth === 360) check(`${where}: the actions show their labels`, labels.length === ACTIONS.length && labels.every(Boolean), JSON.stringify(labels));
        check(`${where}: every action keeps its name${labels.every(Boolean) ? '' : ' with its label hidden'}`, named.every(Boolean), ACTIONS.filter((_, i) => !named[i]).join(', '));
    }
}

// ── The actions where they show icons only (1024x768, rail 520) ──
{
    const tbLoc = page.locator('.selection-toolbar');
    await ensureSelected();
    const titles = await tbLoc.locator('.action-btn').evaluateAll((els) => els.map((el) => ({ title: el.getAttribute('title') ?? '', wide: el.getBoundingClientRect().width - (el.querySelector('svg')?.getBoundingClientRect().width ?? 0) > 20 })));
    check('at 1024 with the rail at 520 the actions are icons only', titles.length > 0 && titles.every((t) => !t.wide), JSON.stringify(titles.map((t) => t.wide)));
    check('each icon-only action has a tooltip', titles.length > 0 && titles.every((t) => t.title.trim().length > 0), titles.map((t) => t.title || '(none)').join(' | '));

    let h = await realClick(tbLoc.getByRole('button', { name: 'Clear', exact: true }));
    await settle();
    check('icon-only Clear empties the selection', h.ok && await page.locator('.selection-toolbar').count() === 0 && await page.locator('.verse.selected').count() === 0, h.ok ? '' : `click reached ${h.got}`);

    await ensureSelected();
    h = await realClick(page.locator('.selection-toolbar .color-btn:not(.eraser-btn)').first());
    await tint('.pane-wrapper', 2, true);
    const tinted = await page.locator('.verse[data-verse="2"]').evaluate((el) => el.style.backgroundColor);
    check('icon-only: a highlight colour colours the verse', h.ok && !!tinted, h.ok ? tinted : `click reached ${h.got}`);
    await ensureSelected();
    h = await realClick(page.locator('.selection-toolbar .eraser-btn'));
    await tint('.pane-wrapper', 2, false);
    const cleared = await page.locator('.verse[data-verse="2"]').evaluate((el) => el.style.backgroundColor);
    check('icon-only: the eraser takes the highlight off again', h.ok && !cleared, h.ok ? cleared || 'clear' : `click reached ${h.got}`);

    await ensureSelected();
    h = await realClick(tbLoc.getByRole('button', { name: 'Theme', exact: true }));
    await page.locator('.theme-popover').waitFor({ timeout: 5000 }).catch(() => {});
    if (await page.locator('.theme-popover').count()) {
        await settle();
        const [pop, tb, col] = await boxes(page.locator('.theme-popover'), tbLoc, page.locator('.reader-content'));
        const input = await hitCentre(page.locator('.theme-popover .theme-input'));
        check('icon-only Theme opens its popover above the toolbar, inside the text column', h.ok && inside(pop, col) && pop.bottom <= tb.top && input.ok, `popover ${fmt(pop)}, toolbar ${fmt(tb)}, column ${fmt(col)}, input centre reached ${input.got}`);
        await page.keyboard.press('Escape');
        await settle();
    } else check('icon-only Theme opens its popover above the toolbar, inside the text column', false, h.ok ? 'no popover' : `click reached ${h.got}`);

    await ensureSelected();
    h = await realClick(page.locator('.selection-toolbar').getByRole('button', { name: 'Note', exact: true }));
    await page.locator('.annotation-sidebar.open .note-editor').waitFor({ timeout: 5000 }).catch(() => {});
    check('icon-only Note opens the note editor', h.ok && await page.locator('.annotation-sidebar.open .note-editor').isVisible(), h.ok ? '' : `click reached ${h.got}`);
    if (await page.locator('.annotation-sidebar.open').count()) {
        await page.locator('.annotation-sidebar .close-btn').click();
        await page.waitForSelector('.annotation-sidebar.open', { state: 'detached', timeout: 5000 }).catch(() => {});
    }
    if (await page.locator('.selection-toolbar').count()) await page.locator('.selection-toolbar').getByRole('button', { name: 'Clear', exact: true }).click();
}

// ── Long counts and the Edit note button fit in every mode ──
// With labels (1440, rail 360), icons only (1440, rail 520) and wrapped (1024, rail 520)
// The note goes on verse 20, outside the 1 to 12 selection
await clearSelection();
await ensureSelected(page, 20);
await page.locator('.selection-toolbar').getByRole('button', { name: 'Note', exact: true }).click();
await page.locator('.annotation-sidebar.open .note-textarea').fill(TEST_NOTE);
await page.click('.annotation-sidebar .editor-actions button');
await page.locator('.annotation-sidebar .annotation-card', { hasText: TEST_NOTE }).waitFor({ timeout: 5000 });
await page.locator('.annotation-sidebar .close-btn').click();
await page.waitForSelector('.annotation-sidebar.open', { state: 'detached', timeout: 5000 }).catch(() => {});
await clearSelection();
for (const [w, h, railWidth] of [[1024, 768, 520], [1440, 900, 520], [1440, 900, 360]]) {
    await page.setViewportSize({ width: w, height: h });
    await settle();
    const cases = [
        { book: 'Matt', chapter: 1, from: 1, to: 12, reads: '12 verses selected' },
        { book: 'Ps', chapter: 119, from: 1, to: 150, reads: '150 verses selected' },
        { book: 'Matt', chapter: 1, from: 20, to: 20, reads: '1 verse selected', note: true },
    ];
    for (const c of cases) {
        if (!(await page.url()).includes(`book=${c.book}&chapter=${c.chapter}`)) {
            await page.goto(`${BASE}/read?book=${c.book}&chapter=${c.chapter}`);
            await page.waitForSelector(`.verse[data-verse="${c.to}"]`, { timeout: 60000 });
            await namesMarked(page);
        }
        // A page load leaves the rail closed
        if (await page.locator('.study-rail').count() === 0) {
            await page.locator('.rail-toggle-btn').first().click();
            await page.waitForSelector('.study-rail');
        }
        if (Math.abs((await box(page.locator('.study-rail'))).width - railWidth) >= 1) await setRailWidth(railWidth);
        await clearSelection();
        await tapVerse(page, c.from);
        if (c.to !== c.from) await tapVerse(page, c.to, true);
        const tbLoc = page.locator('.selection-toolbar');
        await tbLoc.waitFor({ timeout: 5000 });
        const reads = (await tbLoc.locator('.selection-count').textContent()).trim();
        const edit = await tbLoc.getByRole('button', { name: 'Edit note', exact: true }).count();
        const { controls, scroll, outside, missed } = await fit(tbLoc);
        const [tb, col] = await boxes(tbLoc, page.locator('.reader-content'));
        const what = c.note ? 'with the Edit note button' : `"${c.reads}"`;
        check(`${w}x${h}, rail ${railWidth}, ${what}: every control fits inside the column and takes its click`, reads === c.reads && (!c.note || edit === 1) && outside.length === 0 && missed.length === 0 && scroll.sw <= scroll.cw && tb.left >= col.left + 16 - 0.5 && tb.right <= col.right - 16 + 0.5, `reads "${reads}"${c.note ? `, Edit note ${edit}` : ''}, ${controls.length} controls, ${Math.round(tb.width)}x${Math.round(tb.height)} in column ${Math.round(col.width)}${outside.length ? `, outside: ${outside.join(', ')}` : ''}${missed.length ? `, missed: ${missed.join(', ')}` : ''}, scrollWidth ${scroll.sw} / ${scroll.cw}`);
        await clearSelection();
    }
}
// Take the note away again
await deleteTestNotes();
check('the test note is deleted again', await page.locator('.verse[data-verse="2"] .verse-num.has-note, .verse[data-verse="20"] .verse-num.has-note').count() === 0);

// ── Rail closed: labelled and centred on the column ──
await page.setViewportSize({ width: 1440, height: 900 });
await settle();
await closeRail();
await ensureSelected();
{
    const tbLoc = page.locator('.selection-toolbar');
    const [tb, col] = await boxes(tbLoc, page.locator('.reader-content'));
    const labels = await tbLoc.locator('.action-btn').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width - (el.querySelector('svg')?.getBoundingClientRect().width ?? 0) > 20));
    const off = (tb.left + tb.right) / 2 - (col.left + col.right) / 2;
    check('rail closed at 1440: labelled and centred on the text column', labels.length > 0 && labels.every(Boolean) && Math.abs(off) <= 1, `centre ${Math.round((tb.left + tb.right) / 2)} vs column ${Math.round((col.left + col.right) / 2)}`);
    await tbLoc.getByRole('button', { name: 'Clear', exact: true }).click();
    await settle();
}

// ── The scratch pad, a drawer over the right of the window, does not hide the toolbar ──
await page.click('#scratch-pad-toggle');
await page.waitForSelector('.scratch-pad.open', { timeout: 5000 });
await settle();
await ensureSelected();
{
    const tbLoc = page.locator('.selection-toolbar');
    const [tb, pad] = await boxes(tbLoc, page.locator('.scratch-pad'));
    const { controls, missed } = await fit(tbLoc);
    check('with the scratch pad open the toolbar stays clear of it and every control takes its click', tb.right <= pad.left + 0.5 && missed.length === 0, `toolbar ${fmt(tb)}, pad starts ${Math.round(pad.left)}, ${controls.length} controls${missed.length ? `, missed: ${missed.join(', ')}` : ''}`);
    await clearSelection();
}
// The open pad lies over its own header button
await page.keyboard.press('Control+Shift+KeyP');
await page.waitForSelector('.scratch-pad.open', { state: 'detached', timeout: 5000 }).catch(() => {});

// ── Phones ──
for (const [w, h] of PHONES) {
    await page.setViewportSize({ width: w, height: h });
    await settle();
    await closeRail();
    await ensureSelected();
    const where = `${w}x${h}`;
    const [tb, nav] = await boxes(page.locator('.selection-toolbar'), page.locator('.mobile-nav'));
    check(`${where}: the toolbar sits 16px above the tab bar`, Math.abs(nav.top - tb.bottom - 16) <= 1, `toolbar bottom ${Math.round(tb.bottom)}, tab bar top ${Math.round(nav.top)}`);
    const items = page.locator('.mobile-nav-item');
    const missed = [];
    for (let i = 0; i < await items.count(); i++) {
        const hit = await hitCentre(items.nth(i));
        if (!hit.ok) missed.push(`${await items.nth(i).getAttribute('aria-label')} -> ${hit.got}`);
    }
    check(`${where}: each of the five tab bar items takes a tap at its centre`, await items.count() === 5 && missed.length === 0, missed.join('; '));
    const look = await page.locator('.selection-toolbar').evaluate((el) => ({
        sw: el.scrollWidth,
        cw: el.clientWidth,
        h: Math.round(el.getBoundingClientRect().height),
        labels: [...el.querySelectorAll('.action-btn')].every((b) => b.getBoundingClientRect().width - (b.querySelector('svg')?.getBoundingClientRect().width ?? 0) > 20),
    }));
    check(`${where}: the phone toolbar keeps its labels on one row that scrolls sideways`, look.labels && look.sw > look.cw && look.h < 60, JSON.stringify(look));

    await openCommentary();
    const sheet = await box(page.locator('.study-rail'));
    const lost = await page.evaluate((s) => {
        const out = [];
        for (let y = s.bottom - 60; y <= s.bottom - 2; y += 4) {
            for (let x = s.left + 2; x <= s.right - 2; x += 8) {
                const hit = document.elementFromPoint(x, y);
                if (!hit?.closest('.study-rail')) out.push(`(${Math.round(x)}, ${Math.round(y)}) ${hit ? hit.className || hit.tagName : 'nothing'}`);
            }
        }
        return out;
    }, sheet);
    check(`${where}: with the sheet open its bottom 60px take their own taps`, lost.length === 0, lost.length ? `${lost.length} points lost, first ${lost[0]}` : '');
    await closeRail();
    await settle();
    const tbLoc = page.locator('.selection-toolbar');
    const back = (await tbLoc.count()) ? await hitCentre(tbLoc) : { ok: false, got: 'no toolbar' };
    const clear = tbLoc.getByRole('button', { name: 'Clear', exact: true });
    if (back.ok) await clear.scrollIntoViewIfNeeded();
    const c = back.ok ? await realClick(clear) : back;
    await settle();
    check(`${where}: with the sheet put away the toolbar is back and Clear works`, back.ok && c.ok && await page.locator('.selection-toolbar').count() === 0 && await page.locator('.verse.selected').count() === 0, back.ok ? (c.ok ? '' : `Clear reached ${c.got}`) : `toolbar centre reached ${back.got}`);
}

// ── Split view: one toolbar per pane ──
await page.setViewportSize({ width: 1440, height: 900 });
await settle();
await closeRail();
await page.click('#split-pane-btn');
await page.waitForSelector('.pane-extra .reader-content', { timeout: 30000 });
await page.waitForFunction(() => !document.querySelector('.pane-extra .reader-loading'), null, { timeout: 30000 });
await pane1().locator('.verse[data-verse="3"]').waitFor({ timeout: 30000 });
await tapVerse(pane0(), 2);
await tapVerse(pane1(), 3);
{
    const n = await page.locator('.selection-toolbar').count();
    const [b0, b1, t0, t1] = await boxes(pane0(), pane1(), pane0().locator('.selection-toolbar'), pane1().locator('.selection-toolbar'));
    check('split: a verse selected in each pane gives two toolbars, each inside its own pane', n === 2 && inside(t0, b0) && inside(t1, b1), `${n} toolbars; left ${fmt(t0)} in ${fmt(b0)}; right ${fmt(t1)} in ${fmt(b1)}`);
    let h = await realClick(pane0().locator('.selection-toolbar').getByRole('button', { name: 'Clear', exact: true }));
    await settle();
    check("split: the left toolbar's Clear empties only the left pane's selection", h.ok && await pane0().locator('.verse.selected').count() === 0 && await pane1().locator('.verse[data-verse="3"].selected').count() === 1, h.ok ? '' : `click reached ${h.got}`);
    await ensureSelected(pane0(), 2);
    h = await realClick(pane1().locator('.selection-toolbar').getByRole('button', { name: 'Clear', exact: true }));
    await settle();
    check("split: the right toolbar's Clear empties only the right pane's selection", h.ok && await pane1().locator('.verse.selected').count() === 0 && await pane0().locator('.verse[data-verse="2"].selected').count() === 1, h.ok ? '' : `click reached ${h.got}`);
}

// A point on verse n's own text from its top lines down: in a narrow column a verse is many lines tall and the toolbar covers its lower part
async function tapVerseTop(scope, n, shift = false) {
    const p = await scope.locator(`.verse[data-verse="${n}"]`).evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        const avoid = 'mark.entity, .dv, .verse-badges, .verse-num, .callout, button, a, sup';
        for (const r of el.getClientRects()) {
            for (let y = r.top + 8; y < r.bottom - 4; y += 10) {
                for (let x = r.left + 4; x < r.right - 4; x += 6) {
                    const hit = document.elementFromPoint(x, y);
                    if (hit && hit.closest('.verse') === el && !hit.closest(avoid)) return { x, y };
                }
            }
        }
        return null;
    });
    if (!p) throw new Error(`no clickable point on verse ${n}`);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y);
    if (shift) await page.keyboard.up('Shift');
    await settle();
}

// Every control and the count inside the toolbar, each reaching its own hit test, and the toolbar inside the column
async function narrowFit(where, words) {
    const tb = pane0().locator('.selection-toolbar');
    const f = await fit(tb);
    const count = tb.locator('.selection-count');
    const [cb, t, col] = await boxes(count, tb, pane0().locator('.reader-column'));
    const ch = await hitCentre(count);
    const read = (await count.textContent()).trim();
    check(`${where}: the count and every control are inside the toolbar, each takes its own hit test, and the toolbar is inside the column`, read === words && inside(cb, t) && ch.ok && f.outside.length === 0 && f.missed.length === 0 && inside(t, col), `column ${Math.round(col.width)}px, "${read}" ${fmt(cb)} in toolbar ${fmt(t)}${ch.ok ? '' : `, count reaches ${ch.got}`}${f.outside.length ? `, outside: ${f.outside.join(', ')}` : ''}${f.missed.length ? `, missed: ${f.missed.join(', ')}` : ''}`);
    return tb;
}

async function highlightThenErase(where, tb) {
    const h = await realClick(tb.getByRole('button', { name: 'Highlight Yellow', exact: true }));
    await tint('.pane-wrapper', 2, true);
    check(`${where}: a click on Yellow highlights and clears the selection`, h.ok && await pane0().locator('.verse.selected').count() === 0 && await pane0().locator('.verse[data-verse="2"]').evaluate((el) => !!el.style.backgroundColor), h.ok ? '' : `click reached ${h.got}`);
    await ensureSelected(pane0(), 2);
    const e = await realClick(pane0().locator('.selection-toolbar').getByRole('button', { name: 'Remove highlight', exact: true }));
    await tint('.pane-wrapper', 2, false);
    const left = await pane0().locator('.verse[data-verse="2"]').evaluate((el) => el.style.backgroundColor);
    check(`${where}: a click on the eraser takes the highlight off`, e.ok && !left, e.ok ? left || 'clear' : `click reached ${e.got}`);
}

// ── The narrowest column a real layout gives: three panes, which keep 280px each however narrow the window ──
{
    await clearSelection();
    await page.click('#split-pane-btn');
    await page.waitForFunction(() => document.querySelectorAll('.pane-wrapper .verse[data-verse="2"]').length === 3, null, { timeout: 30000 });
    await page.setViewportSize({ width: 769, height: 768 });
    await settle();
    await tapVerse(pane0(), 2);
    const tb = await narrowFit('three panes at 769', `${(1).toLocaleString()} verse selected`);
    check('three panes at 769: the toolbar shows icons in two rows', await tb.evaluate((el) => getComputedStyle(el).flexDirection) === 'column');
    await highlightThenErase('three panes at 769', tb);
    await clearSelection();
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle();
    await page.locator('.pane-wrapper').nth(2).locator('.pane-close-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('.pane-wrapper').length === 2, null, { timeout: 10000 });
}

// ── The narrowest container mode: no real layout reaches it at the default text size since the rail is bounded by its pane, so the column is held at 126px ──
{
    await page.setViewportSize({ width: 1024, height: 768 });
    await settle();
    await page.addStyleTag({ content: '.pane-wrapper:first-child .reader-column { flex: none !important; width: 126px !important; }' });
    await settle();
    await tapVerse(pane0(), 2);
    let tb = await narrowFit('a 126px column', `${(1).toLocaleString()} verse selected`);
    await highlightThenErase('a 126px column', tb);
    await tapVerseTop(pane0(), 1);
    await tapVerseTop(pane0(), 12, true);
    tb = await narrowFit('a 126px column, 12 verses', `${(12).toLocaleString()} verses selected`);
    await clearSelection();
    await page.evaluate(() => document.querySelectorAll('style').forEach((st) => { if (st.textContent.includes('width: 126px !important')) st.remove(); }));
    await settle();
}

// ── Two panes at 1024: the left pane is too narrow for the rail beside its text, so the rail lies over it and the toolbar with it ──
{
    // Tabs an earlier block left in this pane's rail are closed first, so the rail opens empty
    if (await pane0().locator('.study-rail').count() === 0) await pane0().locator('.pane-header .rail-toggle-btn').click();
    await settle();
    for (let k = 0; k < 6 && await pane0().locator('.study-rail').count(); k++) {
        await pane0().locator('.study-rail .rail-header .rail-close').click();
        await settle();
    }
    await tapVerse(pane0(), 2);
    await pane0().locator('.pane-header .rail-toggle-btn').click();
    await pane0().locator('.study-rail').waitFor();
    await settle();
    // Hidden under the rail it is out of the accessibility tree, so it is found by its markup
    const yellow = pane0().locator('.selection-toolbar button[aria-label="Highlight Yellow"]');
    check('overlay: the covered toolbar is out of the accessibility tree', await pane0().getByRole('toolbar').count() === 0 && await yellow.count() === 1);
    const under = await yellow.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { rail: !!hit?.closest('.study-rail'), got: hit ? hit.className : 'nothing' };
    });
    check('overlay: the toolbar is under the rail (the hit test at Yellow reaches the rail)', under.rail, `reached ${under.got}`);
    const close = pane0().locator('.study-rail .rail-header button[aria-label="Close study rail"]');
    const c = await realClick(close);
    await settle();
    check('overlay: a click on the rail close button closes it and the selection is still there', c.ok && await pane0().locator('.study-rail').count() === 0 && await pane0().locator('.verse[data-verse="2"].selected').count() === 1, c.ok ? '' : `click reached ${c.got}`);
    await highlightThenErase('overlay closed', pane0().locator('.selection-toolbar'));

    // The commentary's Follow, the selection and the scroll survive the overlay going and coming back
    await pane0().locator('.reader-content').evaluate((e) => { e.scrollTop = 400; });
    await settle();
    await ensureSelected(pane0(), 2);
    const top = await pane0().locator('.reader-content').evaluate((e) => e.scrollTop);
    await pane0().locator('.pane-header .rail-toggle-btn').click();
    await pane0().locator('.study-rail .rail-empty-item', { hasText: 'Commentary' }).click();
    await pane0().locator('.commentary-panel').waitFor({ timeout: 20000 });
    await settle();
    // Follow comes with the commentary passage bar (#543); without it only the selection and the scroll are checked
    const followBtn = pane0().locator('.commentary-panel .follow-toggle');
    const hasFollow = await followBtn.count() > 0;
    if (hasFollow) { await followBtn.click(); await settle(); }
    const follow = hasFollow ? await followBtn.getAttribute('aria-pressed') : null;
    await pane0().locator('.pane-header .rail-toggle-btn').click();
    await settle();
    await pane0().locator('.pane-header .rail-toggle-btn').click();
    await pane0().locator('.commentary-panel').waitFor({ timeout: 20000 });
    await settle();
    const again = hasFollow ? await followBtn.getAttribute('aria-pressed') : null;
    const sel = await pane0().locator('.verse[data-verse="2"].selected').count();
    const now = await pane0().locator('.reader-content').evaluate((e) => e.scrollTop);
    check(`overlay hidden and shown again: ${hasFollow ? 'Follow, ' : ''}the selection and the scroll are as they were`, again === follow && sel === 1 && Math.abs(now - top) < 2, `${hasFollow ? `Follow ${follow} then ${again}, ` : 'no Follow on this branch, '}selected ${sel}, scrollTop ${top} then ${now}`);
    if (hasFollow) { await followBtn.click(); await settle(); }
    await realClick(pane0().locator('.study-rail .rail-header button[aria-label^="Close"]').last());
    await settle();
    if (await pane0().locator('.study-rail').count()) await realClick(pane0().locator('.study-rail .rail-header button[aria-label="Close study rail"]'));
    await settle();
    await clearSelection();
    await page.setViewportSize({ width: 1440, height: 900 });
    await settle();
}

check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
await ctx.close();
finish();
