/**
 * WCAG contrast for the accent picker: the accent is link and control
 * text on both theme backgrounds, so it has to hold AA (4.5:1) on each.
 */
import { hexToRgb, relativeLuminance } from './color';

/** The dark theme's page. A constant that a test holds to app.css: see themeBackground. */
export const DARK_BG = '#0f1319';
/** Fallbacks for environments without a stylesheet (tests, SSR); the browser reads the real tokens. */
export const LIGHT_BG = '#faf9fc';
export const LIGHT_HOVER_BG = '#eeedf4';
export const AA_TEXT = 4.5;

let probe: HTMLElement | null = null;

/**
 * A colour token of the light theme as app.css defines it right now. The
 * [data-theme="light"] selector matches any element, so a hidden probe
 * carrying the attribute resolves its value without switching the page.
 */
function lightToken(token: string, fallback: string): string {
    if (typeof document === 'undefined') return fallback;
    if (!probe) {
        probe = document.createElement('div');
        probe.hidden = true;
        probe.setAttribute('aria-hidden', 'true');
        probe.dataset.theme = 'light';
        document.body.appendChild(probe);
    }
    const v = getComputedStyle(probe).getPropertyValue(token).trim();
    return isHex(v) ? v : fallback;
}

/** app.css gives the dark tokens to :root only, so in a light page no element has them and they cannot be read. */
export function themeBackground(theme: 'dark' | 'light'): string {
    return theme === 'dark' ? DARK_BG : lightToken('--color-bg', LIGHT_BG);
}

/**
 * The darkest surface accent text sits on in the light theme: a hovered
 * row. An accent that holds AA here holds it on every lighter surface.
 */
export function lightAccentSurface(): string {
    return lightToken('--color-bg-hover', LIGHT_HOVER_BG);
}

export function contrastRatio(fg: string, bg: string): number {
    const a = relativeLuminance(fg);
    const b = relativeLuminance(bg);
    const [hi, lo] = a >= b ? [a, b] : [b, a];
    return (hi + 0.05) / (lo + 0.05);
}

export function isHex(value: string): boolean {
    return hexToRgb(value) !== null;
}

/** "6.4:1", one decimal, for the readout. */
export function formatRatio(ratio: number): string {
    return `${ratio.toFixed(1)}:1`;
}

function toHex([r, g, b]: [number, number, number]): string {
    return '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
}

/**
 * The nearest darker shade of `hex` that reaches `target` on `bg`, mixing
 * toward black in small steps and keeping the hue. Returns the input when
 * it already passes, and black's neighbourhood when nothing else does.
 */
export function darkenUntil(hex: string, bg: string, target = AA_TEXT): string {
    const rgb = hexToRgb(hex);
    if (!rgb) return hex;
    if (contrastRatio(hex, bg) >= target) return hex;
    for (let step = 1; step <= 40; step++) {
        const amount = step / 40;
        const candidate = toHex([rgb[0] * (1 - amount), rgb[1] * (1 - amount), rgb[2] * (1 - amount)]);
        if (contrastRatio(candidate, bg) >= target) return candidate;
    }
    return '#000000';
}

/**
 * The accent a theme renders. Dark uses the stored hue. Light uses the
 * explicit light accent when the user set one (including the stored hue
 * itself, which is how "one hue for both themes" is recorded), and
 * otherwise the stored hue darkened only as far as AA text needs, so a
 * profile that never opened Settings is readable in both themes (#456).
 */
export function resolveAccent(
    prefs: { accentColor: string; accentColorLight?: string },
    theme: 'dark' | 'light',
    lightSurface: string = lightAccentSurface(),
): string {
    if (theme === 'dark') return prefs.accentColor;
    return prefs.accentColorLight || darkenUntil(prefs.accentColor, lightSurface);
}
