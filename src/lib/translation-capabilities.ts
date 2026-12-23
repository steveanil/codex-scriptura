/**
 * The translation catalog as the app may use it (issues #562, #576).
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
import type { StrongsTagging, Translation } from '@codex-scriptura/core';
import { strongsTagging, strongsWithdrawn } from 'virtual:capability-policy';

/** From the tagging that supports the most to the one that supports the least. */
const TAGGINGS: readonly StrongsTagging[] = ['word', 'word-type', 'verse'];

/**
 * How a record's numbers were assigned: the more limited of what the app
 * and the record say. A tagged translation that neither describes (a newer
 * deploy's, seen by an older app) is not assumed to be tagged per word.
 */
function taggingOf(translation: Translation, policy: Readonly<Record<string, StrongsTagging>>): StrongsTagging {
    const said = [policy[translation.id], translation.strongsTagging].map((t) => (t ? TAGGINGS.indexOf(t) : -1)).filter((i) => i >= 0);
    if (said.length === 0) return translation.aligned ? 'word-type' : 'verse';
    return TAGGINGS[Math.max(...said)];
}

export function withCapabilityPolicy(
    translation: Translation,
    withdrawn: readonly string[] = strongsWithdrawn,
    tagging: Readonly<Record<string, StrongsTagging>> = strongsTagging,
): Translation {
    if (withdrawn.includes(translation.id)) {
        const { strongs: _strongs, aligned: _aligned, strongsTagging: _tagging, ...rest } = translation;
        return { ...rest, strongsWithdrawn: true };
    }
    if (!translation.strongs) return translation;
    const limit = taggingOf(translation, tagging);
    return limit === 'word' || limit === translation.strongsTagging ? translation : { ...translation, strongsTagging: limit };
}

/** Every catalogued translation, installed or not. */
export async function readCatalog(): Promise<Translation[]> {
    return (await getTranslations()).map((t) => withCapabilityPolicy(t));
}

/** The installed translations. */
export async function readInstalledTranslations(): Promise<Translation[]> {
    return (await getInstalledTranslations()).map((t) => withCapabilityPolicy(t));
}
