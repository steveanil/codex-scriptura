import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Translation } from '@codex-scriptura/core';
import { strongsTagging, strongsWithdrawn } from 'virtual:capability-policy';
import { DATASETS } from '../../packages/data-pipeline/src/core/dataset-registry';
import { loadPolicy } from '../../vite-plugins/capability-policy';
import { withCapabilityPolicy } from './translation-capabilities';

const t = (id: string, extra: Partial<Translation> = {}) => ({ id, name: id, abbreviation: id, language: 'en', license: '', description: '', verseCount: 7, ...extra }) as Translation;

describe('the capability policy built into the app (issue #562)', () => {
    it('names exactly the translations the registry withdraws', () => {
        expect(strongsWithdrawn).toEqual(DATASETS.filter((d) => d.translation?.strongsWithdrawn).map((d) => d.translation!.id));
    });

    it('says how each tagged translation was tagged, exactly as the registry does (issue #576)', () => {
        expect(strongsTagging).toEqual(Object.fromEntries(DATASETS.flatMap((d) => (d.translation?.strongsTagging ? [[d.translation.id, d.translation.strongsTagging]] : []))));
        expect(Object.keys(strongsTagging).sort()).toEqual(DATASETS.filter((d) => d.translation?.strongs).map((d) => d.translation!.id).sort());
    });

    it('fails to load, rather than coming out empty, when the registry cannot be read or lists no translation', async () => {
        await expect(loadPolicy(join(import.meta.dirname, 'no-such-registry.ts'))).rejects.toThrow();
        await expect(loadPolicy(join(import.meta.dirname, 'roadmap.ts'))).rejects.toThrow(/lists no translations/);
    });

    it('takes the capabilities off a record that still claims them, and keeps the rest of it', () => {
        const old = t('ASV', { strongs: true, aligned: true, coverage: 'whole Bible', resourceId: 'asv' });
        expect(withCapabilityPolicy(old)).toStrictEqual(t('ASV', { coverage: 'whole Bible', resourceId: 'asv', strongsWithdrawn: true }));
        expect(old.strongs).toBe(true);
    });

    it('never adds a capability, and hands back every other record as it is', () => {
        for (const record of [t('KJV', { strongs: true, aligned: true }), t('YLT'), t('NEW', { strongsWithdrawn: true })]) {
            expect(withCapabilityPolicy(record)).toBe(record);
        }
    });

    it("limits a record from before the tagging was declared, by the app's own list (issue #576)", () => {
        const tagged = { strongs: true, aligned: true } as const;
        // What v0.4.3 and the develop builds after it wrote for a translation tagged per word type
        expect(withCapabilityPolicy(t('OLD', tagged), [], { OLD: 'word-type' })).toStrictEqual(t('OLD', { ...tagged, strongsTagging: 'word-type' }));
        expect(withCapabilityPolicy(t('OLD', { strongs: true }), [], { OLD: 'verse' }).strongsTagging).toBe('verse');
        const perWord = t('KJV', tagged);
        expect(withCapabilityPolicy(perWord, [], { KJV: 'word' })).toBe(perWord);
    });

    it('takes the more limited of what the app and the record say, and assumes nothing of a tagging it does not know', () => {
        const record = (strongsTagging?: string, aligned = true) => t('X', { strongs: true, aligned, strongsTagging } as Partial<Translation>);
        const limit = (r: Translation, tagging: Parameters<typeof withCapabilityPolicy>[2]) => withCapabilityPolicy(r, [], tagging).strongsTagging;
        // The app was updated first: the copy on the device is still the old one
        expect(limit(record('word-type'), { X: 'word' })).toBe('word-type');
        expect(limit(record('word'), { X: 'word-type' })).toBe('word-type');
        // A newer deploy's translation, seen by an older app
        expect(limit(record(), {})).toBe('word-type');
        expect(limit(record('per-morpheme'), {})).toBe('word-type');
        expect(limit(record(undefined, false), {})).toBe('verse');
        expect(limit(record('word'), {})).toBe('word');
    });

    it('a withdrawal takes the tagging with it', () => {
        expect(withCapabilityPolicy(t('X', { strongs: true, aligned: true, strongsTagging: 'word' }), ['X'], { X: 'word' })).toStrictEqual(t('X', { strongsWithdrawn: true }));
    });

    // Every way to reach the translations table or the db package's own readers of it
    const REACHES_THE_TABLE = [
        /\bget(Installed)?Translations\b/,
        /\bdb\s*[?!]?\s*\.\s*translations\b/,
        /\bdb\s*\[/,
        /\btables?\s*(<[^>]*>)?\s*\(?\s*['"`]translations['"`]/,
        /\bdb\s*\.\s*tables\b/,
        /\{[^{}]*\btranslations\b[^{}]*\}\s*=\s*db\b/,
    ];
    const reaches = (code: string) => REACHES_THE_TABLE.some((pattern) => pattern.test(code));
    /** The files that may, and why the policy is not needed there. */
    const EXCEPTIONS: Record<string, string> = {
        'lib/translation-capabilities.ts': 'applies the policy',
        'lib/seed.ts': 'writes the records; what it reads back only decides the next write and is never shown',
    };

    it.each([
        'await getTranslations()', 'getInstalledTranslations()', 'db.translations.toArray()', 'db.translations.get(id)', 'db.translations.bulkGet(ids)',
        'db.translations.toCollection()', "db.translations.orderBy('id')", 'db\n    .translations\n    .where(x)', "db['translations'].get(id)",
        "db.table('translations').toArray()", 'db.table<Translation>("translations")', 'const { verses, translations } = db;', 'db.tables.find((t) => t.name === name)',
    ])('the check below notices %j', (code) => expect(reaches(code)).toBe(true));

    it.each(['await getInstalledTranslationIds()', 'const { translations } = props;', 'translationLibrary.catalog', 'db.verses.get(id)'])('and is not set off by %j', (code) => expect(reaches(code)).toBe(false));

    const src = join(import.meta.dirname, '..');
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : /\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });

    it('is applied to every read of the catalog: nothing else in the app touches the table', () => {
        const readers = walk(src).filter((p) => reaches(readFileSync(p, 'utf8'))).map((p) => relative(src, p));
        expect(readers.sort()).toEqual(Object.keys(EXCEPTIONS).sort());
    });

    /** Code that may name a translation whose Strong's data is limited or withdrawn, and what for. */
    const NAMES_ONE: Record<string, string> = {
        'lib/components/settings/ReaderSection.svelte': 'the red letters of the WEB',
        'lib/library.ts': 'the red letters of the WEB',
        'lib/utils/translation-colors.ts': 'a colour per translation',
    };
    it('no other code names a limited translation: what one can do is read from its record (issue #576)', () => {
        const limited = [...strongsWithdrawn, ...Object.keys(strongsTagging).filter((id) => strongsTagging[id] !== 'word')];
        expect(limited.length).toBeGreaterThan(0);
        const named = new RegExp(`(['"\`])(?:${limited.join('|')})\\1|\\b(?:${limited.join('|')})\\s*:`);
        const code = (p: string) => readFileSync(p, 'utf8').replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
        expect(walk(src).filter((p) => named.test(code(p))).map((p) => relative(src, p)).sort()).toEqual(Object.keys(NAMES_ONE).sort());
    });
});
