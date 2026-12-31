/**
 * Reading, selecting and studying from the keyboard (issue #515).
 *
 * Run with `pnpm test:e2e:keyboard`. Covers the whole way with real keys:
 * Tab into the text, move between verses and inside one, select, extend,
 * highlight, tag, write a note, open a footnote, a cross-reference, a name
 * and the commentary, and come back to the verse each time. In one pane, in
 * three, in a pane the rail lies over, at 200% text, with verses in a
 * paragraph and one per line, with verse numbers hidden, on Psalm 119, and
 * while a chapter is still loading. Also that a pointer and the keys that
 * scroll do what they did before, and that no id occurs twice in the page.
 *
 * What a screen reader is sent is read off the live region. No screen
 * reader runs here.
 */
import { BASE, ensureServer, ensureTranslationInstalled, launch, makeChecker, openReader, waitForAsync } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 159 });

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

const settle = (ms = 250) => page.waitForTimeout(ms);
const press = async (...keys) => { for (const k of keys) await page.keyboard.press(k); };
/** Press `key` until the focus is on what `is` describes; gives up, and says so in the check that follows. */
const seek = async (key, is, most = 60) => { for (let i = 0; i < most && !is(await at()); i++) await press(key); };

/** Where the focus is, in the words a reader would use for it. */
const at = () => page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { place: 'page' };
    const pane = [...document.querySelectorAll('.pane-wrapper')].findIndex((p) => p.contains(el));
    const place = el.closest('.verse-flow') ? 'text' : el.closest('.theme-popover') ? 'theme' : el.closest('.selection-toolbar') ? 'toolbar'
        : el.closest('.study-rail') ? 'rail' : el.closest('.annotation-sidebar') ? 'drawer' : el.closest('.reader-content') ? 'scroller' : 'elsewhere';
    const verse = el.closest('.verse')?.dataset.verse;
    return { place, pane, verse: verse ? Number(verse) : null, kind: el.classList[0] ?? el.tagName.toLowerCase(), name: el.getAttribute('aria-label') ?? el.textContent.trim(), ring: el.matches(':focus-visible') };
});
const say = (a) => `${a.place}${a.verse ? ` verse ${a.verse}` : ''} ${a.kind ?? ''} "${(a.name ?? '').slice(0, 40)}"`;
const onVerse = (a, n, pane = 0) => a.place === 'text' && a.kind === 'verse-num' && a.verse === n && a.pane === pane;
const pane = (i) => page.locator('.pane-wrapper').nth(i);
const selected = (i = 0) => pane(i).locator('.verse.selected').evaluateAll((els) => els.map((e) => Number(e.dataset.verse)));
const inText = (n) => page.waitForFunction((n) => document.activeElement?.closest('.verse')?.dataset.verse === String(n), n, { timeout: 5000 }).catch(() => {});

/** The last control before the text, then Tab: how a reader gets in. */
async function tabIntoText() {
    await page.focus(await page.locator('#study-rail-toggle').count() ? '#study-rail-toggle' : '.pane-wrapper .rail-toggle-btn, .pane-wrapper .pane-header button:last-of-type');
    for (let i = 0; i < 8; i++) {
        await press('Tab');
        if ((await at()).place === 'text') return i + 1;
    }
    return 0;
}
async function goToVerse(n) {
    if ((await at()).place !== 'text') await tabIntoText();
    await press('Home');
    for (let i = 1; i < n; i++) await press('ArrowDown');
}

/** Everything put in the live regions from now on: the app's log and its toasts. */
async function listen() {
    await page.evaluate(() => {
        window.__heard ??= [];
        window.__heard.length = 0;
        if (window.__listening) return;
        window.__listening = true;
        const hear = new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) {
            const words = (n.querySelector?.('.toast-message') ?? n).textContent?.trim();
            if (words) window.__heard.push(words);
        } });
        for (const region of document.querySelectorAll('[role="log"], .toaster')) hear.observe(region, { childList: true, subtree: true });
    });
}
const heard = async () => { await settle(900); return page.evaluate(() => window.__heard.splice(0)); };

/** The verse with the focus: wholly on screen, clear of the toolbar, with its ring. */
const verseSeen = () => page.evaluate(() => {
    const v = document.activeElement.closest('.verse');
    const box = v.closest('.reader-content').getBoundingClientRect();
    const dock = v.closest('.reader-column').querySelector('.selection-toolbar')?.getBoundingClientRect();
    const r = v.getBoundingClientRect(), s = getComputedStyle(v);
    const foot = dock ? Math.min(dock.top, box.bottom) : box.bottom;
    return { ok: r.top >= box.top && (r.bottom <= foot + 1 || r.height > foot - box.top - 16), ring: s.outlineStyle === 'solid' && parseFloat(s.outlineWidth) >= 3, detail: `verse ${Math.round(r.top)}..${Math.round(r.bottom)}, text ${Math.round(box.top)}..${Math.round(foot)}` };
});

async function open(book, chapter) {
    await page.goto(`${BASE}/read?book=${book}&chapter=${chapter}`);
    await page.waitForSelector(`.verse[data-osis="${book}.${chapter}.1"]`, { timeout: 30000 });
    await settle(500);
    await listen();
}
async function setLayer(label, on) {
    await page.click('.layers-btn');
    const row = page.locator('.layer-row', { hasText: label }).first();
    if ((await row.getAttribute('aria-checked') === 'true') !== on) await row.click();
    await press('Escape');
    await settle(200);
}
/** A point on verse n's own words, for the mouse. */
async function clickVerse(n, { shift = false, scope = pane(0) } = {}) {
    const p = await scope.locator(`.verse[data-verse="${n}"]`).evaluate((el) => {
        el.scrollIntoView({ block: 'nearest' });
        for (const r of el.getClientRects()) for (let x = r.left + 4; x < r.right - 4; x += 6) {
            const y = r.top + r.height / 2, hit = document.elementFromPoint(x, y);
            if (hit?.closest('.verse') === el && !hit.closest('mark, sup, .dv, .verse-badges')) return { x, y };
        }
        return null;
    });
    if (!p) throw new Error(`no clickable point on verse ${n}`);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y);
    if (shift) await page.keyboard.up('Shift');
    await settle(100);
}
/** The middle of a word in verse n, for the mouse. */
const wordIn = (n, word, scope = pane(0)) => scope.locator(`.verse[data-verse="${n}"]`).evaluate((el, word) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
        const k = t.textContent.indexOf(word);
        if (k < 0) continue;
        const r = document.createRange(); r.setStart(t, k); r.setEnd(t, k + word.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2, inName: !!t.parentElement.closest('mark') };
    }
    throw new Error(`no "${word}" in the verse`);
}, word);
/** Press at one point, move to another, let go, as a hand does. */
async function dragFrom(a, b) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.move(a.x + 12, a.y + 6, { steps: 4 });
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    await settle(400);
}
const takeSelection = () => page.evaluate(() => { const t = getSelection().toString(); getSelection().removeAllRanges(); return t; });
const scrolled = (i = 0) => pane(i).locator('.reader-content').evaluate((e) => Math.round(e.scrollTop));
const duplicateIds = () => page.evaluate(() => {
    const seen = new Map();
    for (const e of document.querySelectorAll('[id]')) seen.set(e.id, (seen.get(e.id) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([id, n]) => `${id} x${n}`);
});

// ─── One pane ─────────────────────────────────────────────────

await openReader(page);
// On a new profile the reader opens long before the rest of the library is in. Until then no name is marked and no commentary there
await waitForAsync(page, async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const held = await new Promise((res, rej) => { const r = db.transaction('datasets').objectStore('datasets').getAllKeys(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    db.close();
    return ['persons', 'places', 'events', 'dictionary', 'commentary:catena-aurea'].every((id) => held.includes(id));
}, { timeout: 600000, interval: 1000, what: 'the library to be installed' });
for (const [layer, on] of [['Entities', false], ['Cross-references', false], ['Footnotes', true], ['Verse numbers', true]]) await setLayer(layer, on);
await listen();
{
    const tabs = await tabIntoText();
    let a = await at();
    check('Tab goes from the bar into the text, on verse 1', tabs > 0 && onVerse(a, 1), say(a));
    check('the verse says what it is and that it is not selected', a.name === 'Verse 1' && await page.getAttribute('.verse[data-verse="1"] .verse-num', 'aria-pressed') === 'false', a.name);
    check('the ring goes round the whole verse', (await verseSeen()).ring);
    check('the words of a verse have no role of their own', await page.locator('.verse[role], .verse[tabindex]').count() === 0);
    check('the text is one Tab stop', await page.locator('.verse-flow [tabindex="0"], .verse-flow button:not([tabindex]), .verse-flow a:not([tabindex])').count() === 1);
    await press('Tab');
    a = await at();
    check('one Tab leaves the text', a.place !== 'text' && a.place !== 'scroller', say(a));
    if (a.place !== 'page') await press('Shift+Tab'); else await tabIntoText();
    a = await at();
    check('Shift+Tab comes back to the same verse', onVerse(a, 1), say(a));
    await press('Shift+Tab');
    a = await at();
    check('and one more leaves it at the other side', a.place === 'elsewhere', say(a));

    await tabIntoText();
    await press('ArrowDown', 'ArrowDown');
    check('Down moves verse by verse', onVerse(await at(), 3), say(await at()));
    await press('ArrowUp');
    check('Up moves back', onVerse(await at(), 2), say(await at()));
    await press('End');
    a = await at();
    check('End goes to the last verse, on screen', onVerse(a, 31) && (await verseSeen()).ok, `${say(a)}; ${(await verseSeen()).detail}`);
    await press('Home');
    check('Home goes to the first', onVerse(await at(), 1) && (await verseSeen()).ok, (await verseSeen()).detail);
    check('moving about says nothing extra', (await heard()).length === 0);
}
{
    await goToVerse(3);
    await press('Space');
    check('Space selects the verse and leaves the focus on it', (await selected()).join() === '3' && onVerse(await at(), 3), `${await selected()}; ${say(await at())}`);
    let said = await heard();
    check('the selection is said once', said.join('|') === 'Verse 3 selected', said.join('|'));
    check('the number is pressed', await page.getAttribute('.verse[data-verse="3"] .verse-num', 'aria-pressed') === 'true');
    await press('Shift+ArrowDown', 'Shift+ArrowDown');
    check('Shift+Down extends', (await selected()).join() === '3,4,5' && onVerse(await at(), 5), `${await selected()}`);
    said = await heard();
    check('and the range is said once', said.join('|') === 'Verses 3 to 5 selected', said.join('|'));
    await press('Shift+ArrowUp');
    check('Shift+Up shrinks', (await selected()).join() === '3,4', `${await selected()}`);
    await press('Shift+ArrowUp', 'Shift+ArrowUp');
    check('and goes on to the other side of the verse it started at', (await selected()).join() === '2,3', `${await selected()}`);
    await heard();
    await page.keyboard.down('Shift');
    for (let i = 0; i < 12; i++) { await page.keyboard.down('ArrowDown'); await page.waitForTimeout(i === 0 ? 600 : 40); }
    await page.keyboard.up('ArrowDown');
    await page.keyboard.up('Shift');
    said = await heard();
    check('a held Shift+Down is one message', said.join('|') === 'Verses 3 to 14 selected', said.join('|'));
    check('the verse reached is clear of the toolbar', (await verseSeen()).ok, (await verseSeen()).detail);
    await press('Escape');
    check('Escape clears the selection and keeps the verse', (await selected()).length === 0 && onVerse(await at(), 14), say(await at()));
    said = await heard();
    check('and that is said', said.join('|') === 'Selection cleared', said.join('|'));

    await goToVerse(6);
    await press('Enter');
    check('Enter selects too', (await selected()).join() === '6');
    await press('ArrowDown', 'ArrowDown', 'Shift+ArrowDown');
    const byKeys = (await selected()).join();
    await press('Escape');
    await clickVerse(6);
    await clickVerse(9, { shift: true });
    check('Shift and an arrow select what a Shift+click there does', byKeys === '6,7,8,9' && (await selected()).join() === byKeys, `keys ${byKeys}, clicks ${await selected()}`);
}
{
    // Still selected with the mouse
    let a = await at();
    check('a click selects without taking the focus into the text', a.place === 'page', say(a));
    const top = await page.evaluate(() => document.querySelector('.reader-content').scrollTop);
    await press('ArrowDown', 'ArrowDown', 'ArrowDown');
    await settle(400);
    const after = await page.evaluate(() => document.querySelector('.reader-content').scrollTop);
    a = await at();
    check('after a click the arrows still scroll', after > top && a.place === 'page', `${top} to ${after}; ${say(a)}`);
    await press('Escape');
    check('Escape clears a selection made with the mouse', (await selected()).length === 0);
    const num = await page.locator('.verse[data-verse="4"] .verse-num').evaluate((e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.mouse.click(...num);
    await page.keyboard.down('Shift');
    a = await at();
    check('nor does a click on the number itself', (await selected()).join() === '4' && a.place === 'page', `${await selected()}; ${say(a)}`);
    await page.keyboard.up('Shift');
    await press('Escape');
}

{
    // Double-clicks on a number, the four events with no wait between them, as when the page is busy
    const cdp = await ctx.newCDPSession(page);
    const lost = [];
    for (let i = 0; i < 12; i++) {
        const n = 2 + (i % 6);
        const [x, y] = await page.locator(`.verse[data-verse="${n}"] .verse-num`).evaluate((e) => { e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
        await page.mouse.move(x, y);
        await Promise.all([1, 2].flatMap((clickCount) => ['mousePressed', 'mouseReleased'].map((type) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount }))));
        await settle(120);
        const stop = await page.locator('.verse-flow [tabindex="0"]').evaluateAll((els) => els.map((e) => e.closest('.verse').dataset.verse).join());
        if (stop !== String(n)) lost.push(`verse ${n}: ${stop || 'none'}`);
    }
    await cdp.detach();
    const tabs = await tabIntoText();
    check('double-clicks on a number, however fast, leave the text its Tab stop', lost.length === 0 && tabs > 0, `${lost.length} of 12 wrong: ${lost.join('; ')}; Tab ${say(await at())}`);
    await page.evaluate(() => document.activeElement.blur());
    await press('Escape');
}
{
    // A toolbar button pressed with the mouse, then a key
    await clickVerse(4);
    const copy = await page.locator('.selection-toolbar .action-btn', { hasText: 'Copy' }).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.mouse.click(...copy);
    await press('Escape');
    await settle();
    const left = await at();
    await press('ArrowDown', 'ArrowDown');
    await settle(400);
    const a = await at();
    check('a mouse reader who presses Copy and then Escape is not put into the text, nor by Down after that', (await selected()).length === 0 && left.place === 'page' && a.place === 'page' && await page.locator('.verse.in-use').count() === 0, `${say(left)}; ${say(a)}`);
}
{
    // Dragging: a number to the scratch pad, and a text selection that starts on a name
    await page.click('#scratch-pad-toggle');
    await page.waitForSelector('.scratch-pad.open');
    await settle(500);
    const pad = page.locator('#scratch-pad-text');
    const before = await pad.inputValue();
    const into = await pad.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 80 }; });
    const numberOf = (n) => pane(0).locator(`.verse[data-verse="${n}"] .verse-num`).evaluate((e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await pad.fill('');
    await page.evaluate(() => document.activeElement.blur());
    await dragFrom(await numberOf(2), into);
    check('a verse number is dragged to the scratch pad', /Gen 1:2 /.test(await pad.inputValue()), JSON.stringify((await pad.inputValue()).slice(-30)));
    await pad.fill('');
    await goToVerse(5);
    await dragFrom(await numberOf(5), into);
    let a = await at();
    check('and the number of the verse the keyboard is on', /Gen 1:5 /.test(await pad.inputValue()), JSON.stringify((await pad.inputValue()).slice(-30)));
    check('a drag leaves the text its one Tab stop', await page.locator('.verse-flow [tabindex="0"]').count() === 1 && await page.locator('.verse-num:not([tabindex])').count() === 0, say(a));
    await pad.fill(before);
    await press('Control+Shift+KeyP');
    await page.waitForSelector('.scratch-pad.open', { state: 'detached', timeout: 5000 }).catch(() => {});
    await page.evaluate(() => document.activeElement.blur());

    const lookedUp = async (n, word) => {
        const p = await wordIn(n, word);
        await page.mouse.dblclick(p.x, p.y);
        await page.waitForSelector('.study-rail .rail-title', { timeout: 5000 }).catch(() => {});
        await settle(400);
        const title = await page.locator('.study-rail .rail-title').textContent({ timeout: 500 }).catch(() => 'no rail');
        if (await page.locator('.study-rail .rail-close').count()) await page.click('.study-rail .rail-close');
        await page.evaluate(() => getSelection().removeAllRanges());
        return title.trim();
    };
    const plain = await lookedUp(3, 'God');
    check('a double-click on a name looks it up', plain === 'God', plain);
    await setLayer('Entities', true);
    await clickVerse(1);
    await press('Escape');
    await page.waitForSelector('.verse[data-verse="3"] mark.entity', { state: 'attached' });
    let from = await wordIn(3, 'God');
    await dragFrom(from, await wordIn(4, 'light'));
    let text = await takeSelection();
    check('a text selection can start on a name with the Entities layer on', from.inName && text.length > 20 && await page.locator('.study-rail').count() === 0 && (await selected()).length === 0, JSON.stringify(text.slice(0, 50)));
    const named = await lookedUp(3, 'God');
    check('and a double-click there still opens it', named === 'God', named);
    await setLayer('Entities', false);
    await open('Gen', 10);
    from = await wordIn(2, 'Japheth');
    await dragFrom(from, await wordIn(3, 'Gomer'));
    text = await takeSelection();
    check('and on a name of the Table of Nations with no layer on', from.inName && text.length > 15, JSON.stringify(text.slice(0, 50)));
    await open('Gen', 1);
}

// ─── The toolbar ──────────────────────────────────────────────
{
    await goToVerse(5);
    await press('Space', 'Tab');
    let a = await at();
    check('after selecting, Tab goes to the toolbar', a.place === 'toolbar', say(a));
    await press('ArrowRight');
    const second = await at();
    await press('End');
    const last = await at();
    await press('ArrowRight');
    const wrapped = await at();
    check('the arrows move along the toolbar and round it', second.place === 'toolbar' && second.name !== a.name && last.name === 'Clear' && wrapped.name === a.name, `${a.name}, ${second.name}, ${last.name}, ${wrapped.name}`);
    await press('End', 'Tab');
    a = await at();
    check('one Tab leaves the toolbar', a.place !== 'toolbar', say(a));
    await press('Shift+Tab');
    a = await at();
    check('and Shift+Tab comes back to the button last used', a.place === 'toolbar' && a.name === 'Clear', say(a));
    await press('Enter');
    await inText(5);
    a = await at();
    check('Clear gives the focus back to the verse', (await selected()).length === 0 && onVerse(a, 5) && a.ring, say(a));

    await heard();
    await press('Space');
    await heard();
    await press('Tab', 'Enter');
    await inText(5);
    // The focus is back at once; the message comes when the highlight is written, however long that takes
    await page.waitForFunction(() => window.__heard.length > 0, null, { timeout: 5000 }).catch(() => {});
    let said = await heard();
    a = await at();
    check('a highlight is said, and nothing else', said.join('|') === 'Verse 5 highlighted', said.join('|'));
    check('and the verse says that it has one', a.name === 'Verse 5, highlighted', a.name);
    const tint = await page.locator('.verse[data-verse="5"]').getAttribute('style');
    check('a highlight is saved, and the focus goes back to the verse', /background-color/.test(tint ?? '') && onVerse(a, 5), `${tint}; ${say(a)}`);
    await press('Space');
    await heard();
    await press('Tab', 'ArrowRight');
    await seek('ArrowRight', (a) => a.name === 'Remove highlight');
    await press('Enter');
    await inText(5);
    await page.waitForFunction(() => !/background/.test(document.querySelector('.verse[data-verse="5"]').getAttribute('style') ?? ''), null, { timeout: 5000 }).catch(() => {});
    check('and taken off again from the keyboard', !/background/.test(await page.locator('.verse[data-verse="5"]').getAttribute('style') ?? '') && onVerse(await at(), 5), say(await at()));
    said = await heard();
    check('that is one message too, and the verse is "Verse 5" again', said.join('|') === 'Highlight deleted' && (await at()).name === 'Verse 5', `${said.join('|')}; ${(await at()).name}`);
    await seek('Tab', (a) => a.name === 'Undo');
    const onUndo = await at();
    await press('Enter');
    await inText(5);
    said = await heard();
    a = await at();
    check('Undo says that it is back, and goes back to the verse', onUndo.name === 'Undo' && said.join('|') === 'Highlight restored' && onVerse(a, 5) && a.name === 'Verse 5, highlighted' && a.ring, `${say(onUndo)}; ${said.join('|')}; ${say(a)}`);
    await press('Space', 'Tab');
    await seek('ArrowRight', (a) => a.name === 'Remove highlight');
    await press('Enter');
    await inText(5);
    await heard();

    await press('Space', 'Tab');
    await seek('ArrowRight', (a) => a.name === 'Theme');
    await press('Enter');
    await page.waitForSelector('.theme-input');
    a = await at();
    check('Theme opens with the focus in its field', a.place === 'theme', say(a));
    await page.keyboard.type('zz');
    await press('Escape');
    a = await at();
    check('Escape closes the theme field first, back on its button, selection kept', await page.locator('.theme-popover').count() === 0 && a.place === 'toolbar' && a.name === 'Theme' && (await selected()).join() === '5', say(a));
    await press('Escape');
    await inText(5);
    check('the next Escape clears the selection, back on the verse', (await selected()).length === 0 && onVerse(await at(), 5), say(await at()));
}
{
    // A note, from the verse and back to it
    await goToVerse(2);
    await press('Space', 'Tab');
    await seek('ArrowRight', (a) => a.name === 'Note');
    await press('Enter');
    await page.waitForSelector('.annotation-sidebar textarea');
    await settle();
    let a = await at();
    check('Note opens the drawer with the focus in the note', a.place === 'drawer' && a.name === 'Note text', say(a));
    await page.keyboard.type('Keyboard suite note');
    await press('Escape');
    check('Escape in the drawer leaves the selection and the draft', (await selected()).join() === '2' && await page.inputValue('.annotation-sidebar textarea') === 'Keyboard suite note');
    await heard();
    await press('Control+Enter');
    await page.waitForSelector('.verse[data-verse="2"] .verse-num.has-note', { timeout: 5000 });
    const saved = await heard();
    check('a saved note is one message', saved.join('|') === 'Note saved', saved.join('|'));
    a = await at();
    check('once saved the focus is still in the drawer', a.place === 'drawer', say(a));
    await press('Enter');
    await inText(2);
    a = await at();
    check('closing the drawer goes back to the verse', await page.locator('.annotation-sidebar').count() === 0 && onVerse(a, 2) && a.ring, say(a));
    check('which says that it has a note', a.name === 'Verse 2, has a note', a.name);
    await press('Space', 'Tab');
    await seek('ArrowRight', (a) => a.name === 'Edit note');
    await press('Enter');
    await page.waitForSelector('.annotation-sidebar .note-editor textarea');
    await settle();
    a = await at();
    check('Edit note goes to the note itself', a.place === 'drawer' && await page.evaluate(() => document.activeElement.value) === 'Keyboard suite note', say(a));
    await press('Escape');
    await settle();
    check('Escape there closes the editor, not the drawer', await page.locator('.annotation-sidebar').count() === 1 && await page.locator('.annotation-sidebar .note-editor').count() === 0 && (await at()).place === 'drawer', say(await at()));
    // Off again, with the mouse
    await page.locator('.annotation-sidebar').getByRole('button', { name: /delete/i }).first().click();
    await page.click('.annotation-sidebar .sidebar-header .close-btn');
    await page.waitForFunction(() => !document.querySelector('.verse-num.has-note'), null, { timeout: 5000 }).catch(() => {});
    a = await at();
    check('closed with the mouse, it does not', a.place === 'page', say(a));
    await press('Escape');
}

// ─── Inside a verse ───────────────────────────────────────────
{
    await setLayer('Cross-references', true);
    await page.waitForSelector('.xref-indicator');
    await goToVerse(4);
    check('with badges on it is still one Tab stop', await page.locator('.verse-flow [tabindex="0"]').count() === 1);
    const kinds = [];
    for (let i = 0; i < 8; i++) {
        const a = await at();
        kinds.push(a.kind);
        await press('ArrowRight');
        if ((await at()).kind === a.kind && (await at()).name === a.name) break;
    }
    check('Right goes through the number, the footnote letters and the badge', kinds[0] === 'verse-num' && kinds.includes('fn-call') && kinds.at(-1) === 'xref-indicator', kinds.join());
    check('and stays in its verse at the end', (await at()).verse === 4);
    const tabStops = await page.locator('.verse-flow [tabindex="0"]').count();
    await press('Shift+Tab');
    let a = await at();
    check('from the badge too, one Shift+Tab leaves the text', tabStops === 1 && a.place === 'elsewhere', `${tabStops} stops; ${say(a)}`);
    await tabIntoText();
    check('and Tab comes back to the verse', onVerse(await at(), 4), say(await at()));

    await press('ArrowRight', 'Enter');
    await page.waitForSelector('.verse-notes');
    a = await at();
    check('Enter opens the footnote, the focus stays on its letter', a.kind === 'fn-call' && a.verse === 4 && await page.locator('.fn-call[aria-expanded="true"]').count() === 1, say(a));
    await press('Escape');
    a = await at();
    check('Escape closes it, still on the letter', await page.locator('.verse-notes').count() === 0 && a.kind === 'fn-call' && a.verse === 4, say(a));

    await press('ArrowLeft', 'Space');
    await seek('ArrowRight', (a) => a.kind === 'xref-indicator');
    await press('Enter');
    await page.waitForSelector('.xref-row');
    await press('ArrowRight');
    a = await at();
    check('Right goes on from the badge into the row it opened', a.kind === 'xref-pill', say(a));
    await press('Tab');
    a = await at();
    check('Tab leaves the open row as well, for the toolbar', a.place === 'toolbar', say(a));
    await press('Shift+Tab');
    await seek('ArrowRight', (a) => a.kind === 'xref-pill');
    await press('Escape');
    a = await at();
    check('Escape closes the row and goes back to its badge', await page.locator('.xref-row').count() === 0 && a.kind === 'xref-indicator' && a.verse === 4 && (await selected()).join() === '4', say(a));
    await press('Escape');
    check('and the next one clears the selection', (await selected()).length === 0 && (await at()).verse === 4, say(await at()));

    await goToVerse(1);
    await seek('ArrowRight', (a) => a.kind === 'xref-indicator');
    await press('Enter');
    await page.waitForSelector('.xref-more-btn');
    await seek('ArrowRight', (a) => a.name?.startsWith('+'));
    await press('Enter');
    await settle();
    a = await at();
    check('"+N more" goes on to the first passage it adds', a.kind === 'xref-pill', say(a));
    const goingTo = a.name;
    await press('Enter');
    await page.waitForFunction(() => !document.querySelector('.verse[data-osis="Gen.1.1"]'), null, { timeout: 10000 });
    await page.waitForFunction(() => document.activeElement?.closest('.verse'), null, { timeout: 5000 }).catch(() => {});
    await settle(400);
    a = await at();
    check('a passage followed from the text puts the focus on its verse', a.place === 'text' && a.kind === 'verse-num' && goingTo.endsWith(`:${a.verse}`), `${goingTo}: ${say(a)}`);
    await press('Alt+ArrowLeft');
    await page.waitForSelector('.verse[data-osis="Gen.1.1"]', { timeout: 10000 });
    await page.waitForFunction(() => document.activeElement?.closest('.verse'), null, { timeout: 5000 }).catch(() => {});
    a = await at();
    check('Back keeps the focus in the text', a.place === 'text', say(a));
    await setLayer('Cross-references', false);
}
{
    // Names, and the rail
    await open('Gen', 12);
    check('a name is no control while its layer is off', await page.locator('mark.entity:not(.lineage)').count() > 0 && await page.locator('mark.entity:not(.lineage)[role], mark.entity:not(.lineage)[tabindex]').count() === 0);
    await setLayer('Entities', true);
    const named = await page.locator('mark.entity:not(.lineage)').first().evaluate((m) => Number(m.closest('.verse').dataset.verse));
    await goToVerse(named);
    await seek('ArrowRight', (a) => a.kind === 'entity', 5);
    let a = await at();
    const name = a.name;
    check('with it on, Right goes to a name', a.kind === 'entity' && a.verse === named, say(a));
    await heard();
    await press('Enter');
    await page.waitForSelector('.study-rail');
    let said = await heard();
    check('opening a name says what opened', said.join('|') === `${(await page.locator('.rail-title').textContent()).trim()} opened in the study rail`, said.join('|'));
    a = await at();
    check('Enter opens the name in the rail, the focus stays on it', a.kind === 'entity' && a.name === name && (await page.locator('.rail-title').textContent()) !== '', say(a));
    await press('Tab');
    await seek('Tab', (a) => a.kind === 'rail-btn' && a.name.startsWith('Close'));
    await press('Enter');
    await inText(named);
    a = await at();
    check('closing the rail goes back to the name', await page.locator('.study-rail').count() === 0 && a.kind === 'entity' && a.name === name && a.ring, say(a));
    // With the layer off a name is a control only while its own tab is in front: pressing it closes the tab
    await press('Enter');
    await page.waitForSelector('.study-rail');
    await setLayer('Entities', false);
    await goToVerse(named);
    await seek('ArrowRight', (a) => a.kind === 'entity', 5);
    await heard();
    await press('Enter');
    await page.waitForSelector('.study-rail', { state: 'detached', timeout: 5000 }).catch(() => {});
    said = await heard();
    a = await at();
    check('pressing it again closes it, says so, and leaves the focus on its verse', await page.locator('.study-rail').count() === 0 && a.place === 'text' && a.verse === named && said.join('|') === `${name} closed`, `${say(a)}; ${said.join('|')}`);

    await open('Gen', 10);
    await goToVerse(1);
    await press('ArrowRight');
    a = await at();
    check('a name of the Table of Nations is a control with the layer off', a.kind === 'entity' && a.verse === 1, say(a));
    await heard();
    await press('Enter');
    await page.waitForSelector('.lineage-active');
    said = await heard();
    check('its lineage is said too', said.join('|') === `Lineage of ${a.name} opened in the study rail`, said.join('|'));
    const b = await at();
    check('its verse is drawn again and the focus is still on it', b.kind === 'entity' && b.name === a.name && b.ring, say(b));
    await page.click('.study-rail .rail-close');
}
{
    // The commentary: from a verse, to a source, and back
    await open('John', 3);
    await goToVerse(5);
    await press('Space', 'Control+k');
    await page.waitForFunction(() => document.activeElement?.closest('.palette'), null, { timeout: 5000 });
    await page.keyboard.type('open commentary');
    await page.waitForFunction(() => /Open commentary/.test(document.querySelector('.palette')?.textContent ?? ''), null, { timeout: 5000 });
    // Opened for the first time the palette makes the search index, and the page does nothing else meanwhile (issue #77)
    await page.waitForFunction(() => !/building index/.test(document.querySelector('.palette')?.textContent ?? ''), null, { timeout: 120000 });
    await press('Escape');
    check('Escape in the palette closes the palette only', await page.locator('.palette').count() === 0 && (await selected()).join() === '5');
    await press('Control+k');
    await page.waitForFunction(() => document.activeElement?.closest('.palette'), null, { timeout: 5000 });
    await page.keyboard.type('open commentary');
    await page.waitForFunction(() => /Open commentary/.test(document.querySelector('.palette')?.textContent ?? ''), null, { timeout: 5000 });
    await press('Enter');
    await page.waitForFunction(() => document.activeElement?.classList.contains('passage-ref'), null, { timeout: 15000 }).catch(() => {});
    let a = await at();
    check('Open commentary takes the focus to it', a.place === 'rail' && a.kind === 'passage-ref', say(a));
    // The bar comes first, the passage under it when it has been read
    await page.waitForSelector('.study-rail .page-link', { timeout: 15000 });
    const passed = [];
    let href = null;
    for (let i = 0; i < 12 && !href; i++) {
        await press('Tab');
        const link = await page.evaluate(() => (document.activeElement.matches('.study-rail .page-link') ? document.activeElement.href : null));
        passed.push((await at()).name?.slice(0, 20));
        href = link;
    }
    check('Tab reaches the scanned page an excerpt was read from', /archive\.org/.test(href ?? ''), href ?? passed.join(' > '));
    await seek('Shift+Tab', (a) => a.kind === 'rail-btn');
    a = await at();
    check('Shift+Tab goes back up to the rail\'s Close', a.name.startsWith('Close'), say(a));
    await press('Enter');
    await inText(5);
    a = await at();
    check('closing the commentary goes back to the verse, still selected', onVerse(a, 5) && (await selected()).join() === '5' && a.ring, say(a));
    await press('Escape');
}

// ─── Coming back ──────────────────────────────────────────────
{
    await open('Ps', 119);
    await setLayer('Cross-references', true);
    /** From verse n with the keys: its badge, its first passage, and there. */
    const follow = async (n) => {
        await goToVerse(n);
        await seek('ArrowRight', (a) => a.kind === 'xref-indicator', 10);
        await press('Enter');
        await page.waitForSelector('.xref-row');
        await press('ArrowRight', 'Enter');
        await page.waitForFunction(() => !document.querySelector('.verse[data-osis="Ps.119.1"]'), null, { timeout: 10000 });
        await settle(600);
    };
    const cameBack = async () => { await page.waitForSelector('.verse[data-osis="Ps.119.1"]', { timeout: 10000 }); await settle(900); };
    await follow(100);
    check('a passage followed from Psalm 119:100 has the focus', (await at()).place === 'text', say(await at()));
    await press('Alt+ArrowLeft');
    await cameBack();
    let a = await at();
    check('Back is on verse 100 again, on screen, with its ring', onVerse(a, 100) && (await verseSeen()).ok && (await verseSeen()).ring, `${say(a)}; ${(await verseSeen()).detail}`);
    await press('ArrowDown');
    check('and Down goes on from there', onVerse(await at(), 101), say(await at()));

    // The keyboard's verse was scrolled away with the wheel before leaving
    await goToVerse(3);
    await page.mouse.move(500, 500);
    await page.mouse.wheel(0, 5000);
    await settle(600);
    let place = await scrolled();
    await press('Control+k');
    await page.waitForFunction(() => document.activeElement?.closest('.palette'), null, { timeout: 5000 });
    await page.keyboard.type('John 3');
    await page.waitForFunction(() => /Jump to reference/.test(document.querySelector('.palette')?.textContent ?? ''), null, { timeout: 5000 });
    await press('Enter');
    await page.waitForSelector('.verse[data-osis="John.3.1"]', { timeout: 10000 });
    await settle(600);
    await tabIntoText();
    await press('Alt+ArrowLeft');
    await cameBack();
    a = await at();
    check('a verse scrolled away before leaving is not jumped to: the old place, on a verse on screen', Math.abs(await scrolled() - place) < 200 && a.place === 'text' && a.verse > 20 && (await verseSeen()).ok, `${place}, then ${await scrolled()}; ${say(a)}; ${(await verseSeen()).detail}`);
    await setLayer('Cross-references', false);

    // A mouse reader comes back to the scroll place, and the focus stays on the page
    const middleOf = (loc) => loc.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
    await page.evaluate(() => document.activeElement.blur());
    await clickVerse(await page.evaluate(() => { const c = document.querySelector('.reader-content').getBoundingClientRect(); return Number([...document.querySelectorAll('.verse')].find((v) => v.getBoundingClientRect().top > c.top + 100)?.dataset.verse); }));
    await page.mouse.move(500, 500);
    await page.mouse.wheel(0, -1500);
    await settle(600);
    place = await scrolled();
    await page.mouse.click(...await middleOf(page.locator('#next-chapter')));
    await page.waitForSelector('.verse[data-osis="Ps.120.1"]', { timeout: 10000 });
    await settle(600);
    await page.mouse.click(...await middleOf(page.locator('.breadcrumb-back-btn')));
    await cameBack();
    a = await at();
    check('a mouse reader comes back to the same scroll place, not into the text', place > 1000 && await scrolled() === place && a.place !== 'text' && await page.locator('.verse.in-use').count() === 0, `${place}, then ${await scrolled()}; ${say(a)}`);

    // A crumb: the focus stays outside the text, and Tab goes in at the verse
    await open('John', 3);
    await goToVerse(4);
    await page.focus('#next-chapter');
    await press('Enter');
    await page.waitForSelector('.verse[data-osis="John.4.1"]', { timeout: 10000 });
    await settle(400);
    await page.locator('.breadcrumb-item', { hasText: 'John 3' }).focus();
    await press('Enter');
    await page.waitForSelector('.verse[data-osis="John.3.1"]', { timeout: 10000 });
    await settle(600);
    a = await at();
    await tabIntoText();
    check('back by the trail, Tab goes in at the verse left', a.place !== 'text' && onVerse(await at(), 4), `${say(a)}, then ${say(await at())}`);

    // A trail saved by a build that kept no verse
    await page.goto(`${BASE}/robots.txt`);
    await page.evaluate(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({ id: 'navHistory', value: { entries: [{ book: 'Ps', chapter: 119, scrollTop: 2400 }, { book: 'John', chapter: 3, scrollTop: 0 }], backStack: ['Ps.119', 'John.3'] } });
        await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        db.close();
    });
    await open('John', 3);
    await page.waitForSelector('.breadcrumb-back-btn:not([disabled]):not([aria-disabled="true"])', { timeout: 5000 });
    await tabIntoText();
    await press('Alt+ArrowLeft');
    await cameBack();
    a = await at();
    check('a trail from an older session still goes back to its place, on a verse on screen', Math.abs(await scrolled() - 2400) < 60 && a.place === 'text' && (await verseSeen()).ok, `${await scrolled()}; ${say(a)}; ${(await verseSeen()).detail}`);
}
{
    // What closes gives the focus back
    await open('John', 3);
    await goToVerse(21);
    for (const key of ['Escape', 'Control+k']) {
        await press('Control+k');
        await page.waitForFunction(() => document.activeElement?.closest('.palette'), null, { timeout: 5000 });
        await press(key);
        await settle();
        const a = await at();
        check(`the palette closed with ${key} goes back to the verse`, await page.locator('.palette').count() === 0 && onVerse(a, 21) && a.ring, say(a));
        if (a.place !== 'text') await goToVerse(21);
    }
    await page.focus('.search-affordance');
    await press('Enter');
    await page.waitForFunction(() => document.activeElement?.closest('.palette'), null, { timeout: 5000 });
    await press('Escape');
    await settle();
    let a = await at();
    check('opened from the Search button it goes back to that', a.kind === 'search-affordance', say(a));

    await page.focus('.layers-btn');
    await press('Enter');
    await page.waitForSelector('.layers-menu');
    await seek('Tab', (a) => a.kind === 'layer-row', 5);
    await press('Escape');
    await settle();
    a = await at();
    check('Escape in the Layers menu goes back to its button', await page.locator('.layers-menu').count() === 0 && a.kind === 'layers-btn', say(a));

    const emptyRail = async (name) => {
        await page.focus('#study-rail-toggle');
        await press('Enter');
        await page.waitForSelector('.rail-empty');
        await seek('Tab', (a) => a.name?.startsWith(name), 30);
        await press('Enter');
    };
    await emptyRail('Commentary');
    await page.waitForFunction(() => document.activeElement?.classList.contains('passage-ref'), null, { timeout: 15000 }).catch(() => {});
    a = await at();
    check('Commentary in the empty rail takes the focus to the commentary', a.place === 'rail' && a.kind === 'passage-ref', say(a));
    await page.focus('[aria-label="Rail options"]');
    await press('Enter');
    await page.waitForSelector('.rail-menu');
    await seek('Tab', (a) => /tabs|rail, keep/i.test(a.name ?? ''), 5);
    await press('Escape');
    await settle();
    a = await at();
    check('Escape in the rail\'s menu goes back to its button', await page.locator('.rail-menu').count() === 0 && a.name === 'Rail options', say(a));
    await page.focus('.study-rail .rail-close');
    await press('Enter');
    await page.waitForSelector('.study-rail', { state: 'detached' });
    await emptyRail("Who's here");
    await page.waitForSelector('.study-rail .section-header', { timeout: 15000 });
    await settle();
    a = await at();
    check('Who\'s here in the empty rail keeps the focus in the rail', a.place === 'rail', say(a));
    await page.focus('.study-rail .rail-close');
    await press('Enter');
    await page.waitForSelector('.study-rail', { state: 'detached' });
}

// ─── Other ways the text can be drawn ─────────────────────────
{
    await open('Gen', 1);
    await setLayer('Verse numbers', false);
    await goToVerse(2);
    let v = await verseSeen();
    check('with verse numbers hidden the verse is reached all the same', onVerse(await at(), 2) && v.ring && v.ok, `${say(await at())}; ${v.detail}`);
    check('and the hidden numbers add no scrolling sideways', await page.evaluate(() => { const c = document.querySelector('.reader-content'); return c.scrollWidth <= c.clientWidth; }));
    await press('Space');
    check('and is selected', (await selected()).join() === '2');
    await press('Escape');
    await setLayer('Verse numbers', true);

    const perLine = (on) => page.evaluate((on) => document.querySelector('.verse-flow').classList.toggle('verse-per-line', on), on);
    for (const [name, on] of [['one verse per line', true], ['verses in a paragraph', false]]) {
        await perLine(on);
        // The scripture has a size of its own in px, so text at 200% is that one doubled as well; zoom at 200% is half the window
        for (const size of ['100% text', '200% text', '200% zoom']) {
            await page.evaluate((big) => {
                const root = document.documentElement.style;
                window.__size ??= root.getPropertyValue('--scripture-size');
                root.fontSize = big ? '200%' : '';
                root.setProperty('--scripture-size', big ? '38px' : window.__size);
            }, size === '200% text');
            await page.setViewportSize(size === '200% zoom' ? { width: 720, height: 450 } : { width: 1440, height: 900 });
            await settle();
            await page.locator('.verse-num[tabindex="0"]').focus();
            await press('Home', 'Space');
            let seen = true, detail = '';
            for (let i = 0; i < 30; i++) {
                await press('Shift+ArrowDown');
                const s = await verseSeen();
                if (!s.ok || !s.ring) { seen = false; detail = `verse ${(await at()).verse}: ${s.detail}`; break; }
            }
            const a = await at();
            check(`${name}, ${size}: every verse passed is on screen and clear of the toolbar`, seen && onVerse(a, 31) && (await selected()).length === 31, detail || say(a));
            await press('Escape');
            await settle(100);
            const end = await page.evaluate(() => { const c = document.querySelector('.reader-content'), f = c.querySelector('.verse-flow'); return { ok: !f.style.paddingBottom, bottom: Math.round(document.activeElement.closest('.verse').getBoundingClientRect().bottom - c.getBoundingClientRect().bottom) }; });
            check(`${name}, ${size}: the room added under the last verse goes with the toolbar`, end.ok && end.bottom <= 1, `verse ends ${end.bottom}px from the foot`);
        }
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Forced colours, as in Windows contrast themes: no shadows, no backgrounds of ours
    await open('Gen', 1);
    await goToVerse(2);
    for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ forcedColors: 'active', colorScheme });
        const seen = await page.evaluate(() => {
            const ink = (e) => getComputedStyle(e).color;
            const v = document.activeElement.closest('.verse'), other = document.querySelector('.verse[data-verse="5"]');
            const names = [...document.querySelectorAll('.verse mark')];
            return { ring: getComputedStyle(v).outlineWidth, colour: getComputedStyle(v).outlineColor, page: getComputedStyle(document.body).backgroundColor, none: getComputedStyle(other).outlineStyle, names: names.length, unlike: names.filter((m) => ink(m) !== ink(m.closest('.verse'))).length, name: names[0] && ink(names[0]), text: ink(v) };
        });
        check(`forced colours, ${colorScheme}: the verse in use has its ring`, seen.ring === '3px' && seen.colour !== seen.page && seen.none === 'none', `${seen.ring} ${seen.colour} on ${seen.page}`);
        check(`forced colours, ${colorScheme}: names are drawn in the colour of the text around them`, seen.names > 0 && seen.unlike === 0, `${seen.unlike} of ${seen.names} differ; name ${seen.name}, text ${seen.text}, page ${seen.page}`);
    }
    await page.emulateMedia({ forcedColors: null, colorScheme: null });
}
{
    await open('Ps', 119);
    await setLayer('Cross-references', true);
    await setLayer('Entities', true);
    await goToVerse(1);
    check('Psalm 119 with every layer on is one Tab stop', await page.locator('.verse-flow [tabindex="0"]').count() === 1 && await page.locator('.verse').count() === 176);
    await press('End');
    check('End goes to verse 176', onVerse(await at(), 176) && (await verseSeen()).ok, (await verseSeen()).detail);
    await press('Home');
    for (let i = 0; i < 60; i++) await press('ArrowDown');
    check('sixty presses are sixty verses', onVerse(await at(), 61) && (await verseSeen()).ok, say(await at()));
    await press('PageDown', 'PageDown', 'PageDown');
    await settle(700);
    const first = await page.evaluate(() => { const c = document.querySelector('.reader-content').getBoundingClientRect(); return Number([...document.querySelectorAll('.verse')].find((v) => v.getBoundingClientRect().top >= c.top)?.dataset.verse); });
    await press('ArrowDown');
    check('after Page Down the arrows go on from what is on screen', onVerse(await at(), first) && first > 65, `first on screen ${first}; ${say(await at())}`);
    await press('Home', 'Space', 'Shift+End');
    check('Shift+End takes the range to the end', (await selected()).length === 176);
    await press('Escape');

    await page.evaluate(() => document.activeElement.blur());
    await page.mouse.move(500, 500);
    await page.mouse.wheel(0, 4000);
    await settle(600);
    await tabIntoText();
    const seen = await verseSeen();
    check('Tab into a text scrolled with the wheel lands on a verse on screen', seen.ok && (await at()).verse > 10, `${say(await at())}; ${seen.detail}`);
    await setLayer('Cross-references', false);
    await setLayer('Entities', false);
}
{
    // A chapter that takes its time: a write that will not end keeps the reader's read of the text waiting
    await open('Gen', 1);
    const holdText = () => page.evaluate(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const store = db.transaction('verses', 'readwrite').objectStore('verses');
        let on = true;
        await new Promise((res) => { const spin = () => { res(); if (on) store.get('none').onsuccess = spin; else db.close(); }; store.get('none').onsuccess = spin; });
        window.__letGo = () => { on = false; };
    });
    await holdText();
    await page.click('#next-chapter');
    await page.waitForSelector('.reader-loading');
    await page.evaluate(() => document.activeElement.blur());
    await press('ArrowDown', 'Space', 'Shift+ArrowDown', 'Home', 'Escape');
    check('the chapter is still loading while the keys are pressed', await page.locator('.reader-loading').count() === 1);
    await page.evaluate(() => window.__letGo());
    await page.waitForSelector('.verse[data-osis="Gen.2.1"]', { timeout: 10000 });
    await settle();
    check('they select nothing in it, and it does not take the focus', (await selected()).length === 0 && (await at()).place === 'page', say(await at()));

    await goToVerse(3);
    await holdText();
    await press('Alt+ArrowLeft');
    await page.waitForSelector('.reader-loading');
    await press('ArrowDown', 'Space', 'Escape');
    await page.evaluate(() => window.__letGo());
    await page.waitForSelector('.verse[data-osis="Gen.1.1"]', { timeout: 10000 });
    await page.waitForFunction(() => document.activeElement?.closest('.verse'), null, { timeout: 5000 }).catch(() => {});
    const a = await at();
    check('a move made from inside the text ends with the focus in the new text', a.place === 'text' && a.kind === 'verse-num' && (await selected()).length === 0, say(a));
}

// ─── Three panes ──────────────────────────────────────────────
await ensureTranslationInstalled(page, 'WEB');
{
    await page.click('#split-pane-btn');
    await page.waitForSelector('.pane-extra .verse');
    await page.click('#split-pane-btn');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra .verse[data-verse="1"]').length === 2, null, { timeout: 15000 });
    await settle(500);
    const stops = [];
    for (let i = 0; i < 3; i++) stops.push(await pane(i).locator('.verse-flow [tabindex="0"]').count());
    check('each of three panes is one Tab stop', stops.join() === '1,1,1', stops.join());
    const visited = [];
    await page.locator('.pane-wrapper').first().locator('button').first().focus();
    for (let i = 0; i < 60 && visited.length < 3; i++) {
        const a = await at();
        if (a.place === 'text') visited.push(a.pane);
        await press('Tab');
    }
    check('Tab passes through each pane\'s text once, in order', visited.join() === '0,1,2', visited.join());

    const enter = async (i, n) => {
        await pane(i).locator('.verse-num[tabindex="0"]').focus();
        await press('Home');
        for (let k = 1; k < n; k++) await press('ArrowDown');
    };
    for (const i of [0, 1, 2]) { await enter(i, 2 + i); await press('Space'); }
    check('each pane keeps a selection of its own', (await selected(0)).join() === '2' && (await selected(1)).join() === '3' && (await selected(2)).join() === '4');
    await press('Tab');
    let a = await at();
    check('Tab goes to the toolbar of the same pane', a.place === 'toolbar' && a.pane === 2, `${say(a)} pane ${a.pane}`);
    for (const i of [0, 1, 2]) await pane(i).locator('.action-btn', { hasText: 'Theme' }).click();
    check('no id occurs twice with three toolbars and three theme fields open', await page.locator('.theme-popover').count() === 3 && (await duplicateIds()).length === 0, (await duplicateIds()).join());
    await pane(1).locator('.theme-input').focus();
    await press('Escape', 'Escape');
    await settle();
    a = await at();
    check('Escape acts on the pane it is pressed in', (await selected(1)).length === 0 && (await selected(0)).join() === '2' && (await selected(2)).join() === '4' && onVerse(a, 3, 1), `${say(a)} pane ${a.pane}`);
    await page.evaluate(() => document.activeElement.blur());
    await press('Escape');
    check('and in none, on all of them', (await page.locator('.verse.selected').count()) === 0);

    // Panes this narrow have the rail over their text
    await enter(1, 2);
    await press('Space');
    const from = await at();
    await pane(1).locator('.rail-toggle-btn').focus();
    await press('Enter');
    await page.waitForSelector('.pane-extra .study-rail');
    await settle(400);
    a = await at();
    check('the rail lies over the narrow pane\'s text, which leaves the Tab order', await pane(1).locator('.reader-column').evaluate((e) => getComputedStyle(e).visibility) === 'hidden', say(a));
    check('Escape does not clear a selection nobody can see', await (async () => { await press('Escape'); return (await selected(1)).join() === '2'; })());
    await seek('Tab', (a) => a.place === 'rail' && a.name.startsWith('Close'));
    await press('Enter');
    await settle(400);
    a = await at();
    check('closing it goes back to the verse in that pane', from.verse === 2 && onVerse(a, 2, 1), `${say(a)} pane ${a.pane}`);
    await press('Escape');
}
{
    // Back belongs to the first pane: the focus stays in the pane it is in
    await pane(0).locator('.pane-nav-left .nav-btn').nth(1).click();
    await pane(0).locator('.verse[data-osis="Gen.2.1"]').waitFor({ timeout: 15000 });
    await settle(400);
    await pane(1).locator('.verse-num[tabindex="0"]').focus();
    await press('Home', 'ArrowDown', 'Alt+ArrowLeft');
    await pane(0).locator('.verse[data-osis="Gen.1.1"]').waitFor({ timeout: 15000 });
    await settle(600);
    let a = await at();
    check('Alt+Left in the second pane moves the first and leaves the focus where it is', onVerse(a, 2, 1), `${say(a)} pane ${a.pane}`);

    await pane(2).locator('.pane-header [aria-label="Close pane"], .pane-header .pane-close').first().focus();
    await press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra').length === 1);
    await settle(400);
    a = await at();
    check('closing a pane goes to the text beside it', a.place === 'text' && a.pane === 1, `${say(a)} pane ${a.pane}`);
    await page.focus('#split-pane-btn');
    await press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra .verse[data-verse="1"]').length === 2, null, { timeout: 15000 });
    await settle(400);
    a = await at();
    check('adding the third pane, which takes the button away, goes to its text', a.place === 'text' && a.pane === 2, `${say(a)} pane ${a.pane}`);
    await press('Control+\\');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra').length === 0);
    await settle(400);
    a = await at();
    check('closing the split from inside another pane goes to the first pane\'s text', a.place === 'text' && a.pane === 0, `${say(a)} pane ${a.pane}`);
    await page.evaluate(() => document.activeElement.blur());
    await press('Control+\\');
    await page.waitForSelector('.pane-extra .verse');
    await press('Control+\\');
    await page.waitForFunction(() => document.querySelectorAll('.pane-extra').length === 0);
    await settle(400);
    a = await at();
    check('with nothing focused it goes nowhere', a.place === 'page', say(a));
    for (const n of [1, 2]) { await page.click('#split-pane-btn'); await page.waitForFunction((n) => document.querySelectorAll('.pane-extra .verse[data-verse="1"]').length === n, n, { timeout: 15000 }); }
    await settle(400);
}
{
    // Every kind of rail tab, over three panes with room for text and rail
    await page.setViewportSize({ width: 2300, height: 900 });
    const rail = (i) => pane(i).locator('.study-rail');
    const kinds = new Set();
    const shows = { entities: '.section-header', entity: '.facts', commentary: '.commentary-panel', lookup: '.word-lookup-panel', lineage: '.lineage-rail' };
    const openTab = async (i, kind, how) => {
        if (await rail(i).count() === 0) await pane(i).locator('.rail-toggle-btn').click();
        await how();
        await settle(500);
        kinds.add(kind);
        const twice = await duplicateIds();
        const title = (await rail(i).locator('.rail-title').textContent()).trim();
        check(`pane ${i + 1} with ${kind} open: no id occurs twice`, twice.length === 0 && await rail(i).locator(shows[kind]).count() > 0, twice.join() || title);
    };
    const commentary = (i) => async () => {
        if (await rail(i).locator('.rail-empty').count()) return rail(i).locator('.rail-empty-item', { hasText: 'Commentary' }).click();
        await rail(i).locator('[aria-label="Rail options"]').click();
        await rail(i).locator('[role="menuitem"]', { hasText: 'Open commentary' }).click();
    };
    for (const i of [0, 1]) {
        await openTab(i, 'entities', () => rail(i).locator('.rail-empty-item', { hasText: "Who's here" }).click());
        await openTab(i, 'entity', async () => {
            await rail(i).locator('.section-header').first().click();
            await rail(i).locator('.entity-row').first().click();
        });
        await openTab(i, 'commentary', commentary(i));
        await openTab(i, 'lookup', async () => {
            const p = await pane(i).locator('.verse[data-verse="2"]').evaluate((el) => {
                const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                for (let n = w.nextNode(); n; n = w.nextNode()) {
                    const k = n.textContent.indexOf('arkness');
                    if (k < 0) continue;
                    const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 5);
                    const b = r.getBoundingClientRect();
                    return [b.left + b.width / 2, b.top + b.height / 2];
                }
            });
            await page.mouse.dblclick(...p);
        });
    }
    for (let c = 1; c < 10; c++) await pane(2).locator('.pane-nav-left .nav-btn').nth(1).click();
    await pane(2).locator('.verse[data-osis="Gen.10.1"]').waitFor({ timeout: 15000 });
    await openTab(2, 'commentary', commentary(2));
    await openTab(2, 'lineage', () => pane(2).locator('mark.entity.lineage').first().click());
    for (const i of [0, 1, 2]) {
        await clickVerse(3, { scope: pane(i) });
        await pane(i).locator('.action-btn', { hasText: 'Theme' }).click();
    }
    check('nor with every kind of tab, three toolbars and three theme fields at once', kinds.size === 5 && await page.locator('.theme-popover').count() === 3 && (await duplicateIds()).length === 0, `${[...kinds].join()}; ${(await duplicateIds()).join()}`);
    for (const i of [0, 1, 2]) {
        await rail(i).locator('[aria-label="Rail options"]').click();
        await rail(i).locator('[role="menuitem"]', { hasText: 'Close all tabs' }).click();
        if (await rail(i).count()) await rail(i).locator('.rail-close').click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
}

check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

await openReader(page);
await ctx.close();
if (server) server.kill();
finish();
