// Stands in for `$lib/stores/datasetStatus.svelte` in component tests that
// change a dataset's state while the component is mounted. Every dataset
// is installed unless a test sets it otherwise.
import type { DatasetUiState } from '$lib/stores/datasetStatus.svelte';

const states = $state<Record<string, DatasetUiState>>({});

export function setDatasetState(id: string, state: DatasetUiState): void { states[id] = state; }
export function resetDatasetStates(): void { for (const id of Object.keys(states)) delete states[id]; }

export const datasetStatus = {
    state: (id: string): DatasetUiState => states[id] ?? 'installed',
    isInstalled: (id: string) => (states[id] ?? 'installed') === 'installed',
    copyOf: (id: string) => ((states[id] ?? 'installed') === 'installed' ? 'v1' : undefined),
    failed: {} as Record<string, string>,
};
