import type { DatasetUiState } from '$lib/stores/datasetStatus.svelte';

/** The datasets a chapter's people, places and events come from. */
export const ENTITY_DATASETS = ['persons', 'places', 'events'];

/** How the newest read of a chapter's people, places and events went. */
export type EntityRead = 'reading' | 'done' | 'failed';

export type ChapterEntities = {
    /** How many the chapter names. Null while that is not known; 0 is an answer. */
    count: number | null;
    /** The same as a sentence, without its full stop. */
    says: string;
    /** The read failed, so asking again may help. */
    failed?: boolean;
};

const NOT_INSTALLED: Record<Exclude<DatasetUiState, 'installed'>, string> = {
    loading: 'People, places and events are still being installed',
    failed: 'People, places and events could not be installed',
    absent: 'This library does not include people, places and events',
};

/**
 * What the reader can say of a chapter's people, places and events. That none
 * are recorded is said only when all three datasets are installed and were
 * read, without a failure, for the text on screen.
 */
export function chapterEntities({ datasets, read, found, loading, verses }: {
    /** The worst state of the three datasets. */
    datasets: DatasetUiState;
    read: EntityRead;
    /** How many the last read that succeeded found. */
    found: number;
    /** The pane is on its way to another chapter. */
    loading: boolean;
    /** How many verses are on screen. */
    verses: number;
}): ChapterEntities {
    if (datasets !== 'installed') return { count: null, says: NOT_INSTALLED[datasets] };
    if (!loading && verses === 0) return { count: 0, says: 'No text is on screen for this chapter' };
    if (read === 'failed') return { count: null, says: 'The people, places and events of this chapter could not be read', failed: true };
    // What an earlier read found is not the answer yet: the last of the datasets may only just have landed
    if (read === 'reading') return { count: null, says: 'Reading the people, places and events of this chapter' };
    if (found > 0) return { count: found, says: `${found} people, places and events in this chapter` };
    if (loading) return { count: null, says: 'Reading the people, places and events of this chapter' };
    return { count: 0, says: 'No people, places or events recorded for this chapter' };
}
