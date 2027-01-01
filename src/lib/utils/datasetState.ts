import type { DatasetUiState } from '$lib/stores/datasetStatus.svelte';

const WORST_FIRST: DatasetUiState[] = ['failed', 'loading', 'absent', 'installed'];

/** The state of a feature that needs several datasets: one failed fails it, one still loading keeps it loading, all installed make it ready. */
export function worstState(states: DatasetUiState[]): DatasetUiState {
    return WORST_FIRST.find((s) => states.includes(s)) ?? 'installed';
}
