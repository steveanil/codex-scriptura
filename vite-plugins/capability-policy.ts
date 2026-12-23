import { fileURLToPath } from 'node:url';
import { runnerImport, type Plugin } from 'vite';
import type { DatasetDefinition } from '../packages/data-pipeline/src/core/dataset-registry';

/**
 * Serves `virtual:capability-policy`: the ids of the translations the
 * dataset registry ships as `strongsWithdrawn` (issue #562). As a module of
 * the app bundle it is precached with the shell, so a withdrawal reaches a
 * device that cannot fetch the new manifest. The registry stays the only
 * list; when it cannot be read the build fails rather than ship no policy.
 */

const MODULE = 'virtual:capability-policy';
const RESOLVED = `\0${MODULE}`;
export const REGISTRY = fileURLToPath(new URL('../packages/data-pipeline/src/core/dataset-registry.ts', import.meta.url));

export async function loadPolicy(registry = REGISTRY): Promise<{ strongsWithdrawn: string[]; dependencies: string[] }> {
    const { module, dependencies } = await runnerImport<{ DATASETS?: DatasetDefinition[] }>(registry);
    const translations = (module.DATASETS ?? []).flatMap((d) => (d.translation ? [d.translation] : []));
    if (translations.length === 0) throw new Error(`${registry} lists no translations, so the capability policy cannot be built from it`);
    return { strongsWithdrawn: translations.filter((t) => t.strongsWithdrawn).map((t) => t.id), dependencies };
}

export function capabilityPolicy(): Plugin {
    return {
        name: 'codex-capability-policy',
        resolveId: (id) => (id === MODULE ? RESOLVED : undefined),
        async load(id) {
            if (id !== RESOLVED) return;
            const { strongsWithdrawn, dependencies } = await loadPolicy();
            for (const file of [REGISTRY, ...dependencies]) this.addWatchFile(file);
            return `export const strongsWithdrawn = ${JSON.stringify(strongsWithdrawn)};`;
        },
    };
}
