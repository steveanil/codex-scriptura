import { describe, expect, it } from 'vitest';
import { resources, resourceOf } from 'virtual:resource-catalog';
import type { ResourceDescriptor } from '@codex-scriptura/core';
import type { DescribedResource } from '@codex-scriptura/db';
import { creditGroups, resourceTypeLabel, sourceIdentity } from './credits';
import { isResourceDescriptor } from './data-manifest';

const r = (id: string, type: ResourceDescriptor['type'], title: string, extra: Partial<ResourceDescriptor> = {}): ResourceDescriptor => ({
    id, type, title, version: 'r1',
    license: { spdx: 'public-domain', name: 'Public domain' },
    provenance: [{ sourceId: `${id}-source`, name: title, url: `https://example.org/${id}`, license: 'public-domain', acquisition: { basis: 'public-domain-digital', source: 'download', method: 'download', thirdPartyTranscriptionReused: false } }],
    ...extra,
});

const offered = (...resources: ResourceDescriptor[]): DescribedResource[] => resources.map((resource) => ({ resource, installed: 'none' }));

describe('credits (issue #235)', () => {
    it('groups translations first, then datasets, each by title', () => {
        const groups = creditGroups([
            { resource: r('naves', 'topical-index', "Nave's Topical Bible"), installed: 'whole' },
            { resource: r('web', 'translation', 'World English Bible'), installed: 'none' },
            { resource: r('cross-references', 'cross-references', 'Cross-references'), installed: 'none' },
            { resource: r('kjv', 'translation', 'King James Version'), installed: 'whole' },
        ]);
        expect(groups.map((g) => g.label)).toEqual(['Translations', 'Datasets']);
        expect(groups[0].items.map((i) => i.resource.id)).toEqual(['kjv', 'web']);
        expect(groups[1].items.map((i) => i.resource.id)).toEqual(['cross-references', 'naves']);
        expect(groups[0].items.map((i) => i.installed)).toEqual(['whole', 'none']);
        expect(groups[1].items[1].typeLabel).toBe('Topical index');
    });

    it('lists a resource held in parts of two versions once for each, under keys of their own', () => {
        const [{ items }] = creditGroups(['r1', 'r2'].map((version) => ({ resource: r('theographic', 'entities', 'Theographic', { version }), installed: 'part' as const })));
        expect(items.map((i) => i.resource.version)).toEqual(['r1', 'r2']);
        expect(new Set(items.map((i) => i.key)).size).toBe(2);
    });

    it('has a whole description built in for every dataset the app ships, for a device that stored none', () => {
        // Whole but for the version, which only a manifest knows
        expect(resources.every((r) => r.version === '' && isResourceDescriptor({ ...r, version: 'r1' }))).toBe(true);
        expect(Object.keys(resourceOf)).toEqual(expect.arrayContaining(['translation:kjv', 'strongs-index:kjv', 'cross-references', 'persons', 'commentary:catena-aurea']));
        expect(new Set(Object.values(resourceOf))).toEqual(new Set(resources.map((r) => r.id)));
        expect(resources.find((r) => r.id === 'web')?.license.name).toBe('CC BY 4.0');
    });

    it('omits an empty group', () => {
        expect(creditGroups(offered(r('kjv', 'translation', 'KJV'))).map((g) => g.label)).toEqual(['Translations']);
        expect(creditGroups([])).toEqual([]);
    });

    it('builds a byline from author and publisher', () => {
        const items = creditGroups(offered(
            r('a', 'dictionary', 'A', { author: 'M. G. Easton' }),
            r('b', 'topical-index', 'B', { author: 'O. J. Nave', publisher: 'CrossWire Bible Society' }),
            r('c', 'genealogy', 'C'),
        ))[0].items;
        expect(items.map((i) => i.byline)).toEqual(['by M. G. Easton', 'by O. J. Nave · CrossWire Bible Society', '']);
    });

    it('describes how a source was fixed: a pin, an accepted download, or nothing', () => {
        const base = { sourceId: 's', name: 'S', url: 'https://s', license: 'CC-BY-4.0', acquisition: { basis: 'licensed' as const, source: 'download', method: 'download', thirdPartyTranscriptionReused: false } };
        expect(sourceIdentity({ ...base, version: '3d15126fb1ef74867fc1434be1942e837932691f' })).toBe('Pinned at 3d15126');
        expect(sourceIdentity({ ...base, accepted: '2026-07-22', checksum: 'x' })).toBe('Accepted 2026-07-22');
        expect(sourceIdentity(base)).toBe('');
        expect(resourceTypeLabel('entities')).toBe('People, places and events');
    });
});
