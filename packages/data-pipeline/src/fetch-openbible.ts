/**
 * Download OpenBible Bible Geocoding Data (ancient.jsonl) from GitHub.
 *
 * Output: data/texts/openbible/ancient.jsonl
 *
 * Source: https://github.com/openbibleinfo/Bible-Geocoding-Data
 * License: CC BY 4.0 (see data/texts/openbible/license.txt after download)
 *
 * Run from repo root:
 *   cd packages/data-pipeline && npx tsx src/fetch-openbible.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './core/paths.js';
import { fetchWhole, saveDownload } from './core/download.js';
import { parsePinnedPlaces } from './importers/enrich-places.js';

const outputDir = path.join(dataDir, 'texts', 'openbible');

// Pinned 2026-07-03 for reproducible fetches.
// Bump: gh api repos/openbibleinfo/Bible-Geocoding-Data/commits --jq '.[0].sha'
// and PINNED_PLACES in importers/enrich-places.ts
const GEOCODING_COMMIT = '7eb18a5ee62f27b9b93bd6689ea272d76dd23b8f';

/** Pass --force to re-download files that are already present. */
const FORCE = process.argv.includes('--force');

const FILES: Array<{ url: string; dest: string; check?: (file: string) => void }> = [
    {
        url: `https://raw.githubusercontent.com/openbibleinfo/Bible-Geocoding-Data/${GEOCODING_COMMIT}/data/ancient.jsonl`,
        dest: 'ancient.jsonl',
        check: (file) => void parsePinnedPlaces(fs.readFileSync(file, 'utf-8')),
    },
    {
        url: `https://raw.githubusercontent.com/openbibleinfo/Bible-Geocoding-Data/${GEOCODING_COMMIT}/license.txt`,
        dest: 'license.txt',
    },
];

async function download(url: string, destPath: string, check?: (file: string) => void): Promise<void> {
    const file = path.basename(destPath);
    if (!FORCE && fs.existsSync(destPath)) {
        const kb = (fs.statSync(destPath).size / 1024).toFixed(0);
        console.log(`[fetch-openbible] Already exists: ${file} (${kb} KB) - skipping (--force to re-download)`);
        return;
    }

    console.log(`[fetch-openbible] Downloading: ${file} ...`);
    saveDownload(destPath, await fetchWhole(url), check);
    const kb = (fs.statSync(destPath).size / 1024).toFixed(0);
    console.log(`[fetch-openbible] Saved: ${file} (${kb} KB)`);
}

async function run(): Promise<void> {
    fs.mkdirSync(outputDir, { recursive: true });
    for (const { url, dest, check } of FILES) {
        await download(url, path.join(outputDir, dest), check);
    }
    console.log('[fetch-openbible] Done.');
}

run().catch(err => {
    console.error('[fetch-openbible] ERROR:', err.message);
    process.exit(1);
});
