/**
 * The translation catalog as the app may use it (issue #562).
 *
 * The records on the device are written from the deploy's manifest, so a
 * device that has not reached the new manifest, or could not write it,
 * still holds the flags of the data it installed. The policy built into the
 * app is therefore applied where the records are read. It only ever takes
 * capabilities away; what a translation can do still comes from its record.
 *
 * Read the catalog through this module, not `getTranslations()` directly.
 */
import { getInstalledTranslations, getTranslations } from '@codex-scriptura/db';
import type { Translation } from '@codex-scriptura/core';
import { strongsWithdrawn } from 'virtual:capability-policy';

export function withCapabilityPolicy(translation: Translation, withdrawn: readonly string[] = strongsWithdrawn): Translation {
    if (!withdrawn.includes(translation.id)) return translation;
    const { strongs: _strongs, aligned: _aligned, ...rest } = translation;
    return { ...rest, strongsWithdrawn: true };
}

/** Every catalogued translation, installed or not. */
export async function readCatalog(): Promise<Translation[]> {
    return (await getTranslations()).map((t) => withCapabilityPolicy(t));
}

/** The installed translations. */
export async function readInstalledTranslations(): Promise<Translation[]> {
    return (await getInstalledTranslations()).map((t) => withCapabilityPolicy(t));
}
