import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Translation } from '@codex-scriptura/core';
import { strongsWithdrawn } from 'virtual:capability-policy';
import { DATASETS } from '../../packages/data-pipeline/src/core/dataset-registry';
import { loadPolicy } from '../../vite-plugins/capability-policy';
import { withCapabilityPolicy } from './translation-capabilities';

const t = (id: string, extra: Partial<Translation> = {}) => ({ id, name: id, abbreviation: id, language: 'en', license: '', description: '', verseCount: 7, ...extra }) as Translation;

describe('the capability policy built into the app (issue #562)', () => {
    it('names exactly the translations the registry withdraws', () => {
        expect(strongsWithdrawn).toEqual(DATASETS.filter((d) => d.translation?.strongsWithdrawn).map((d) => d.translation!.id));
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

    it('is applied to every read of the catalog: nothing else in the app reads the records past it', () => {
        const src = join(import.meta.dirname, '..');
        const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
            const path = join(dir, name);
            return statSync(path).isDirectory() ? walk(path) : /\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
        });
        const readers = walk(src).filter((p) => /\b(getTranslations|getInstalledTranslations)\b|\bdb\.translations\.(toArray|where|filter|each)\b/.test(readFileSync(p, 'utf8')));
        expect(readers.map((p) => relative(src, p))).toEqual(['lib/translation-capabilities.ts']);
    });
});
