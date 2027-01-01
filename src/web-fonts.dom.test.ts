// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The web fonts come from another host, which may be slow, silent or gone
// (issue #596). A browser paints nothing and runs no script while a
// stylesheet of the page is on its way, so none may come from elsewhere.

const template = fs.readFileSync(path.resolve('src/app.html'), 'utf8');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

describe('what a page waits for', () => {
    it('no stylesheet of the app imports one from another host', () => {
        const styles = files('src').filter((f) => /\.(css|svelte)$/.test(f));
        expect(styles).toContain(path.join('src', 'app.css'));
        expect(styles.filter((f) => /@import\s+(url\()?\s*['"]?(https?:)?\/\//.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
    });

    it('the page itself asks no other host for a stylesheet or a script, only for a preload', () => {
        const page = new DOMParser().parseFromString(template, 'text/html');
        const elsewhere = (el: Element, name: string) => /^(https?:)?\/\//.test(el.getAttribute(name) ?? '');
        expect([...page.querySelectorAll('script[src]')].filter((s) => elsewhere(s, 'src'))).toEqual([]);
        expect([...page.querySelectorAll('link')].filter((l) => elsewhere(l, 'href')).map((l) => [l.id, l.rel, l.getAttribute('as')])).toEqual([['web-fonts', 'preload', 'style']]);
        // A content security policy (issue #492) would refuse a handler in the markup
        expect([...page.querySelectorAll('*')].flatMap((el) => el.getAttributeNames()).filter((n) => n.startsWith('on'))).toEqual([]);
    });
});

describe('the web fonts', () => {
    const link = () => document.querySelector<HTMLLinkElement>('#web-fonts')!;
    beforeEach(() => {
        vi.resetModules();
        document.head.innerHTML = new DOMParser().parseFromString(template, 'text/html').querySelector('#web-fonts')!.outerHTML;
    });
    afterEach(() => { vi.restoreAllMocks(); document.head.innerHTML = ''; });

    it('are put to use when they arrive, and not before', async () => {
        await import('./hooks.client');
        expect(link().rel).toBe('preload');
        link().dispatchEvent(new Event('load'));
        expect(link().rel).toBe('stylesheet');
        expect(link().href).toContain('family=Newsreader');
    });

    it('are put to use at once when they were there before the app', async () => {
        vi.spyOn(performance, 'getEntriesByName').mockImplementation((name) => (name === link().href ? [{} as PerformanceEntry] : []));
        await import('./hooks.client');
        expect(link().rel).toBe('stylesheet');
    });

    it('are left alone when their host refuses, and by a page that has none', async () => {
        await import('./hooks.client');
        link().dispatchEvent(new Event('error'));
        expect(link().rel).toBe('preload');
        vi.resetModules();
        document.head.innerHTML = '';
        await import('./hooks.client');
    });
});
