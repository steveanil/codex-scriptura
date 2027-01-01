/**
 * Double-clicking a name that opens a rail tab (issue #532).
 *
 * Run with `pnpm test:e2e:name-clicks`. The first click of a double-click on
 * a lineage name, or on an entity name while the Entities layer is on, opens
 * a rail tab, which narrows the text column, so the second click and the
 * dblclick land on whatever reflowed under the pointer.
 * That rest of the sequence must do nothing: no lookup tab, no verse left
 * selected, no word left selected, nothing pressed inside the rail. Every
 * click here is real mouse input at a point taken from the word's client
 * rects and confirmed with elementFromPoint.
 */
import { atRest, BASE, ensureServer, launch, letTimersRun, makeChecker, namesMarked, openReader, waitForAsync } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 35 });
const pageErrors = [];

const ctx = await launch();
const page = await ctx.newPage();
page.on('pageerror', (e) => pageErrors.push(String(e)));

const SOLO = '.pane-wrapper';

/** Tab titles of the rail in `root`, the active one marked with '*'. Null when the rail is closed. */
const railTabs = (root = SOLO) => page.evaluate((root) => {
    const rail = document.querySelector(`${root} .study-rail`);
    if (!rail) return null;
    const strip = [...rail.querySelectorAll('.rail-tab')];
    if (strip.length) return strip.map((t) => `${t.querySelector('.rail-tab-title').textContent}${t.getAttribute('aria-selected') === 'true' ? '*' : ''}`);
    return rail.querySelector('.rail-empty') ? [] : [`${rail.querySelector('.rail-title').textContent}*`];
}, root);
const selected = (root = SOLO) => page.evaluate((root) => [...document.querySelectorAll(`${root} .verse.selected`)].map((v) => Number(v.dataset.verse)), root);
const wordSelection = () => page.evaluate(() => window.getSelection()?.toString() ?? '');
const show = (v) => JSON.stringify(v);

/**
 * The centre of a word in a verse, scrolled into view and confirmed by a
 * hit test. `lineage`: the word must hit a lineage mark; otherwise it must
 * hit plain verse text (no mark, divergence shading or badge), and with no
 * word given the first such word of the verse is taken.
 */
async function wordPoint(root, verse, word, { lineage = false, entity = false } = {}) {
    const p = await page.evaluate(({ root, verse, word, lineage, entity }) => {
        const v = document.querySelector(`${root} .verse[data-verse="${verse}"]`);
        if (!v) return { error: `no verse ${verse}` };
        v.scrollIntoView({ block: 'center' });
        const walker = document.createTreeWalker(v, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode()); ) {
            const re = word ? new RegExp(`\\b${word}\\b`, 'g') : /\b[A-Za-z]{4,}\b/g;
            for (let m; (m = re.exec(node.data)); ) {
                const r = document.createRange();
                r.setStart(node, m.index);
                r.setEnd(node, m.index + m[0].length);
                const rect = r.getClientRects()[0];
                if (!rect) continue;
                const x = rect.left + rect.width / 2;
                const y = rect.top + rect.height / 2;
                const hit = document.elementFromPoint(x, y);
                if (!hit || !v.contains(hit)) continue;
                const inLineage = !!hit.closest('mark.lineage');
                const inEntity = !!hit.closest('mark.entity') && !inLineage;
                const plain = !hit.closest('mark, .dv, sup, .verse-badges, .xref-row, .quotation-row');
                if (lineage ? inLineage : entity ? inEntity : plain) return { x, y, word: m[0], entity: hit.closest('mark')?.dataset.entityId };
            }
        }
        return { error: `no ${lineage ? 'lineage' : entity ? 'entity' : 'plain'} "${word ?? 'word'}" in verse ${verse}` };
    }, { root, verse, word, lineage, entity });
    if (p.error) throw new Error(p.error);
    return p;
}

async function closeRail(root = SOLO) {
    const rail = page.locator(`${root} .study-rail`);
    if (await rail.count() === 0) return;
    if (await page.locator(`${root} .rail-empty`).count() === 0) {
        await page.locator(`${root} [aria-label="Rail options"]`).click();
        await page.getByRole('menuitem', { name: 'Close all tabs' }).click();
    } else {
        await page.locator(`${root} .rail-close`).click();
    }
    await rail.waitFor({ state: 'detached', timeout: 5000 });
}

/** Genesis `chapter` in the solo reader on KJV, rail closed, nothing selected. */
async function fresh(chapter) {
    await page.goto(`${BASE}/read?book=Gen&chapter=${chapter}`);
    await page.waitForSelector(`${SOLO} .verse[data-verse="1"]`, { timeout: 60000 });
    await namesMarked(page);
    if (await page.locator('.study-rail').count() === 0) {
        // The rail may be hidden with tabs still resident; show it so they can be closed
        await page.click('.rail-toggle-btn');
        await page.waitForSelector('.study-rail', { timeout: 5000 });
    }
    await closeRail();
    for (const v of await selected()) {
        const p = await wordPoint(SOLO, v, null);
        await page.mouse.click(p.x, p.y);
    }
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    const clean = (await railTabs()) === null && (await selected()).length === 0;
    if (!clean) throw new Error(`could not reach a clean start on Gen ${chapter}`);
}

/**
 * Wait for the rail to show these tabs, then half a second more in which
 * nothing else may open. What the rail holds in the end is for the checks.
 */
async function settle(expected, root = SOLO) {
    for (const until = Date.now() + 10000; show(await railTabs(root)) !== show(expected) && Date.now() < until;) await page.waitForTimeout(50);
    await atRest(page, `${root} .study-rail, ${root} .reader-content`);
    await letTimersRun(page, 500);
}

/** Click plain verse text and wait for the selection to be `verses`. What it is in the end is for the check. */
async function clickText(p, verses, root = SOLO) {
    await page.mouse.click(p.x, p.y);
    for (const until = Date.now() + 5000; show(await selected(root)) !== show(verses) && Date.now() < until;) await page.waitForTimeout(50);
}

/** Switch the Entities layer, which is off to begin with. */
async function entitiesLayer(on) {
    await page.click('button.layers-btn');
    const row = page.locator('.layer-row', { hasText: 'Entities' });
    await row.click();
    await page.waitForFunction((on) => [...document.querySelectorAll('.layer-row')].find((r) => r.textContent.includes('Entities'))?.getAttribute('aria-checked') === String(on), on, { timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('.layers-menu', { state: 'detached', timeout: 5000 });
    // The next page load reads the layer from the saved layout
    await waitForAsync(page, `new Promise((resolve) => {
        const req = indexedDB.open('codex-scriptura');
        req.onsuccess = () => {
            const get = req.result.transaction('kv').objectStore('kv').get('splitPanes');
            get.onsuccess = () => { resolve(get.result?.value?.showEntities === ${on}); req.result.close(); };
        };
    })`, { what: `the Entities layer to be saved as ${on ? 'on' : 'off'}` });
}

/** Ids of the lineage marks the rail is focused on. */
const lineageFocus = () => page.evaluate(() => [...new Set([...document.querySelectorAll('mark.lineage-active')].map((m) => m.dataset.entityId))]);

try {
    await openReader(page);

    // ── Double-click with the rail closed ──
    for (const verse of [1, 6]) {
        await fresh(8);
        const p = await wordPoint(SOLO, verse, 'Noah', { lineage: true });
        await page.mouse.dblclick(p.x, p.y);
        await settle(['Lineage*']);
        const tabs = await railTabs();
        check(`Gen 8:${verse} double-click on Noah opens Lineage and nothing else`, show(tabs) === show(['Lineage*']), show(tabs));
        check(`Gen 8:${verse} double-click on Noah leaves no verse selected`, (await selected()).length === 0, show(await selected()));
        check(`Gen 8:${verse} double-click on Noah leaves no word selected`, (await wordSelection()) === '', show(await wordSelection()));
    }

    // ── A name that sits where the rail opens: the second click lands inside the rail ──
    {
        // In a window this wide the rail opens over the right half of the column, so the end of Gen 6:10,
        // "Shem, Ham, and Japheth", is under it wherever the lines happen to break
        await page.setViewportSize({ width: 1100, height: 900 });
        await fresh(6);
        await page.click('.rail-toggle-btn');
        await atRest(page, '.study-rail');
        const railLeft = await page.locator('.study-rail').evaluate((el) => el.getBoundingClientRect().left);
        await closeRail();
        const names = [];
        for (const name of ['Japheth', 'Ham', 'Shem']) names.push(await wordPoint(SOLO, 10, name, { lineage: true }));
        const p = names.find((q) => q.x > railLeft + 10);
        check('a lineage name sits under where the rail opens', !!p, `rail left ${Math.round(railLeft)}, ${names.map((q) => `${q.word} at ${Math.round(q.x)}`).join(', ')}`);
        if (p) {
            await page.mouse.dblclick(p.x, p.y);
            await settle(['Lineage*']);
            const under = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.study-rail'), p);
            const tabs = await railTabs();
            const focus = await lineageFocus();
            check('the double-clicked point is inside the opened rail', under, `${p.word} at ${Math.round(p.x)},${Math.round(p.y)}`);
            check(`the rail is open on Lineage only after a double-click on ${p.word}`, show(tabs) === show(['Lineage*']), show(tabs));
            check(`the lineage stays on ${p.word} (nothing in the rail was pressed)`, show(focus) === show([p.entity]), `${show(focus)} vs ${p.entity}`);
            check('the rail still names the source verse', /Gen 6:10/.test(await page.locator('.study-rail .rail-header').innerText()), await page.locator('.study-rail .rail-header').innerText());
            check(`double-click on ${p.word} at the edge leaves nothing selected`, (await selected()).length === 0 && (await wordSelection()) === '', `${show(await selected())} ${show(await wordSelection())}`);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
    }

    // ── A plain word still looks itself up ──
    {
        await fresh(8);
        const p = await wordPoint(SOLO, 20, 'altar');
        await page.mouse.dblclick(p.x, p.y);
        await settle(['altar*']);
        const tabs = await railTabs();
        check('Gen 8:20 double-click on altar opens a lookup for altar', show(tabs) === show(['altar*']), show(tabs));
        check('Gen 8:20 double-click on altar leaves no verse selected', (await selected()).length === 0, show(await selected()));
    }

    // ── A single click on a lineage name, then a separate click elsewhere ──
    {
        await fresh(8);
        let p = await wordPoint(SOLO, 1, 'Noah', { lineage: true });
        await page.mouse.click(p.x, p.y);
        await settle(['Lineage*']);
        check('a single click on Noah opens Lineage', show(await railTabs()) === show(['Lineage*']), show(await railTabs()));
        check('a single click on Noah selects no verse', (await selected()).length === 0, show(await selected()));

        p = await wordPoint(SOLO, 3, null);
        await clickText(p, [3]);
        check(`a later single click on "${p.word}" selects verse 3`, show(await selected()) === show([3]), show(await selected()));
        await clickText(p, []);

        // ── The rail is already open on Lineage, so nothing reflows ──
        p = await wordPoint(SOLO, 1, 'Noah', { lineage: true });
        await page.mouse.dblclick(p.x, p.y);
        await settle(['Lineage*']);
        const tabs = await railTabs();
        check('with Lineage already open, a double-click on Noah opens no lookup', show(tabs) === show(['Lineage*']), show(tabs));
        check('with Lineage already open, a double-click on Noah leaves nothing selected', (await selected()).length === 0 && (await wordSelection()) === '', `${show(await selected())} ${show(await wordSelection())}`);
    }

    // ── Entity names with the Entities layer on (Genesis 12) ──
    {
        await fresh(12);
        await entitiesLayer(true);
        const names = [[4, 'Lot'], [4, 'Haran'], [5, 'Lot'], [5, 'Haran'], [10, 'Egypt'], [11, 'Egypt'], [14, 'Egypt']];
        for (const [verse, name] of names) {
            await fresh(12);
            const p = await wordPoint(SOLO, verse, name, { entity: true });
            await page.mouse.dblclick(p.x, p.y);
            await settle([`${name}*`]);
            const tabs = await railTabs();
            const sel = await selected();
            const word = await wordSelection();
            check(`entities on: Gen 12:${verse} double-click on ${name} opens only ${name}, nothing selected`, show(tabs) === show([`${name}*`]) && sel.length === 0 && word === '', `tabs ${show(tabs)} verses ${show(sel)} word ${show(word)}`);
        }

        // The rail is open on Egypt from the last double-click, so nothing reflows
        const p = await wordPoint(SOLO, 4, 'Lot', { entity: true });
        await page.mouse.dblclick(p.x, p.y);
        await settle(['Egypt', 'Lot*']);
        const tabs = await railTabs();
        check('entities on, rail open on Egypt: a double-click on Lot makes Lot active and adds no lookup tab', show(tabs) === show(['Egypt', 'Lot*']), show(tabs));
        check('entities on, rail open: a double-click on Lot leaves nothing selected', (await selected()).length === 0 && (await wordSelection()) === '', `${show(await selected())} ${show(await wordSelection())}`);
    }
    {
        await fresh(12);
        let p = await wordPoint(SOLO, 4, 'Lot', { entity: true });
        await page.mouse.click(p.x, p.y);
        await settle(['Lot*']);
        check('entities on: a single click on Lot opens Lot', show(await railTabs()) === show(['Lot*']), show(await railTabs()));
        p = await wordPoint(SOLO, 6, null);
        await clickText(p, [6]);
        check(`entities on: a later single click on "${p.word}" selects verse 6`, show(await selected()) === show([6]), show(await selected()));
        await clickText(p, []);
    }
    {
        // With the layer off the name is plain text: the double-click looks the word up, as before
        await entitiesLayer(false);
        await fresh(12);
        const p = await wordPoint(SOLO, 4, 'Lot', { entity: true });
        await page.mouse.dblclick(p.x, p.y);
        await settle(['Lot*']);
        const tabs = await railTabs();
        const sel = await selected();
        const word = await wordSelection();
        // As on develop: one Lot tab, no verse selected, and the browser keeps the word selected
        check('entities off: Gen 12:4 double-click on Lot looks the word up, no verse selected', show(tabs) === show(['Lot*']) && sel.length === 0 && word === 'Lot', `tabs ${show(tabs)} verses ${show(sel)} word ${show(word)}`);
    }

    // ── Split view: the other pane is not affected ──
    {
        await fresh(8);
        await page.click('#split-pane-btn');
        await page.waitForSelector('.pane-extra .verse[data-verse="1"]', { timeout: 30000 });
        await page.waitForFunction(() => !document.querySelector('.pane-extra .reader-loading'), null, { timeout: 30000 });
        const LEFT = '.pane-wrapper:not(.pane-extra)';
        const RIGHT = '.pane-extra';
        await namesMarked(page, RIGHT);
        await closeRail(RIGHT);
        const rightStart = await selected(RIGHT);
        for (const v of rightStart) {
            const q = await wordPoint(RIGHT, v, null);
            await page.mouse.click(q.x, q.y);
        }

        let p = await wordPoint(LEFT, 1, 'Noah', { lineage: true });
        await page.mouse.dblclick(p.x, p.y);
        await settle(['Lineage*'], LEFT);
        check('split: a double-click on Noah in the left pane opens only Lineage there', show(await railTabs(LEFT)) === show(['Lineage*']), show(await railTabs(LEFT)));

        p = await wordPoint(RIGHT, 3, null);
        await clickText(p, [3], RIGHT);
        check(`split: a following click on "${p.word}" in the right pane selects its verse 3`, show(await selected(RIGHT)) === show([3]), show(await selected(RIGHT)));
        await clickText(p, [], RIGHT);

        p = await wordPoint(RIGHT, 3, null);
        await page.mouse.dblclick(p.x, p.y);
        await settle([`${p.word}*`], RIGHT);
        const rightTabs = await railTabs(RIGHT);
        check(`split: a double-click on "${p.word}" in the right pane still looks it up`, rightTabs?.length === 1 && rightTabs[0].toLowerCase().startsWith(p.word.toLowerCase()), show(rightTabs));

        await closeRail(RIGHT);
        await page.keyboard.press('Control+\\');
        await page.waitForSelector('.pane-extra', { state: 'detached', timeout: 10000 });
    }

    await closeRail();
    check('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
    check('suite ran to the end', false, String(e).split('\n')[0]);
}

await ctx.close();
if (server) process.kill(-server.pid);
finish();
