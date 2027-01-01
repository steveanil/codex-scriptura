/**
 * Commentary e2e suite (issue #366), against the real Catena Aurea corpus.
 *
 * Run with `pnpm test:e2e:commentary` after the data pipeline has published
 * static/data/ (setup:catena and copy). Needs system Chrome. Covers: the
 * dataset installing with a receipt, the Study Rail's commentary section in
 * a book with no commentary and in the Gospels, its header, citation status
 * and scanned-page links, following the chapter, going to the passage that
 * covers a selected verse, surviving a reload without downloading again,
 * reading with the network off, and every entry of the corpus shown, one
 * passage at a time (#537), with none of its markup left as text.
 *
 * It asks nothing of the Internet Archive. With E2E_NETWORK=1 it also
 * checks that a scanned-page link still resolves there; without, the
 * summary says that was not measured.
 */
import { BASE, eachPassage, ensureServer, forgetDataset, launch, letTimersRun, makeChecker, openOutline, openReader, showPassage } from './harness.mjs';

const DATASET = 'commentary:catena-aurea';
const RESOURCE = 'catena-aurea';

const server = await ensureServer();
const { check, notMeasured, finish, abort } = makeChecker({ plan: 36 });
const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));
const requested = [];
page.on('request', (r) => { if (r.url().includes('commentary-catena-aurea')) requested.push(r.url()); });

/** Read the app's IndexedDB directly: the receipt for the dataset and how many of its rows are stored. */
const stored = () => page.evaluate(async ([dataset, resource]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const get = (store, run) => new Promise((res, rej) => { const q = run(db.transaction(store).objectStore(store)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const receipt = await get('datasets', (s) => s.get(dataset));
    const rows = await get('commentaryEntries', (s) => s.index('resourceId').count(resource));
    db.close();
    return { receipt, rows };
}, [DATASET, RESOURCE]);

const manifest = await (await fetch(`${BASE}/data/manifest.json`)).json();
const entry = manifest.datasets.find((d) => d.id === DATASET);
check('the manifest carries the Catena dataset', !!entry, entry ? `${entry.recordCount} entries, version ${entry.version}` : 'missing: run setup:catena and copy');
if (!entry) abort('there is no Catena to read');

async function openCommentary() {
    if (await page.locator('.study-rail').count() === 0) await page.click('.rail-toggle-btn');
    await page.waitForSelector('.study-rail');
    if (await page.locator('.commentary-panel').count() === 0) {
        const item = page.locator('.rail-empty-item', { hasText: 'Commentary' });
        if (await item.count()) await item.click();
        else {
            await page.click('[aria-label="Rail options"]');
            await page.getByRole('menuitem', { name: 'Open commentary' }).click();
        }
    }
    await page.waitForSelector('.commentary-panel');
}
const entryIds = () => page.locator('.commentary-panel .entry').evaluateAll((els) => els.map((e) => e.dataset.entry));
const outlineIds = async () => { await openOutline(page); return page.locator('.commentary-panel .outline-row').evaluateAll((els) => els.map((e) => e.dataset.entry)); };
// The header and the OCR notice sit in the outline, under "About this text"
async function openAbout() {
    await openOutline(page);
    if (!(await page.locator('.commentary-panel details.about').evaluate((d) => d.open))) await page.click('.commentary-panel details.about summary');
}
async function goto(book, chapter) {
    await page.goto(`${BASE}/read?book=${book}&chapter=${chapter}`);
    await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
    await openCommentary();
}

// ── Installation ──
await openReader(page);
// Taken off the profile first, so every run sees it installed and not only the first on a fresh one
await forgetDataset(page, DATASET, 'commentaryEntries');
let state = await stored();
check('to begin with the device holds no entry and no receipt', state.rows === 0 && !state.receipt, `${state.rows} rows, receipt ${state.receipt?.version}`);
await page.goto(`${BASE}/read?book=Gen&chapter=1`);
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
for (const until = Date.now() + 180000; (state = await stored()).receipt?.version !== entry.version && Date.now() < until;) await page.waitForTimeout(250);
check('the dataset installs in the background and leaves a receipt', state.receipt?.version === entry.version, `receipt ${state.receipt?.version}`);
await page.waitForSelector('.seed-progress-strip', { state: 'detached', timeout: 60000 });
check('every entry is stored under its resource', state.rows === entry.recordCount, `${state.rows} of ${entry.recordCount}`);

// ── A book the commentary does not cover ──
await openCommentary();
check('the rail has a commentary section', await page.locator('.commentary-panel').count() === 1);
await page.waitForSelector('.commentary-panel header.resource');
await openAbout();
const header = await page.locator('.commentary-panel header.resource').innerText();
check('the header names the work, its compiler and edition', /Catena Aurea/.test(header) && /Thomas Aquinas/.test(header) && /Oxford, 1841-1845/.test(header), header.replace(/\s+/g, ' ').slice(0, 120));
// With no passage on show it cannot say which volume one came from, so it links every source the manifest gives
const sourceUrls = await page.evaluate(async () => (await (await fetch('/data/manifest.json')).json()).resources.find((r) => r.id === 'catena-aurea').provenance.map((p) => p.url));
const sourceLinks = await page.locator('.commentary-panel header.resource a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
check('the header gives the licence and, with no passage on show, a link to every source', /Public domain/.test(header) && sourceUrls.length > 1 && JSON.stringify(sourceLinks) === JSON.stringify(sourceUrls), `${sourceLinks.length} links, ${sourceUrls.length} sources`);
await page.waitForFunction(() => /nothing on Genesis 1/.test(document.querySelector('.commentary-panel')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
check('Genesis 1 shows the empty state, not an error', /This commentary has nothing on Genesis 1/.test(await page.locator('.commentary-panel').innerText()));

// ── The Gospels ──
await goto('Matt', 5);
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
check('with nothing selected the first passage of the chapter is on show, and only it', JSON.stringify(await entryIds()) === '["catena-matt-5-1-3"]', (await entryIds()).join(', '));
let ids = await outlineIds();
check('the outline of Matthew 5 lists its entries in order', ids.length > 5 && ids.every((id) => id.startsWith('catena-matt-5-')), `${ids.length} entries, first ${ids[0]}`);
await openAbout();
check('one notice says a citation is an OCR reading unless marked', await page.locator('.commentary-panel .provenance-note').count() === 1);
const about = (await page.locator('.commentary-panel .about .description').innerText()).replace(/\s+/g, ' ').trim();
check('"About this text" says what the resource says of itself, the missing Greek and Hebrew included', about === manifest.resources.find((r) => r.id === RESOURCE).description && /Greek and Hebrew words are not reproduced/.test(about), about.slice(0, 90));
await showPassage(page, ids[0]);
const first = page.locator('.commentary-panel .entry').first();
const firstText = await first.innerText();
check('an entry names its Fathers and reads as prose', /Chrysostom|Augustine|Jerome|Gloss|Hilary/.test(firstText) && firstText.length > 500);
check('no markup leaks into the text', !/\*\*|\(\*/.test(firstText));
// Every passage of the chapter, one at a time
const statuses = [], links = [];
let unverifiedSaid = false, citationLinks = 0;
await eachPassage(page, async () => {
    statuses.push(...await page.locator('.commentary-panel .excerpt-meta').evaluateAll((els) => els.map((e) => e.dataset.citation)));
    links.push(...await page.locator('.commentary-panel .page-link').evaluateAll((els) => els.map((a) => ({ href: a.href, target: a.target, rel: a.rel }))));
    citationLinks += await page.locator('.commentary-panel .commentary a').count();
    unverifiedSaid ||= /Citation unverified \(OCR reading\)/.test(await page.locator('.commentary-panel').innerText());
});
const tally = statuses.reduce((t, s) => ({ ...t, [s]: (t[s] ?? 0) + 1 }), {});
check('every excerpt carries a provenance line', statuses.length > 20, JSON.stringify(tally));
check('unverified citations say so', (tally.unverified ?? 0) > 0 && unverifiedSaid);
check('each excerpt links to its own scanned page', links.length === statuses.length && links.every((l) => /^https:\/\/archive\.org\/details\/catenaaureacomme00thomuoft\/page\/n\d+/.test(l.href) && l.target === '_blank' && /noopener/.test(l.rel)), links[0]?.href);
check('citations are not turned into links', citationLinks === links.length);
// A real click opens the scan in a tab of its own. The archive's answer is stood in for, so what is checked is what the app asks for
await ctx.route('https://archive.org/**', (route) => route.fulfill({ contentType: 'text/html', body: '<title>scan</title>' }));
const scanLink = page.locator('.commentary-panel .page-link').first();
const scanHref = await scanLink.getAttribute('href');
await scanLink.scrollIntoViewIfNeeded();
const [scan] = await Promise.all([ctx.waitForEvent('page', { timeout: 10000 }).catch(() => null), scanLink.click()]);
await scan?.waitForLoadState().catch(() => {});
check('a click on a scanned-page link opens that page in a new tab', !!scan && scan.url() === scanHref && scan.url() !== page.url(), `${scan?.url()} for ${scanHref}`);
await scan?.close();
await ctx.unroute('https://archive.org/**');
if (process.env.E2E_NETWORK === '1') {
    const leaf = await fetch(links[0].href, { redirect: 'follow' }).then((r) => r.status).catch((e) => String(e));
    check('a scanned-page link resolves at the Internet Archive', leaf === 200, String(leaf));
} else notMeasured('a scanned-page link resolves at the Internet Archive', 'it needs the network; run with E2E_NETWORK=1');

// ── Following the passage ──
await page.click('#next-chapter');
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry?.startsWith('catena-matt-6-'), null, { timeout: 20000 }).catch(() => {});
ids = await entryIds();
check('the section follows the reader to the next chapter', ids.length > 0 && ids.every((id) => id.startsWith('catena-matt-6-')), ids[0]);
check('the tab names the commentary, and the bar the chapter it shows', await page.locator('.study-rail .rail-qualifier').innerText() === 'Catena Aurea' && /^Matthew 6:/.test(await page.locator('.commentary-panel .ref-name').innerText()), `${await page.locator('.study-rail .rail-qualifier').innerText()}, ${await page.locator('.commentary-panel .ref-name').innerText()}`);
await page.click('.verse[data-verse="13"]');
await page.waitForFunction(() => document.querySelector('.commentary-panel .entry')?.dataset.entry === 'catena-matt-6-13', null, { timeout: 10000 }).catch(() => {});
ids = await entryIds();
check('selecting a verse goes to the passage that covers it, and only it is on show', JSON.stringify(ids) === '["catena-matt-6-13"]', ids.join(', '));
// Straight after the move: only a double-click's second click takes a move back, never a deselect
await page.click('.verse[data-verse="13"]');
await letTimersRun(page, 500);
check('clearing the selection keeps that passage', JSON.stringify(await entryIds()) === '["catena-matt-6-13"]', (await entryIds()).join(', '));

// ── Citation status ──
/** Step through the chapter to the first passage that has an element matching `selector`. */
async function firstPassageWith(selector) {
    let found = null;
    for (const id of await outlineIds()) {
        await showPassage(page, id);
        if (await page.locator(selector).count()) { found = id; break; }
    }
    return found;
}
await goto('John', 17);
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
await firstPassageWith('.commentary-panel .excerpt-meta[data-citation="checked"]');
const checked = page.locator('.commentary-panel .excerpt-meta[data-citation="checked"]');
check('a checked citation is marked, and says an AI read it', (await checked.count()) > 0 && /by an AI reading, not yet read by a person/.test(await checked.first().innerText()), (await checked.first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 110));
await goto('John', 6);
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
await firstPassageWith('.commentary-panel .excerpt-meta[data-citation="unresolved"]');
const unresolved = page.locator('.commentary-panel .excerpt-meta[data-citation="unresolved"]');
check('an unresolved citation shows its open question', (await unresolved.count()) > 0 && /Open question/.test(await unresolved.first().innerText()), (await unresolved.first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 110));
await goto('Matt', 15);
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
await showPassage(page, 'catena-matt-15-32-38');
const deferred = page.locator('.commentary-panel [data-entry="catena-matt-15-32-38"] .excerpt-meta', { has: page.locator('.status.incomplete') });
check('the excerpt under the gate exception is marked as possibly incomplete, with its question', (await deferred.count()) === 1 && /This excerpt may be incomplete/.test(await deferred.innerText()) && /Is a line of this excerpt missing\?/.test(await deferred.innerText()));
check('it links both scanned pages the excerpt runs over', JSON.stringify(await deferred.locator('.page-link').evaluateAll((els) => els.map((a) => a.href.split('/page/')[1]))) === '["n176","n177"]');

// ── Persistence ──
const downloads = requested.splice(0).length;
await page.reload();
await page.waitForSelector('.verse[data-verse="1"]', { timeout: 60000 });
// Boot works through every dataset once the chapter is up; a download would be asked for by then
await page.waitForSelector('.seed-progress-strip', { state: 'detached', timeout: 60000 });
await letTimersRun(page, 2000);
state = await stored();
check('the receipt and rows survive a reload', state.receipt?.version === entry.version && state.rows === entry.recordCount);
check('a reload does not download the commentary again', downloads > 0 && requested.length === 0, `${downloads} requests to install it, then ${requested.join(' ') || 'none'}`);

// ── Reading with the network off ──
await openCommentary();
await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
await ctx.setOffline(true);
await page.click('#next-chapter');
// Keyed to what the panel shows, not to ids, so a passage running from 15 into 16 (#541) counts as Matthew 16's
const onMatt16 = () => {
    const name = document.querySelector('.commentary-panel .entry') ? document.querySelector('.commentary-panel .ref-name')?.textContent ?? '' : '';
    return document.querySelector('.commentary-panel .passage-ref')?.getAttribute('title') === 'Passages in Matthew 16' && /^Matthew (16:\d|\d+:\d+-16:\d)/.test(name);
};
await page.waitForFunction(onMatt16, null, { timeout: 20000 }).catch(() => {});
ids = await entryIds();
check('with the network off, the next chapter and its commentary still load', ids.length === 1 && await page.evaluate(onMatt16), `${ids[0]}: ${await page.locator('.commentary-panel .ref-name').innerText().catch(() => '')}`);
await ctx.setOffline(false);

// ── Emphasis that ends on an escaped asterisk (#500) ──
for (const [book, chapter, id, citation, opens] of [
    ['Matt', 6, 'catena-matt-6-25', 'Aug. Mont. ii. 15. 4ox*', 'Augustine. (Aug. Mont. ii. 15. 4ox*) The Lord had taught above'],
    ['John', 17, 'catena-john-17-9-13', 'Chrys. Hom. lxxxi.1. &gx*', 'Chrysostom. (Chrys. Hom. lxxxi.1. &gx*) He often repeats'],
]) {
    await goto(book, chapter);
    await page.waitForSelector('.commentary-panel .entry', { timeout: 20000 });
    await showPassage(page, id).catch(() => {});
    const shown = await page.locator(`.commentary-panel [data-entry="${id}"] .commentary > p`).evaluateAll((ps, want) => ps.find((p) => [...p.querySelectorAll('em')].some((em) => em.textContent === want))?.textContent ?? null, citation);
    check(`${id}: the citation is in italics and keeps the asterisk the OCR read`, shown?.startsWith(opens) === true, (shown ?? 'no paragraph holds that citation as emphasis').slice(0, 70));
}

// ── Every entry of the corpus, as the reader shows it (#85) ──
// A marker never reaches the reader and an escaped character always does, so in each entry the
// asterisks and brackets on show must be the ones its stored text escaped, no more and no fewer.
// Counting them against the stored row lets a literal asterisk stand without forbidding it.
const MARKS = ['*', '[', ']'];
const escaped = await page.evaluate(async ([resource, marks]) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rows = await new Promise((res, rej) => { const q = db.transaction('commentaryEntries').objectStore('commentaryEntries').index('resourceId').getAll(resource); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    db.close();
    return Object.fromEntries(rows.map((r) => [r.id, marks.map((m) => r.content.split('\\' + m).length - 1)]));
}, [RESOURCE, MARKS]);
// The passages each chapter holds, by the chapters index the app reads them through: a passage over a chapter end
// (#541) is in both chapters, so a passage's id does not name every chapter it belongs to
const passagesIn = await page.evaluate(async (resource) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('codex-scriptura'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rows = await new Promise((res, rej) => { const q = db.transaction('commentaryEntries').objectStore('commentaryEntries').index('resourceId').getAll(resource); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    db.close();
    const byChapter = {};
    for (const r of rows) for (const c of r.chapters) (byChapter[c] ??= []).push(r.id);
    return byChapter;
}, RESOURCE);
const shownIds = new Set();
const leaks = [];
let chaptersShown = 0;
const GOSPELS = [['Matt', 28], ['Mark', 16], ['Luke', 24], ['John', 21]];
const gospelChapters = GOSPELS.reduce((n, [, chapters]) => n + chapters, 0);
for (const [book, chapters] of GOSPELS) {
    await goto(book, 1);
    for (let chapter = 1; chapter <= chapters; chapter++) {
        if (chapter > 1) await page.click('#next-chapter');
        // The panel is on this chapter, and the passage on show is one of its own
        const there = await page.waitForFunction(([chapter, ids]) => {
            const panel = document.querySelector('.commentary-panel');
            const id = panel?.querySelector('.entry')?.dataset.entry;
            const title = panel?.querySelector('.passage-ref')?.getAttribute('title') ?? '';
            return title.startsWith('Passages in ') && title.endsWith(` ${chapter}`) && !!id && ids.includes(id);
        }, [chapter, passagesIn[`${book}.${chapter}`] ?? []], { timeout: 20000 }).then(() => true, () => false);
        if (!there) { leaks.push(`${book} ${chapter}: its entries never showed`); continue; }
        chaptersShown++;
        // One passage at a time: step from the first to the last. The lemma is a button of its own above the text
        await eachPassage(page, async () => {
            const [id, counts] = await page.locator('.commentary-panel .entry').evaluate((e, marks) => {
                const text = [e.querySelector('.lemma-text'), ...e.querySelectorAll('.commentary > p, .commentary > blockquote, .commentary > h4')].filter(Boolean).map((b) => b.textContent).join('\n');
                return [e.dataset.entry, marks.map((m) => text.split(m).length - 1)];
            }, MARKS);
            shownIds.add(id);
            if (String(counts) !== String(escaped[id])) leaks.push(`${id} shows ${counts} of ${MARKS.join(' ')} where its stored text escapes ${escaped[id]}`);
        });
    }
}
check('every Gospel chapter shows its commentary', chaptersShown === gospelChapters, `${chaptersShown} of ${gospelChapters}`);
check('every entry of the corpus was shown', shownIds.size === entry.recordCount, `${shownIds.size} of ${entry.recordCount}`);
check('no entry shows markup as text or loses an escaped character', leaks.length === 0, leaks.slice(0, 3).join(' | '));

check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

await ctx.close();
if (server) process.kill(-server.pid);
finish();
