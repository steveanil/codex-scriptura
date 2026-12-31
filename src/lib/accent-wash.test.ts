/**
 * Text on an accent wash holds AA (issue #479).
 *
 * A wash is the accent laid thinly over the surface behind it. The accent is
 * only dark (or light) enough for text on the plain surfaces, so text on a
 * wash is not written in it: it uses --color-text-primary. This finds every
 * rule in the sources that paints a wash, works out the colour of the text
 * on it, and computes the contrast from the tokens, in both themes and for
 * every preset. A wash whose text is coloured by other rules, or that has
 * no text, says so in ON_THE_WASH; one that is missing there fails.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ACCENT_PRESETS } from './accent-presets';
import { AA_TEXT, contrastRatio, resolveAccent } from './utils/contrast';
import { hexToRgb } from './utils/color';

const AA_ICON = 3;
const SRC = join(__dirname, '..');

type Rgb = [number, number, number];
type Theme = 'light' | 'dark';

type OnTheWash = {
    /** Selectors in the same file that colour text inside, beside the rule's own colour. */
    text?: string[];
    /** Another wash of the same file that this one can lie on. */
    onWash?: string;
    /** The rule colours an icon, not text. */
    icon?: boolean;
    /** The surfaces it really lies on, where the text does not hold on every one of them. */
    over?: string[];
};

const RED_LETTER = '.verse-flow :global(.wj)';
/** Everything in a tinted verse: its words, its number, and the marks that stand out in it (a note, an open reference count, a footnote letter under the pointer). */
const IN_A_VERSE = ['.verse-flow', '.verse-num', RED_LETTER, '.verse-num.has-note', '.xref-indicator.xref-active', '.xref-indicator:hover', '.verse-flow :global(.fn-call:hover)'];

/**
 * What the rule alone does not say. An empty entry: nothing is written on it.
 */
const ON_THE_WASH: Record<string, OnTheWash> = {
    'lib/components/ReaderPane.svelte .verse:hover': { text: IN_A_VERSE, over: ['--color-bg'] },
    'lib/components/ReaderPane.svelte .verse.linked-hover': { text: IN_A_VERSE, over: ['--color-bg'] },
    'lib/components/ReaderPane.svelte .verse.selected': { text: IN_A_VERSE, over: ['--color-bg'] },
    'lib/components/ReaderPane.svelte .verse-flow :global(.dv)': { text: ['.verse-flow', RED_LETTER], over: ['--color-bg'], onWash: '.verse.selected' },
    'lib/components/ReaderPane.svelte .xref-graph-link:hover': { icon: true, over: ['--color-bg'] },
    'lib/components/ReaderWorkspace.svelte .pane-divider:hover': {},
    'lib/components/ReaderWorkspace.svelte .divider-dragging .pane-divider': {},
    'lib/components/StudyRail.svelte .rail-resize-handle:hover': {},
    'lib/components/StudyRail.svelte .resizing .rail-resize-handle': {},
    'lib/components/CommentaryPanel.svelte .outline-row.current': { text: ['.row-count', '.row-lemma', '.row-mark'] },
    'lib/components/search/TopicsResults.svelte .topic-row:hover': { text: ['.topic-row-name', '.topic-row-count'], over: ['--color-bg'] },
    'lib/components/search/WordStudyResults.svelte .strongs-entry-card': {
        text: ['.strongs-entry-card .lex-strongs', '.lex-lemma', '.lex-translit', '.lex-pron', '.lex-gloss', '.lex-hebrew', '.lex-greek'],
        over: ['--color-bg'],
    },
    "lib/components/settings/LibrarySection.svelte .lib-tab[aria-selected='true']": { text: ['.count'], over: ['--color-bg-elevated'] },
    'routes/+layout.svelte .nav-item.active': { over: ['--color-bg-elevated'] },
    'routes/search/+page.svelte .save-btn:hover': { icon: true, over: ['--color-bg-elevated'] },
};

/**
 * The one text that is short, where one wash lies on another, and what it does
 * reach: no red holds 4.5:1 on divergence shading inside a hovered or selected
 * verse of the dark theme before it is a pink (app.css, --color-red-letter-dark).
 */
const SHORT_ON_TWO: Record<Theme, Record<string, number>> = { light: {}, dark: { [RED_LETTER]: 3.5 } };

// ─── The rules ────────────────────────────────────────────

type Rule = { file: string; line: number; selector: string; declarations: Map<string, string> };

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(svelte|css)$/.test(name)) out.push(p);
    }
    return out;
}
const blank = (text: string) => text.replace(/[^\n]/g, ' ');

const files = walk(SRC).map((path) => {
    const text = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, blank);
    const start = path.endsWith('.css') ? 0 : text.lastIndexOf('<style');
    return {
        path: path.slice(SRC.length + 1),
        markup: start < 0 ? text : text.slice(0, start),
        css: start < 0 ? blank(text) : blank(text.slice(0, start)) + text.slice(start),
    };
});

const rules: Rule[] = files.flatMap(({ path, css }) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => {
        const declarations = new Map(
            [...m[2].matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map((d) => [d[1], d[2].replace(/\s+/g, ' ').trim()] as const));
        const at = m.index + m[1].length - m[1].trimStart().length;
        const line = css.slice(0, at).split('\n').length;
        return m[1].replace(/<style[^>]*>/, '').split(',').map((selector) => ({ file: path, line, selector: selector.replace(/\s+/g, ' ').trim(), declarations }));
    }));

const appCss = files.find((f) => f.path === 'app.css')!.css;
const blocks = { dark: appCss.match(/:root\s*{([\s\S]*?)\n}/)![1], light: appCss.match(/\[data-theme="light"\]\s*{([\s\S]*?)\n}/)![1] };

// ─── Colours ──────────────────────────────────────────────

/** A token's value in a theme; what the light theme does not redefine it takes from the dark. */
function token(theme: Theme, name: string, fallback?: string): string {
    const find = (block: string) => block.match(new RegExp(`(?:^|\\s)${name}:\\s*([^;]+);`))?.[1].trim();
    const value = find(blocks[theme]) ?? find(blocks.dark) ?? fallback;
    if (!value) throw new Error(`app.css has no ${name}`);
    const alias = value.match(/^var\((--[\w-]+)\)$/);
    return alias ? token(theme, alias[1]) : value;
}
const over = (top: Rgb, alpha: number, below: Rgb) => top.map((c, i) => c * alpha + below[i] * (1 - alpha)) as Rgb;
const hex = (c: Rgb) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

/** The plain surfaces. The dark hover surface is itself a film, over each of the others. */
function surfaces(theme: Theme): { name: string; rgb: Rgb }[] {
    const names = [...blocks[theme].matchAll(/(?:^|\s)(--color-bg[\w-]*):/g)].map((m) => m[1]);
    const solid = names.filter((n) => hexToRgb(token(theme, n))).map((name) => ({ name, rgb: hexToRgb(token(theme, name))! }));
    const films = names.filter((n) => !hexToRgb(token(theme, n))).flatMap((name) => {
        const [r, g, b, a] = token(theme, name).match(/[\d.]+/g)!.map(Number);
        return solid.map((s) => ({ name: `${name} over ${s.name}`, rgb: over([r, g, b], a, s.rgb) }));
    });
    return [...solid, ...films];
}

// The accent family is set by the layout from the stored accent, so its numbers are read there
const layout = files.find((f) => f.path === 'routes/+layout.svelte')!.markup;
const family = {
    subtle: layout.match(/'--color-accent-subtle', withAlpha\(accent, dark \? ([\d.]+) : ([\d.]+)\)/)!.slice(1).map(Number),
    hover: layout.match(/lighten\(accent, ([\d.]+)\) : darken\(accent, ([\d.]+)\)/)!.slice(1).map(Number),
};
const ofTheme = ([dark, light]: number[], theme: Theme) => (theme === 'dark' ? dark : light);

function colour(value: string, theme: Theme, accent: Rgb): Rgb | null {
    const [, name, fallback] = value.match(/^var\((--[\w-]+)(?:, (#\w+))?\)$/) ?? [];
    if (name === '--color-accent') return accent;
    if (name === '--color-accent-hover') return over(theme === 'dark' ? [255, 255, 255] : [0, 0, 0], ofTheme(family.hover, theme), accent);
    return hexToRgb(name ? token(theme, name, fallback) : value);
}

// ─── The washes ───────────────────────────────────────────

const ACCENT = /var\(--color-accent-subtle\)|color-mix\(in srgb, var\(--color-accent\)[^()]*(?:\([^()]*\))?[^()]*\)/;
/** The accent's share of a wash, and the surface it is mixed with when it names one. */
function washOf(value: string, theme: Theme): { alpha: number; mixedWith?: string } | null {
    if (value.includes('var(--color-accent-subtle)')) return { alpha: ofTheme(family.subtle, theme) };
    const mix = value.match(/color-mix\(in srgb, var\(--color-accent\) ([\d.]+)%, (?:(transparent)|var\((--[\w-]+)\))\)/);
    return mix ? { alpha: Number(mix[1]) / 100, mixedWith: mix[3] } : null;
}
const keyOf = (r: Rule) => `${r.file} ${r.selector}`;
/** A rule's background, with a custom property of the same file (the divergence shade) put in its place. */
function background(r: Rule): string {
    const value = r.declarations.get('background') ?? r.declarations.get('background-color') ?? '';
    const own = value.match(/^var\((--[\w-]+)\)$/)?.[1];
    const local = own && rules.find((o) => o.file === r.file && o.file !== 'app.css' && ACCENT.test(o.declarations.get(own) ?? ''));
    return local ? local.declarations.get(own!)! : value;
}
const washes = rules.filter((r) => washOf(background(r), 'light'));

/** The rule's own text colour, else the one its element has without the state (.pill:hover, .tab[aria-selected], .row.current). */
function ownColour(r: Rule): string | undefined {
    const parts = r.selector.split(' ');
    const plain = parts.pop()!.replace(/::?[\w-]+(\([^)]*\))?/g, '').replace(/\[[^\]]*\]/g, '').replace(/^(\.[\w-]+|[a-z]+).*$/, '$1');
    return [r.selector, [...parts, plain].join(' '), plain]
        .map((selector) => rules.find((o) => o.file === r.file && o.selector === selector && o.declarations.has('color')))
        .find((o) => o)?.declarations.get('color');
}
/** What a rule gives text inside: the rule for it in that place, else its own, and in the dark theme the dark one of either. */
function given(file: string, selector: string, property: string, theme: Theme): string | undefined {
    const names = [selector, selector.split(' ').pop()!];
    const dark = theme === 'dark' ? names.map((name) => `:global([data-theme="dark"]) ${name}`) : [];
    return [...dark, ...names]
        .map((name) => rules.find((r) => r.file === file && r.selector === name && r.declarations.has(property)))
        .find((r) => r)?.declarations.get(property);
}
/** A tint of its own behind text inside, such as a badge's. */
function filmOf(file: string, selector: string, theme: Theme): { rgb: Rgb; alpha: number } | null {
    const [r, g, b, alpha] = given(file, selector, 'background', theme)?.match(/^rgba\((.*)\)$/)?.[1].split(',').map(Number) ?? [];
    return alpha === undefined ? null : { rgb: [r, g, b], alpha };
}

/** Every accent preset, as the theme renders it. */
const accents = (theme: Theme) => ACCENT_PRESETS.map((p) => ({ name: p.name, rgb: hexToRgb(resolveAccent({ accentColor: p.hex }, theme))! }));

describe('text on an accent wash (issue #479)', () => {
    it('finds the washes the issue names, and more', () => {
        const found = washes.map(keyOf);
        expect(found).toContain('lib/components/annotations/AnnotationCard.svelte .theme-pill');
        expect(found).toContain('lib/components/annotations/AnnotationCard.svelte .theme-pill:hover');
        expect(found).toContain('lib/components/Toaster.svelte .toast-action:hover');
        expect(found).toContain('lib/components/ReaderPane.svelte .verse-flow :global(.dv)');
        expect(found.length).toBeGreaterThan(30);
    });

    it('nothing paints a wash where this does not look: in the markup, or through another property', () => {
        const ink = /^(border|outline|box-shadow|text-decoration|--)/;
        const strays = [
            ...files.filter((f) => ACCENT.test(f.markup)).map((f) => `${f.path}: in the markup`),
            ...rules.flatMap((r) => [...r.declarations].filter(([name, value]) => ACCENT.test(value) && !/^background(-color)?$/.test(name) && !ink.test(name)).map(([name]) => `${keyOf(r)}: ${name}`)),
            ...rules.filter((r) => ACCENT.test(background(r)) && !washOf(background(r), 'light')).map((r) => `${keyOf(r)}: ${background(r)}`),
        ];
        expect(strays).toEqual([]);
    });

    it('every wash has a text colour of its own or says what is on it', () => {
        expect(washes.filter((r) => !ownColour(r) && !ON_THE_WASH[keyOf(r)]).map((r) => `${r.file}:${r.line} ${r.selector}`)).toEqual([]);
        expect(Object.keys(ON_THE_WASH).filter((key) => !washes.some((r) => keyOf(r) === key))).toEqual([]);
    });

    for (const theme of ['light', 'dark'] as const) {
        it(`holds ${AA_TEXT}:1 for text and ${AA_ICON}:1 for icons with every preset, ${theme} theme`, () => {
            const low: string[] = [];
            for (const r of washes) {
                const wash = washOf(background(r), theme)!;
                const on = ON_THE_WASH[keyOf(r)] ?? {};
                const own = ownColour(r);
                const inside = (on.text ?? []).map((who) => {
                    const ink = given(r.file, who, 'color', theme);
                    if (!ink) throw new Error(`${r.file} gives ${who} no colour`);
                    // A property that the wash sets for what is on it
                    const value = r.declarations.get(ink.match(/^var\((--[\w-]+)\)$/)?.[1] ?? '') ?? ink;
                    return { who, value, need: AA_TEXT, film: filmOf(r.file, who, theme) };
                });
                const inks = [...(own ? [{ who: r.selector, value: own, need: on.icon ? AA_ICON : AA_TEXT, film: null }] : []), ...inside];
                const under = on.onWash && washOf(background(washes.find((w) => w.file === r.file && w.selector === on.onWash)!), theme)!;
                const below = surfaces(theme).filter((s) => wash.mixedWith ? s.name === wash.mixedWith : !on.over || on.over.includes(s.name));
                expect(below.length, keyOf(r)).toBeGreaterThan(0);
                for (const { who, value, need, film } of inks) {
                    let worst = { ratio: Infinity, need, where: '' };
                    for (const accent of accents(theme)) for (const s of below) {
                        const beds = [{ where: s.name, rgb: s.rgb, need }];
                        if (under) beds.push({ where: `${on.onWash} over ${s.name}`, rgb: over(accent.rgb, under.alpha, s.rgb), need: SHORT_ON_TWO[theme][who] ?? need });
                        for (const bed of beds) {
                            const washed = over(accent.rgb, wash.alpha, bed.rgb);
                            const ratio = contrastRatio(hex(colour(value, theme, accent.rgb)!), hex(film ? over(film.rgb, film.alpha, washed) : washed));
                            if (ratio - bed.need < worst.ratio - worst.need) worst = { ratio, need: bed.need, where: `${accent.name} on ${bed.where}` };
                        }
                    }
                    if (worst.ratio < worst.need) low.push(`${r.file}:${r.line} ${r.selector}${who === r.selector ? '' : ` holds ${who}`}: ${worst.ratio.toFixed(2)}:1 (${worst.where})`);
                }
            }
            expect(low).toEqual([]);
        });
    }
});
