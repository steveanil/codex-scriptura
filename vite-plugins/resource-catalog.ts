import { fileURLToPath } from 'node:url';
import { runnerImport, type Plugin } from 'vite';
import type { ResourceDescriptor } from '@codex-scriptura/core';
import type { DatasetDefinition } from '../packages/data-pipeline/src/core/dataset-registry';
import type { RESOURCES, describeResource } from '../packages/data-pipeline/src/core/resource-registry';

/**
 * Serves `virtual:resource-catalog`: what the registries say of every
 * resource the app ships, and which resource each dataset belongs to. A
 * device that updated from v0.4.3 holds data without a description until
 * the new manifest has arrived and could be stored; Credits names its
 * sources from this until then (issue #634). It is a module of the app
 * bundle, so nothing has to be fetched for it, and it is built like the
 * manifest's own `resources`, except that no version is known here, so it is empty.
 */

const MODULE = 'virtual:resource-catalog';
const RESOLVED = `\0${MODULE}`;
const registry = (file: string) => fileURLToPath(new URL(`../packages/data-pipeline/src/core/${file}`, import.meta.url));
const RESOURCE_REGISTRY = registry('resource-registry.ts');
const DATASET_REGISTRY = registry('dataset-registry.ts');

export async function loadResources(): Promise<{ resources: ResourceDescriptor[]; resourceOf: Record<string, string>; dependencies: string[] }> {
    const described = await runnerImport<{ RESOURCES: typeof RESOURCES; describeResource: typeof describeResource }>(RESOURCE_REGISTRY);
    const datasets = await runnerImport<{ DATASETS: DatasetDefinition[] }>(DATASET_REGISTRY);
    return {
        resources: described.module.RESOURCES.map((def) => described.module.describeResource(def, '')),
        resourceOf: Object.fromEntries(datasets.module.DATASETS.map((d) => [d.id, d.resource])),
        dependencies: [...described.dependencies, ...datasets.dependencies],
    };
}

export function resourceCatalog(): Plugin {
    return {
        name: 'codex-resource-catalog',
        resolveId: (id) => (id === MODULE ? RESOLVED : undefined),
        async load(id) {
            if (id !== RESOLVED) return;
            const { dependencies, ...catalog } = await loadResources();
            for (const file of [RESOURCE_REGISTRY, DATASET_REGISTRY, ...dependencies]) this.addWatchFile(file);
            return Object.entries(catalog).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`).join('\n');
        },
    };
}
