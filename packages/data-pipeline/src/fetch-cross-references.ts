/**
 * Downloads the OpenBible cross-references dataset.
 *
 * Source: https://www.openbible.info/labs/cross-references/
 * License: CC BY 4.0
 *
 * The dataset contains ~340,000 cross-references derived primarily from
 * the Treasury of Scripture Knowledge (public domain), supplemented with
 * community votes from OpenBible.info.
 *
 * Downloads to:
 *   data/texts/openbible/cross_references.txt
 *
 * If this script fails, download manually:
 *   curl -L -o data/texts/openbible/cross-references.zip \
 *     https://a.openbible.info/data/cross-references.zip
 *   unzip data/texts/openbible/cross-references.zip -d data/texts/openbible/
 *
 * Run from repo root:
 *   cd packages/data-pipeline && pnpm run fetch:crossrefs
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { dataDir } from './core/paths.js';
import { verifyChecksum } from './core/checksums.js';
import { fetchWhole, putInPlace } from './core/download.js';

// a.openbible.info serves only the latest build - no commit pinning possible.
// The import-runs audit records when it was consumed.
const ZIP_URL = 'https://a.openbible.info/data/cross-references.zip';
const outDir = path.join(dataDir, 'texts', 'openbible');
const zipPath = path.join(outDir, 'cross-references.zip');
const txtPath = path.join(outDir, 'cross_references.txt');

/** Pass --force to re-download files that are already present. */
const FORCE = process.argv.includes('--force');

async function main(): Promise<void> {
    fs.mkdirSync(outDir, { recursive: true });

    // Skip if already extracted. Verify even when skipping - catches local
    // corruption and files fetched before their checksum was accepted.
    if (!FORCE && fs.existsSync(txtPath)) {
        verifyChecksum('openbible/cross_references.txt', txtPath);
        const lines = fs.readFileSync(txtPath, 'utf-8').split('\n').length;
        console.log(`[fetch-crossrefs] Already present: cross_references.txt (${lines} lines) - skipping`);
        return;
    }

    // The accepted sum is that of the text, so the zip is unpacked aside and
    // neither file is replaced before the text has passed it.
    const work = fs.mkdtempSync(path.join(outDir, 'unpack-'));
    try {
        let zip = zipPath;
        if (FORCE || !fs.existsSync(zipPath)) {
            console.log('[fetch-crossrefs] Downloading cross-references.zip ...');
            zip = path.join(work, 'cross-references.zip');
            fs.writeFileSync(zip, await fetchWhole(ZIP_URL));
        }

        console.log('[fetch-crossrefs] Extracting ...');
        execSync(`unzip -o "${zip}" -d "${work}"`, { stdio: 'pipe' });

        const extracted = path.join(work, 'cross_references.txt');
        if (!fs.existsSync(extracted)) {
            throw new Error(
                `Expected cross_references.txt after extraction but file not found.\n` +
                `Check the zip contents and update the extraction path.`
            );
        }

        // a.openbible.info serves only the latest build (no pin possible) -
        // refuse silent upstream changes (issue #30).
        putInPlace(extracted, txtPath, (file) => verifyChecksum('openbible/cross_references.txt', file));
        if (zip !== zipPath) fs.renameSync(zip, zipPath);
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }

    const lines = fs.readFileSync(txtPath, 'utf-8').split('\n').length;
    console.log(`[fetch-crossrefs] Extracted: cross_references.txt (${lines} lines)`);
    console.log('[fetch-crossrefs] Done.');
}

main();
