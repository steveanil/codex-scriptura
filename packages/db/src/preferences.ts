import { THEMES, COLUMN_WIDTHS, DENSITIES, STARTUP_MODES, type UserPreferences } from '@codex-scriptura/core';
import { db, writeAndEnd } from './database.js';

// ─── Default Preferences ──────────────────────────────────

const DEFAULT_PREFERENCES: Omit<UserPreferences, 'id'> = {
    activeTranslation: 'KJV',
    theme: 'dark',
    accentColor: '#5e9ed6',
    fonts: {
        ui: 'Instrument Sans',
        reader: 'Newsreader',
        greek: 'SBL Greek',
        hebrew: 'SBL Hebrew',
        size: 19,
    },
    reader: {
        lineHeight: 1.95,
        columnWidth: 'medium',
        density: 'normal',
        showVerseNumbers: true,
        showRedLetters: true,
        paragraphMode: true,
    },
    highlightPresets: [
        { id: 'yellow', name: 'Yellow', color: '#f59e0b' },
        { id: 'green',  name: 'Green',  color: '#22c55e' },
        { id: 'blue',   name: 'Blue',   color: '#3b82f6' },
        { id: 'pink',   name: 'Pink',   color: '#ec4899' },
    ],
    readingSpeed: 200,
    startup: { mode: 'last', book: 'Gen', chapter: 1 },
    lastBook: 'Gen',
    lastChapter: 1,
};

type Rec = Record<string, unknown>;
type Check = (v: unknown) => boolean;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr: Check = (v) => typeof v === 'string';
const isNum: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const isBool: Check = (v) => typeof v === 'boolean';
const oneOf = (allowed: Record<string, true>): Check => (v) => typeof v === 'string' && Object.hasOwn(allowed, v);

/** A required field that fails its check takes the default; an optional one is dropped, which every reader reads as absent. Fields not listed are kept as they are. */
function repair(raw: unknown, defaults: Rec, required: Record<string, Check>, optional: Record<string, Check> = {}): Rec {
    const out: Rec = isRec(raw) ? { ...raw } : {};
    for (const [key, ok] of Object.entries(required)) if (!ok(out[key])) out[key] = structuredClone(defaults[key]);
    for (const [key, ok] of Object.entries(optional)) if (out[key] !== undefined && !ok(out[key])) delete out[key];
    return out;
}

/**
 * The stored record as the app can use it: a missing section or field,
 * or one of the wrong type, falls back to the default instead of
 * throwing while the reader starts (issue #569). Nothing is written
 * here; the next ordinary save stores the completed record.
 */
export function normalizePreferences(raw: unknown): UserPreferences {
    const d = DEFAULT_PREFERENCES as unknown as Rec;
    const top = repair(raw, d, {
        activeTranslation: (v) => isStr(v) && v !== '',
        theme: oneOf(THEMES),
        accentColor: isStr,
        highlightPresets: Array.isArray,
    }, {
        accentColorLight: isStr,
        readingSpeed: (v) => isNum(v) && (v as number) > 0,
        studyRailWidth: isNum,
        lastBook: isStr,
        lastChapter: isNum,
        startup: (v) => isRec(v) && oneOf(STARTUP_MODES)(v.mode) && isStr(v.book) && isNum(v.chapter),
    });
    // A list with no usable preset left would leave the highlight toolbar without colours
    const stored = top.highlightPresets as unknown[];
    const presets = stored.filter((p) => isRec(p) && isStr(p.id) && isStr(p.name) && isStr(p.color));
    return {
        ...top,
        id: 'default',
        fonts: repair(top.fonts, d.fonts as Rec, { ui: isStr, reader: isStr, greek: isStr, hebrew: isStr, size: isNum }),
        reader: repair(top.reader, d.reader as Rec, {
            lineHeight: isNum,
            columnWidth: oneOf(COLUMN_WIDTHS),
            density: oneOf(DENSITIES),
            showVerseNumbers: isBool,
            showRedLetters: isBool,
            paragraphMode: isBool,
        }, { showFootnotes: isBool }),
        highlightPresets: presets.length > 0 || stored.length === 0 ? presets : structuredClone(DEFAULT_PREFERENCES.highlightPresets),
    } as UserPreferences;
}

export function defaultPreferences(): UserPreferences {
    return { id: 'default', ...structuredClone(DEFAULT_PREFERENCES) };
}

/** Get user preferences (singleton). */
export async function getSettings(): Promise<UserPreferences> {
    const prefs = await db.settings.get('default');
    return prefs ? normalizePreferences(prefs) : defaultPreferences();
}

/** Save user preferences. */
export async function saveSettings(prefs: UserPreferences): Promise<void> {
    await writeAndEnd(() => db.settings.put(prefs));
}

// ─── v0.3.0 Preferences API ───────────────────────────────

/** Reset user preferences to factory defaults and return them. */
export async function resetUserPreferencesToDefaults(): Promise<UserPreferences> {
    const defaults = defaultPreferences();
    await db.settings.put(defaults);
    return defaults;
}

// ─── Key-Value Store ──────────────────────────────────────

/** Read an app-state value from the kv table. */
export async function getKv<T>(id: string): Promise<T | undefined> {
    const rec = await db.kv.get(id);
    return rec?.value as T | undefined;
}

/** Write an app-state value to the kv table. Values must be structured-cloneable (no reactive proxies - snapshot first). */
export async function setKv(id: string, value: unknown): Promise<void> {
    await writeAndEnd(() => db.kv.put({ id, value }));
}

/** Delete an app-state value from the kv table. */
export async function deleteKv(id: string): Promise<void> {
    await writeAndEnd(() => db.kv.delete(id));
}
