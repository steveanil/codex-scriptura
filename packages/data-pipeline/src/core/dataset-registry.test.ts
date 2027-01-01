import { describe, it, expect } from 'vitest';
import { strongsIndexDatasetId } from '@codex-scriptura/core';
import { DATASETS } from './dataset-registry.js';

const translations = DATASETS.flatMap((d) => (d.translation ? [d.translation] : []));

describe('dataset registry - Strong\'s capabilities', () => {
    it('ships a Strong\'s index for every tagged translation and for no other', () => {
        const indexes = DATASETS.filter((d) => d.id.startsWith('strongs-index:')).map((d) => d.id).sort();
        expect(indexes).toEqual(translations.filter((t) => t.strongs).map((t) => strongsIndexDatasetId(t.id)).sort());
    });

    it('never offers word alignment without Strong\'s numbers', () => {
        expect(translations.filter((t) => t.aligned && !t.strongs)).toEqual([]);
    });

    it('says how every tagged translation was tagged, and says it of no other (issue #576)', () => {
        const allowed = (t: (typeof translations)[number]) => (!t.strongs ? [undefined] : t.aligned ? ['word', 'word-type'] : ['verse']);
        expect(translations.filter((t) => !(allowed(t) as unknown[]).includes(t.strongsTagging)).map((t) => ({ id: t.id, strongsTagging: t.strongsTagging }))).toEqual([]);
    });

    it('a translation whose numbers are withdrawn offers neither Strong\'s search nor alignment (issue #562)', () => {
        for (const t of translations.filter((t) => t.strongsWithdrawn)) expect({ id: t.id, strongs: t.strongs, aligned: t.aligned }).toEqual({ id: t.id, strongs: undefined, aligned: undefined });
    });
});
