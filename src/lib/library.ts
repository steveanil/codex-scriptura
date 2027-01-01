/**
 * The Library (Settings): every corpus the app can download, grouped by
 * kind. Translations come from the catalog table; the other kinds are on
 * the roadmap and show as empty categories that say when they arrive, so
 * the section's shape is set before the milestones fill them.
 */
import { countsOccurrences } from '@codex-scriptura/core';
import type { ResourceDescriptor, Translation } from '@codex-scriptura/core';
import { MILESTONES } from './roadmap';

export type CorpusKind = 'translation' | 'manuscript' | 'lexicon' | 'fathers';

export type LibraryCategory = {
    kind: CorpusKind;
    label: string;
    /** Milestone that fills the category; absent once it has content. */
    plannedIn?: string;
    /** What the category will hold, for the empty state. */
    blurb: string;
};

export const LIBRARY_CATEGORIES: LibraryCategory[] = [
    { kind: 'translation', label: 'Translations', blurb: 'Bible texts; the reader and search work on what is installed.' },
    { kind: 'manuscript', label: 'Manuscripts', plannedIn: MILESTONES.manuscripts, blurb: 'Transcriptions of Sinaiticus, Vaticanus and the papyri, verse-aligned.' },
    { kind: 'lexicon', label: 'Lexicons', plannedIn: MILESTONES.manuscripts, blurb: 'BDB and Abbott-Smith, feeding Word Study.' },
    { kind: 'fathers', label: 'Church Fathers', plannedIn: MILESTONES.resources, blurb: 'Patristic commentary keyed to the verses it discusses.' },
];

export type LibraryItem = {
    id: string;
    kind: CorpusKind;
    title: string;
    /** "Strong's, word-aligned · Public Domain" style metadata line, already joined. */
    meta: string;
    verseCount: number;
    installed: boolean;
    translation: Translation;
};

export type LibraryFilter = 'all' | CorpusKind | 'installed';

function taggingNote(t: Translation): string {
    if (t.aligned && t.strongsTagging === 'word-type') return "Strong's by verse, word-aligned for most main words";
    if (t.strongs && !countsOccurrences(t.strongsTagging)) return "Strong's by verse";
    if (t.aligned) return "Strong's, word-aligned";
    if (t.strongs) return "Strong's";
    if (t.strongsWithdrawn) return "Strong's numbers withdrawn as unreliable";
    return '';
}

/**
 * The license shown is the resource descriptor's (issue #51) when the
 * profile holds one; the catalog record's copy covers a profile whose
 * descriptors have not synced yet.
 */
export function libraryItems(catalog: Translation[], installed: Set<string>, resources: Map<string, ResourceDescriptor> = new Map()): LibraryItem[] {
    return catalog.map((t) => ({
        id: t.id,
        kind: 'translation',
        // The record of a removed text may still be that of the older copy
        title: `${t.abbreviation} - ${(!installed.has(t.id) && t.resourceId && resources.get(t.resourceId)?.title) || t.name}`,
        meta: ['Translation', t.coverage, taggingNote(t), t.id === 'WEB' ? 'red letter' : '', (t.resourceId && resources.get(t.resourceId)?.license.name) || t.license].filter(Boolean).join(' · '),
        verseCount: t.verseCount,
        installed: installed.has(t.id),
        translation: t,
    }));
}

export function filterItems(items: LibraryItem[], filter: LibraryFilter): LibraryItem[] {
    if (filter === 'all') return items;
    if (filter === 'installed') return items.filter((i) => i.installed);
    return items.filter((i) => i.kind === filter);
}

export function countFor(items: LibraryItem[], filter: LibraryFilter): number {
    return filterItems(items, filter).length;
}
