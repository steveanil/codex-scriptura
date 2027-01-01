/**
 * The search page keeps its state in the address (issue #513).
 *
 * Run with `pnpm test:e2e:search`. In each mode: search, follow a result
 * into the reader, go Back, and the same query, mode, filters and open
 * topic must be on screen with their results. Also: a copied search URL
 * reopens the search, typing adds no history entries, and the older link
 * shapes (?q= alone, ?topic= alone) keep their meaning.
 */
import { atRest, BASE, ensureServer, ensureTranslationInstalled, launch, letTimersRun, makeChecker, openReader } from './harness.mjs';

const server = await ensureServer();
const { check, finish } = makeChecker({ plan: 53 });

const ctx = await launch();
const page = await ctx.newPage();
const pageErrors = [];
const watch = (p) => p.on('pageerror', (e) => pageErrors.push(String(e)));
watch(page);

const activeMode = (p) => p.locator('#search-mode [role="radio"][aria-checked="true"]').textContent();
const inputValue = (p) => p.inputValue('#search-input');
const search = (p) => p.evaluate(() => location.search);
const activePills = (p) => p.locator('.translation-pill.active').allTextContents().then((t) => t.map((s) => s.trim()).join(','));

async function chooseMode(label) {
    await page.click(`#search-mode [role="radio"]:text-is("${label}")`);
}

/** Let a search that is still to be sent be sent, and write the address: typing and filters wait 400 ms at most. */
const searchesSent = () => letTimersRun(page, 500);

/**
 * Click the sidebar's Search link with the search page already open, and
 * wait until the click has made its history entry and the page has put its
 * own address, `address`, on that entry. Resolves to whether both happened.
 */
async function clickSearchLink(address) {
    const before = await page.evaluate(() => navigation.currentEntry.id);
    await page.locator('a[href="/search"]:visible').first().click();
    const followed = await page.waitForFunction(([before, address]) => navigation.currentEntry.id !== before && location.search === address, [before, address], { timeout: 10000 }).then(() => true, () => false);
    await searchesSent();
    return followed;
}

/** Follow a result link into the reader, then press Back. */
async function followAndReturn(link) {
    await link.click();
    await page.waitForURL(/\/read\?/, { timeout: 60000 });
    await page.waitForSelector('.reader-content', { timeout: 60000 });
    await page.goBack();
    await page.waitForURL(/\/search/, { timeout: 30000 });
}

let aborted = false;
try {
    await openReader(page);
    // A second translation, so the same-page Back scenario can change the selection
    await ensureTranslationInstalled(page, 'WEB');

    // ── Typing adds no history entries ──
    await page.goto(`${BASE}/search`);
    await page.waitForSelector('#search-input');
    const lengthBefore = await page.evaluate(() => history.length);
    await page.click('#search-input');
    await page.keyboard.type('lovingkind', { delay: 40 });
    await page.waitForFunction(() => location.search.includes('q=lovingkind'), null, { timeout: 30000 });
    const lengthAfter = await page.evaluate(() => history.length);
    check('typing ten characters adds no history entries', lengthAfter === lengthBefore, `${lengthBefore} -> ${lengthAfter}`);

    // ── Topics: an open topic survives Back ──
    await page.goto(`${BASE}/search`);
    await chooseMode('Topics');
    await page.fill('#search-input', 'love');
    // On a fresh profile the topical index may still be installing
    const loveRow = page.locator('.topic-row:has(.topic-row-name:text-is("Love"))');
    await loveRow.waitFor({ timeout: 200000 });
    await loveRow.click();
    await page.waitForSelector('.topic-detail .topic-name:text-is("Love")', { timeout: 10000 });
    const topicUrl = page.url();
    await followAndReturn(page.locator('.topic-ref').first());
    await page.waitForSelector('.topic-detail .topic-name', { timeout: 30000 });
    check('Topics: query restored after Back', await inputValue(page) === 'love', await inputValue(page));
    check('Topics: mode restored after Back', await activeMode(page) === 'Topics', await activeMode(page));
    check('Topics: the Love topic is open after Back', (await page.locator('.topic-detail .topic-name').textContent()) === 'Love');
    check('Topics: its references are on screen', await page.locator('.topic-ref').count() > 0);
    const topicSearch = await search(page);
    check('Topics: the address carries q, mode and topic', topicSearch === '?q=love&mode=topics&topic=love', topicSearch);

    // ── A copied link reopens the same screen ──
    const fresh = await ctx.newPage();
    watch(fresh);
    await fresh.goto(topicUrl);
    await fresh.waitForSelector('.topic-detail .topic-name', { timeout: 60000 });
    check('copied link: query', await inputValue(fresh) === 'love', await inputValue(fresh));
    check('copied link: mode', await activeMode(fresh) === 'Topics');
    check('copied link: topic open', (await fresh.locator('.topic-detail .topic-name').textContent()) === 'Love');
    check('copied link: references on screen', await fresh.locator('.topic-ref').count() > 0);
    check('copied link: address left as it was', fresh.url() === topicUrl, fresh.url());
    await fresh.close();

    // ── The sidebar's Search link, clicked while a topic is open ──
    // A navigation to the route already on screen does not remount the page
    const followed = await clickSearchLink('?q=love&mode=topics&topic=love');
    const navSearch = await search(page);
    check('nav link: the address keeps q, mode and topic', followed && navSearch === '?q=love&mode=topics&topic=love', followed ? navSearch : `never on a new history entry, now ${navSearch}`);
    check('nav link: the screen is unchanged', await inputValue(page) === 'love'
        && await page.locator('.topic-detail .topic-name:text-is("Love")').count() === 1);
    await followAndReturn(page.locator('.topic-ref').first());
    await page.waitForSelector('.topic-detail .topic-name', { timeout: 30000 }).catch(() => {});
    check('nav link, then a result and Back: topic restored', await inputValue(page) === 'love'
        && await page.locator('.topic-detail .topic-name:text-is("Love")').count() === 1, await inputValue(page));
    const navBack = await search(page);
    check('nav link, then a result and Back: address', navBack === '?q=love&mode=topics&topic=love', navBack);

    // ── Back and Forward between two searches on the same page ──
    // The earlier search uses the default translation, the later one adds WEB
    await page.goto(`${BASE}/search`);
    await page.fill('#search-input', 'bread of life');
    await page.waitForFunction(() => location.search.includes('q=bread'), null, { timeout: 30000 });
    await clickSearchLink('?q=bread+of+life&mode=fulltext');
    await page.click('.translation-pill:text-is("WEB")');
    await page.fill('#search-input', 'kingdom of god');
    await page.waitForFunction(() => location.search.includes('q=kingdom') && location.search.includes('translations='), null, { timeout: 30000 });
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === 'bread of life', null, { timeout: 10000 }).catch(() => {});
    const backSearch = await search(page);
    check('same-page Back: the screen shows the earlier search', await inputValue(page) === 'bread of life', await inputValue(page));
    check('same-page Back: the address agrees', backSearch === '?q=bread+of+life&mode=fulltext', backSearch);
    check('same-page Back: only the default translation is selected', await activePills(page) === 'KJV', await activePills(page));
    await page.waitForSelector('.result-card', { timeout: 120000 }).catch(() => {});
    check('same-page Back: its results are on screen', await page.locator('.result-card').count() > 0);
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === 'kingdom of god', null, { timeout: 10000 }).catch(() => {});
    const fwdSearch = await search(page);
    check('same-page Forward: the screen shows the later search', await inputValue(page) === 'kingdom of god', await inputValue(page));
    check('same-page Forward: the address agrees', fwdSearch === '?q=kingdom+of+god&mode=fulltext&translations=KJV%2CWEB', fwdSearch);
    check('same-page Forward: WEB is selected again', await activePills(page) === 'KJV,WEB', await activePills(page));

    // ── Full Text ──
    await page.goto(`${BASE}/search`);
    await page.fill('#search-input', 'bread of life');
    // The index builds on first use
    await page.waitForSelector('.result-card', { timeout: 120000 });
    await followAndReturn(page.locator('.result-card').first());
    await page.waitForSelector('.result-card', { timeout: 120000 });
    check('Full Text: query restored after Back', await inputValue(page) === 'bread of life', await inputValue(page));
    check('Full Text: mode restored after Back', await activeMode(page) === 'Full Text', await activeMode(page));
    check('Full Text: results on screen', await page.locator('.result-card').count() > 0);
    const ftSearch = await search(page);
    check('Full Text: the address matches', ftSearch === '?q=bread+of+life&mode=fulltext', ftSearch);

    // ── Word Study ──
    await page.goto(`${BASE}/search`);
    await chooseMode('Word Study');
    await page.fill('#search-input', 'love');
    await page.locator('.lex-toggle').first().waitFor({ timeout: 60000 });
    await page.locator('.lex-toggle').first().click();
    await followAndReturn(page.locator('.result-card').first());
    await page.locator('.lex-card').first().waitFor({ timeout: 60000 });
    check('Word Study: query restored after Back', await inputValue(page) === 'love', await inputValue(page));
    check('Word Study: mode restored after Back', await activeMode(page) === 'Word Study', await activeMode(page));
    check('Word Study: results on screen', await page.locator('.lex-card').count() > 0);
    const wsSearch = await search(page);
    check('Word Study: the address matches', wsSearch === '?q=love&mode=concordance', wsSearch);

    // ── Filters: testament and word variants ──
    const unfiltered = await page.locator('.search-meta').textContent();
    await page.click('[aria-label="Testament"] [role="radio"]:text-is("NT")');
    await page.check('.variant-toggle input');
    await page.waitForFunction(() => location.search.includes('variants=1'), null, { timeout: 30000 });
    // The two filters send a search each, the testament 400 ms after its click, and each redraws the groups; click after both
    await searchesSent();
    await page.waitForFunction(
        (before) => { const t = document.querySelector('.search-meta')?.textContent; return !!t && t !== before && !t.includes('Searching'); },
        unfiltered,
        { timeout: 60000 },
    );
    await atRest(page, '.lex-card');
    await page.locator('.lex-toggle').first().click();
    const firstNt = page.locator('.result-card').first();
    await firstNt.waitFor({ timeout: 30000 });
    await followAndReturn(firstNt);
    await page.locator('.lex-card').first().waitFor({ timeout: 60000 });
    const ntChecked = await page.locator('[aria-label="Testament"] [role="radio"]:text-is("NT")').getAttribute('aria-checked');
    check('Filters: testament NT restored after Back', ntChecked === 'true', String(ntChecked));
    check('Filters: word variants still ticked after Back', await page.isChecked('.variant-toggle input'));
    check('Filters: query and mode restored', await inputValue(page) === 'love' && await activeMode(page) === 'Word Study');
    const filterSearch = await search(page);
    check('Filters: the address matches', filterSearch === '?q=love&mode=concordance&testament=NT&variants=1', filterSearch);

    // ── Back to a bare /search ──
    // A click on the Search link while the address is already a bare
    // /search replaces that entry, so the bare entry is made by clearing.
    await page.goto(`${BASE}/search`);
    await page.click('#search-input');
    await page.keyboard.type('mercy', { delay: 40 });
    await page.waitForFunction(() => location.search.includes('q=mercy'), null, { timeout: 30000 });
    await clickSearchLink('?q=mercy&mode=fulltext');
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === 'mercy', null, { timeout: 10000 }).catch(() => {});
    await page.click('[aria-label="Clear search"]');
    await page.waitForFunction(() => location.search === '', null, { timeout: 10000 }).catch(() => {});
    check('bare entry: clearing the earlier search leaves a bare address', await search(page) === '', await search(page));
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === 'mercy', null, { timeout: 10000 }).catch(() => {});
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === '', null, { timeout: 10000 }).catch(() => {});
    await searchesSent();
    const bareAddress = await page.evaluate(() => location.pathname + location.search);
    check('Back to a bare /search: the input is empty', await inputValue(page) === '', await inputValue(page));
    check('Back to a bare /search: the address is /search', bareAddress === '/search', bareAddress);
    await page.goForward();
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === 'mercy', null, { timeout: 10000 }).catch(() => {});
    const mercyAddress = await search(page);
    check('Forward from a bare /search: the query is back', await inputValue(page) === 'mercy', await inputValue(page));
    check('Forward from a bare /search: the address agrees', mercyAddress === '?q=mercy&mode=fulltext', mercyAddress);

    // ── Annotations: the query stays out of the address ──
    await page.goto(`${BASE}/search`);
    await chooseMode('Annotations');
    await page.click('#search-input');
    await page.keyboard.type('#grace', { delay: 40 });
    await page.waitForFunction(() => location.search.includes('mode=annotations'), null, { timeout: 30000 });
    // The page keeps the words on the history entry, in the same step that writes the address
    await page.waitForFunction(() => Object.values(history.state ?? {}).includes('#grace'), null, { timeout: 10000 }).catch(() => {});
    await searchesSent();
    const annSearch = await page.evaluate(() => location.href);
    check('Annotations: no q in the address', !new URL(annSearch).searchParams.has('q'), annSearch);
    check('Annotations: the words are nowhere in the address', !annSearch.toLowerCase().includes('grace'), annSearch);
    await page.locator('a[href="/read"][aria-label="Read"]:visible').first().click();
    await page.waitForURL(/\/read/, { timeout: 60000 });
    await page.goBack();
    await page.waitForURL(/\/search/, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#search-input')?.value === '#grace', null, { timeout: 10000 }).catch(() => {});
    const annBack = await page.evaluate(() => location.href);
    check('Annotations, after Back: the query is restored', await inputValue(page) === '#grace', await inputValue(page));
    check('Annotations, after Back: the mode is Annotations', await activeMode(page) === 'Annotations', await activeMode(page));
    check('Annotations, after Back: still no q in the address', !new URL(annBack).searchParams.has('q'), annBack);
    // The words do not survive a reload: with ssr = false, SvelteKit's boot
    // navigation rewrites the entry's state with only its own keys.
    const stateBeforeReload = await page.evaluate(() => JSON.stringify(history.state));
    await page.reload();
    await page.waitForSelector('#search-input');
    await page.waitForFunction(() => document.querySelector('#search-mode [role="radio"][aria-checked="true"]')?.textContent?.trim() === 'Annotations', null, { timeout: 10000 }).catch(() => {});
    await searchesSent();
    const stateAfterReload = await page.evaluate(() => JSON.stringify(history.state));
    console.log(`NOTE  Annotations reload: input ${JSON.stringify(await inputValue(page))}; history.state before ${stateBeforeReload}; after ${stateAfterReload}`);
    const annReload = await page.evaluate(() => location.href);
    check('Annotations, after a reload: the mode is Annotations', await activeMode(page) === 'Annotations', await activeMode(page));
    check('Annotations, after a reload: still no q in the address', !new URL(annReload).searchParams.has('q'), annReload);
    check('Annotations, after a reload: the words are nowhere in the address', !annReload.toLowerCase().includes('grace'), annReload);

    // ── Older link shapes ──
    await page.goto(`${BASE}/search?q=grace`);
    await page.locator('.lex-card').first().waitFor({ timeout: 60000 });
    check('?q=grace opens Word Study', await activeMode(page) === 'Word Study', await activeMode(page));
    check('?q=grace searches grace', await inputValue(page) === 'grace', await inputValue(page));

    await page.goto(`${BASE}/search?topic=forgiveness`);
    await page.waitForSelector('.topic-detail .topic-name', { timeout: 60000 });
    const topicName = await page.locator('.topic-detail .topic-name').textContent();
    check('?topic=forgiveness opens that topic', topicName === 'Forgiveness', topicName);
    check('?topic=forgiveness is in Topics mode', await activeMode(page) === 'Topics');
    check('?topic=forgiveness fills the query with the topic name', await inputValue(page) === 'Forgiveness', await inputValue(page));
} catch (err) {
    aborted = true;
    console.log(`FAIL  suite aborted: ${err instanceof Error ? err.message : err}`);
}

check('no page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));

await ctx.close();
if (server) server.kill();
if (aborted) process.exit(1);
finish();
