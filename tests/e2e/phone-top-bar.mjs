/**
 * The reader's top bar on a phone (issue #545): six controls share a 48px
 * bar, none may be laid over another, and the passage trigger keeps room
 * for the book and the chapter.
 *
 * Run with `pnpm test:e2e:phone-bar`. Needs system Chrome (CHROME_PATH to
 * override) and seeded app data, plus a second installed translation (WEB
 * is installed when only one is). The phone part runs in a touch context
 * and drives every control with touchscreen taps. The desktop guard runs in
 * an ordinary context and compares the bar's boxes with the ones measured
 * on develop before the change.
 */
import { BASE, ensureServer, ensureTranslationInstalled, launch, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker();
const pageErrors = [];

const PASSAGES = [
    { book: 'Matt', chapter: 1, full: 'Matthew', short: 'Matt' },
    { book: '1Thess', chapter: 5, full: '1 Thessalonians', short: '1 Thess' },
    { book: 'Song', chapter: 1, full: 'Song of Solomon', short: 'Song' },
    { book: 'Ps', chapter: 119, full: 'Psalms', short: 'Ps' },
];
const PHONES = [[390, 844], [360, 640], [320, 568]];

// The bar's controls in a solo reader, left to right
const CONTROLS = {
    prev: '#prev-chapter',
    next: '#next-chapter',
    trigger: '#book-selector-toggle',
    layers: '.reader-header .layers-btn',
    translation: '#translation-picker',
    rail: '#study-rail-toggle',
};

// Measured on develop 89077c8 (before #545) with Matthew 1 on KJV: x, y, width, height
const DESKTOP_BASELINE = {
    '1440x900': { prev: [224, 11.5, 32, 32], next: [260, 11.5, 32, 32], trigger: [296, 11.5, 133.7, 32], layers: [1084.3, 11.5, 94.7, 32], translation: [1187, 15, 109, 25], rail: [1384, 11.5, 32, 32] },
    '800x900': { prev: [224, 11.5, 32, 32], next: [260, 11.5, 32, 32], trigger: [296, 11.5, 133.7, 32], layers: [501.7, 11.5, 94.7, 32], translation: [604.4, 15, 109, 25], rail: [801.4, 11.5, 32, 32] },
};

async function openPassage(page, p) {
    await page.goto(`${BASE}/read?book=${p.book}&chapter=${p.chapter}`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
    await page.waitForSelector('#book-selector-toggle');
    // The fit of the name settles after fonts and the first layout
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
}

/** Every control's box, the bar's box and overflow, and what sits under each control's centre. */
function measureBar(page) {
    return page.evaluate((controls) => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        const header = document.querySelector('.reader-header');
        const out = { header: { ...box(header), scrollWidth: header.scrollWidth, clientWidth: header.clientWidth }, doc: { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }, controls: {} };
        for (const [name, sel] of Object.entries(controls)) {
            const el = document.querySelector(sel);
            if (!el) { out.controls[name] = null; continue; }
            const b = box(el);
            const hit = document.elementFromPoint(b.x + b.w / 2, b.y + b.h / 2);
            const reached = Object.entries(controls).find(([, s]) => hit?.closest(s))?.[0] ?? (hit ? hit.className || hit.tagName : 'nothing');
            out.controls[name] = { ...b, reached };
        }
        return out;
    }, CONTROLS);
}

/** What the trigger shows: which name, whether it is cut, and whether the badge is whole inside it. */
function measureTrigger(page) {
    return page.evaluate(() => {
        const t = document.querySelector('#book-selector-toggle');
        const tr = t.getBoundingClientRect();
        const inside = (r) => r.width > 0 && r.left >= tr.left - 0.5 && r.right <= tr.right + 0.5 && r.top >= tr.top - 0.5 && r.bottom <= tr.bottom + 0.5;
        const shownName = [...t.querySelectorAll('.book-name, .book-short')].find((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && el.checkVisibility({ visibilityProperty: true }) && inside(r);
        });
        const badge = t.querySelector('.chapter-badge');
        const br = badge.getBoundingClientRect();
        const cs = getComputedStyle(t);
        // Room left: the trigger's inner right edge less the right edge of its last child (the chevron)
        const last = [...t.children].filter((el) => el.getBoundingClientRect().width > 0).at(-1);
        const innerRight = tr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
        return {
            width: tr.width,
            height: tr.height,
            name: shownName ? shownName.textContent.trim() : '',
            nameCut: shownName ? shownName.scrollWidth > shownName.clientWidth : null,
            badge: badge.textContent.trim(),
            badgeWhole: inside(br) && badge.scrollWidth <= badge.clientWidth + 0.5,
            room: Math.round((innerRight - last.getBoundingClientRect().right) * 10) / 10,
            overflows: t.scrollWidth > t.clientWidth,
        };
    });
}

const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.x, b.x) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 0.5;

/** What is open after a tap: the passage picker, the Layers menu, the rail sheet. */
const openThings = (page) => page.evaluate(() => [
    document.querySelector('.passage-picker') && 'passage picker',
    document.querySelector('.layers-menu') && 'Layers menu',
    document.querySelector('.study-rail') && 'rail sheet',
].filter(Boolean));

async function tapControl(page, name) {
    const b = await page.locator(CONTROLS[name]).boundingBox();
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await page.waitForTimeout(400);
}

const triggerText = async (page) => {
    const t = page.locator('#book-selector-toggle');
    return `${(await t.locator('.book-name').textContent()).trim()} ${(await t.locator('.chapter-badge').textContent()).trim()}`;
};
const verseText = (page) => page.locator('.verse[data-verse="1"]').first().innerText();

async function closeAll(page) {
    for (let i = 0; i < 3 && (await openThings(page)).length > 0; i++) {
        if (await page.locator('.study-rail').count()) {
            // A tap on the scrim above the sheet, below the bar
            await page.touchscreen.tap(page.viewportSize().width / 2, 80);
        } else {
            await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(300);
    }
}

let translationIds = [];

try {
    // ── Desktop guard (ordinary context) ──
    {
        const ctx = await launch();
        const page = await ctx.newPage();
        page.on('pageerror', (e) => pageErrors.push(String(e)));
        await openReader(page);
        if (await page.locator('#translation-picker').count() === 0) await ensureTranslationInstalled(page, 'WEB');
        if ((await page.locator('#translation-picker').inputValue()) !== 'KJV') {
            await page.selectOption('#translation-picker', 'KJV');
            await page.waitForTimeout(500);
        }
        translationIds = await page.locator('#translation-picker option').evaluateAll((os) => os.map((o) => o.value));
        for (const [w, h] of [[1440, 900], [800, 900]]) {
            const key = `${w}x${h}`;
            await page.setViewportSize({ width: w, height: h });
            await openPassage(page, PASSAGES[0]);
            const bar = await measureBar(page);
            const boxes = Object.fromEntries(Object.entries(bar.controls).map(([k, b]) => [k, b && [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10)]));
            console.log(`INFO  desktop ${key} boxes ${JSON.stringify(boxes)}`);
            const base = DESKTOP_BASELINE[key];
            const same = base && Object.entries(base).every(([k, v]) => JSON.stringify(v) === JSON.stringify(boxes[k]));
            check(`[${key}] the bar's controls keep their develop boxes`, !!same, base ? Object.keys(base).filter((k) => JSON.stringify(base[k]) !== JSON.stringify(boxes[k])).map((k) => `${k}: ${JSON.stringify(boxes[k])} not ${JSON.stringify(base[k])}`).join('; ') : 'no baseline recorded');
            const t = await measureTrigger(page);
            check(`[${key}] the full name shows whole`, t.name === 'Matthew' && !t.nameCut, JSON.stringify(t));
            const sel = await page.locator('#translation-picker').evaluate((el) => getComputedStyle(el).backgroundImage);
            check(`[${key}] the translation control keeps its arrow`, sel.startsWith('url('), sel.slice(0, 40));
        }
        await ctx.close();
    }

    // ── Phones (touch context) ──
    const ctx = await launch({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(`console: ${m.text()}`); });
    await openReader(page);
    await closeAll(page);

    for (const [w, h] of PHONES) {
        const size = `${w}x${h}`;
        await page.setViewportSize({ width: w, height: h });

        for (const p of PASSAGES) {
            const at = `[${size} ${p.full} ${p.chapter}]`;
            await openPassage(page, p);
            await closeAll(page);
            const bar = await measureBar(page);
            const missing = Object.entries(bar.controls).filter(([, b]) => !b).map(([k]) => k);
            check(`${at} all six controls are in the bar`, missing.length === 0, missing.join(', '));
            const present = Object.entries(bar.controls).filter(([, b]) => b);
            const met = [];
            for (let i = 0; i < present.length; i++) {
                for (let j = i + 1; j < present.length; j++) {
                    if (overlaps(present[i][1], present[j][1])) met.push(`${present[i][0]}/${present[j][0]}`);
                }
            }
            check(`${at} no two controls' boxes meet`, met.length === 0, met.join(', '));
            const hb = bar.header;
            const outside = present.filter(([, b]) => b.x < hb.x - 0.5 || b.right > hb.right + 0.5 || b.y < hb.y - 0.5 || b.bottom > hb.bottom + 0.5).map(([k]) => k);
            check(`${at} every control is inside the bar`, outside.length === 0, outside.join(', '));
            check(`${at} the bar does not scroll sideways`, hb.scrollWidth <= hb.clientWidth && bar.doc.scrollWidth <= bar.doc.innerWidth, `bar ${hb.scrollWidth}/${hb.clientWidth}, page ${bar.doc.scrollWidth}/${bar.doc.innerWidth}`);
            const wrong = present.filter(([k, b]) => b.reached !== k).map(([k, b]) => `${k} centre reaches ${b.reached}`);
            check(`${at} a hit test at each control's centre reaches that control`, wrong.length === 0, wrong.join('; '));

            const t = await measureTrigger(page);
            console.log(`INFO  ${at} trigger ${t.width.toFixed(1)}px, name "${t.name}", badge "${t.badge}", room ${t.room}px`);
            check(`${at} the trigger is at least 44px wide and 44px high`, t.width >= 44 && t.height >= 44, `${t.width.toFixed(1)} x ${t.height.toFixed(1)}`);
            check(`${at} the trigger does not overflow its box`, !t.overflows);
            check(`${at} the chapter badge is whole inside the trigger`, t.badgeWhole && t.badge === String(p.chapter));
            if (w >= 360) {
                check(`${at} the trigger shows the book, full or short`, t.name === p.full || t.name === p.short, `"${t.name}"`);
                check(`${at} the name shown is not cut`, t.nameCut === false);
            }
            const named = page.getByRole('button', { name: `${p.full} ${p.chapter}`, exact: true });
            check(`${at} the trigger's accessible name is "${p.full} ${p.chapter}"`, await named.count() === 1 && (await named.getAttribute('id')) === 'book-selector-toggle');

            await tapControl(page, 'trigger');
            const opened = await openThings(page);
            check(`${at} a tap on the trigger opens the passage picker`, opened.length === 1 && opened[0] === 'passage picker', `opened: ${opened.join(', ') || 'nothing'}`);
            await closeAll(page);
        }

        // Taps on every other control, on Psalms 119
        const at = `[${size}]`;
        await openPassage(page, PASSAGES[3]);
        await closeAll(page);
        await tapControl(page, 'layers');
        let opened = await openThings(page);
        check(`${at} a tap on Layers opens its menu`, opened.length === 1 && opened[0] === 'Layers menu', `opened: ${opened.join(', ') || 'nothing'}`);
        await closeAll(page);

        await tapControl(page, 'next');
        await page.waitForFunction(() => /\b120$/.test(document.querySelector('#book-selector-toggle .chapter-badge')?.textContent.trim() ?? ''), null, { timeout: 10000 }).catch(() => {});
        check(`${at} a tap on next moves to the next chapter and the trigger follows`, (await triggerText(page)) === 'Psalms 120' && await page.getByRole('button', { name: 'Psalms 120', exact: true }).count() === 1, await triggerText(page));
        await tapControl(page, 'prev');
        await page.waitForFunction(() => /\b119$/.test(document.querySelector('#book-selector-toggle .chapter-badge')?.textContent.trim() ?? ''), null, { timeout: 10000 }).catch(() => {});
        check(`${at} a tap on previous moves back and the trigger follows`, (await triggerText(page)) === 'Psalms 119' && await page.getByRole('button', { name: 'Psalms 119', exact: true }).count() === 1, await triggerText(page));

        const ids = await page.locator('#translation-picker option').evaluateAll((os) => os.map((o) => o.value));
        check(`${at} the translation control lists every installed translation`, JSON.stringify(ids) === JSON.stringify(translationIds), ids.join(' '));
        const before = await verseText(page);
        await tapControl(page, 'translation');
        await page.keyboard.press('Escape').catch(() => {});
        const other = ['WEB', 'ASV', 'BSB', 'DBY'].find((id) => translationIds.includes(id) && id !== 'KJV');
        await page.selectOption('#translation-picker', other);
        await page.waitForFunction((b) => document.querySelector('.verse[data-verse="1"]')?.innerText !== b, before, { timeout: 15000 }).catch(() => {});
        const after = await verseText(page);
        check(`${at} changing the translation to ${other} changes the text`, after !== before && (await page.locator('#translation-picker').inputValue()) === other);
        await page.selectOption('#translation-picker', 'KJV');
        await page.waitForFunction((b) => document.querySelector('.verse[data-verse="1"]')?.innerText === b, before, { timeout: 15000 }).catch(() => {});
        check(`${at} and changing it back restores it`, (await verseText(page)) === before);

        // Every code shows whole in the compact control: the code alone, or the code and an ellipsis
        const codes = await page.locator('#translation-picker').evaluate((el) => {
            const cs = getComputedStyle(el);
            const ctx2 = document.createElement('canvas').getContext('2d');
            ctx2.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
            const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
            return { room, width: el.getBoundingClientRect().width, arrow: cs.backgroundImage, list: [...el.options].map((o) => {
                const code = o.textContent.split(' ')[0];
                const needs = ctx2.measureText(code === o.textContent ? code : `${code} …`).width;
                return { label: o.textContent, needs: Math.round(needs * 10) / 10 };
            }) };
        });
        if (w <= 430) {
            check(`${at} the translation control is compact: no arrow, about 48px`, codes.arrow === 'none' && codes.width <= 52, `${codes.width}px, ${codes.arrow.slice(0, 20)}`);
            const cut = codes.list.filter((c) => c.needs > codes.room);
            check(`${at} every installed translation's code shows whole`, cut.length === 0, `room ${codes.room}px; ${codes.list.map((c) => `${c.label} ${c.needs}`).join(', ')}`);
        }

        await tapControl(page, 'rail');
        opened = await openThings(page);
        check(`${at} a tap on the rail toggle opens the sheet`, opened.includes('rail sheet'), `opened: ${opened.join(', ') || 'nothing'}`);
        await closeAll(page);
        check(`${at} the sheet closes again`, (await openThings(page)).length === 0);
    }

    // A download's status line must not push a control out of the bar. It is
    // started in Settings, held, then failed, so nothing gets installed.
    {
        await page.setViewportSize({ width: 320, height: 568 });
        let release;
        const held = new Promise((r) => (release = r));
        const verseFiles = /\/data\/[a-z0-9]+-verses(-part\d+)?\.json/;
        await page.route(verseFiles, async (route) => { await held; await route.abort('failed'); });
        await page.goto(`${BASE}/settings#library`);
        await page.waitForSelector('.translation-row');
        const row = page.locator('.translation-row').filter({ has: page.getByRole('button', { name: 'Download', exact: true }) }).first();
        if (await row.count() === 0) {
            check('a translation is left to download for the status line checks', false);
        } else {
            await row.getByRole('button', { name: 'Download', exact: true }).click();
            const states = [['downloading', /^Downloading /], ['failed', /download failed/]];
            for (const [state, text] of states) {
                if (state === 'failed') {
                    release();
                    await page.waitForSelector('.translation-row .failed', { timeout: 15000 }).catch(() => {});
                }
                const read = await page.locator('.mobile-nav-item[aria-label="Read"]').boundingBox();
                await page.touchscreen.tap(read.x + read.width / 2, read.y + read.height / 2);
                await page.waitForSelector('.verse[data-verse="1"]', { timeout: 30000 });
                for (const [w, h] of PHONES) {
                    const at = `[${w}x${h} ${state}]`;
                    await page.setViewportSize({ width: w, height: h });
                    await page.waitForTimeout(250);
                    const note = await page.locator('.library-note').textContent().catch(() => '');
                    check(`${at} the reader shows the download's status`, text.test(note ?? ''), note);
                    const bar = await measureBar(page);
                    const out = Object.entries(bar.controls).filter(([, b]) => !b || b.x < -0.5 || b.right > w + 0.5).map(([k]) => k);
                    check(`${at} every control is inside the window`, out.length === 0, out.join(', '));
                    const wrong = [];
                    for (const name of Object.keys(CONTROLS)) {
                        const b = await page.locator(CONTROLS[name]).boundingBox();
                        for (const [x, y] of [[b.x + b.width / 2, b.y + b.height / 2], [b.x + b.width - 4, b.y + 4], [b.x + b.width - 4, b.y + b.height - 4]]) {
                            const reached = await page.evaluate(([x, y, controls]) => {
                                const hit = document.elementFromPoint(x, y);
                                return Object.entries(controls).find(([, s]) => hit?.closest(s))?.[0] ?? 'nothing';
                            }, [x, y, CONTROLS]);
                            if (reached !== name) wrong.push(`${name} at ${Math.round(x)},${Math.round(y)} reaches ${reached}`);
                        }
                    }
                    check(`${at} each control's centre and right-hand corners reach that control`, wrong.length === 0, wrong.slice(0, 3).join('; '));
                }
                await tapControl(page, 'rail');
                check(`[${state}] a tap on the rail toggle opens the sheet`, (await openThings(page)).includes('rail sheet'));
                await closeAll(page);
                if (state === 'downloading') await page.goBack();
            }
        }
        release();
        await page.unroute(verseFiles);
        // The failed download is expected to log
        for (let i = pageErrors.length - 1; i >= 0; i--) if (/\[library\] Download of|Failed to load resource/.test(pageErrors[i])) pageErrors.splice(i, 1);
    }

    check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    await ctx.close();
} catch (e) {
    console.error(e);
    check('suite ran to the end', false, String(e));
} finally {
    if (server) process.kill(-server.pid);
    finish();
}
