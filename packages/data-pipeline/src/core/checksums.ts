/**
 * SHA-256 verification for files fetched from unpinnable hosts (issue #30).
 *
 * Pinnable sources (GitHub/GitLab) are locked to commit SHAs in their fetch
 * scripts; eBible.org and a.openbible.info serve only the latest build, so
 * those downloads are verified against accepted checksums instead. A
 * mismatch is a report, never a silent update: the fetch fails loudly and
 * the checksum is only re-accepted deliberately, after reviewing what
 * changed upstream.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { SOURCE_CHECKSUMS, type AcceptedChecksum } from './source-checksums.js';

/**
 * Every file we consume from an unpinnable host, keyed by its path
 * relative to data/texts/. Single source of truth: the fetch scripts
 * verify these keys and update-source-checksums.ts regenerates them.
 */
export const UNPINNABLE_SOURCE_FILES = [
    'eng-web.usfx.xml',
    'eng-asv.usfx.xml',
    'eng-bsb.usfx.xml',
    'eng-ylt.usfx.xml',
    'eng-dby.usfx.xml',
    'openbible/cross_references.txt',
    'naves/Nave.zip',
    // Catena Aurea, 1841 Oxford scans (issue #85), one JP2 page-image bundle per scan part, each reviewed
    // (leaf count against the edition, leaf numbering, archive integrity) before its checksum was accepted;
    // the pipeline OCRs the bundles itself (ocr:catena)
    'catena/source/catenaaureacomme00thomuoft_jp2.zip',
    'catena/source/a6788682p201thomuoft_jp2.zip',
    'catena/source/catenaaureacomme01thomuoft_jp2.zip',
    'catena/source/catenaaureacomme02thomuoft_jp2.zip',
    'catena/source/a6788682p103thomuoft_jp2.zip',
    'catena/source/p2catenaaureacom03thomuoft_jp2.zip',
    'catena/source/catenaaureacomme04thomuoft_jp2.zip',
    'catena/source/a6788682p204thomuoft_jp2.zip',
] as const;

/** Hex-encoded SHA-256 of a string. */
export function sha256String(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

/** Hex-encoded SHA-256 of a file's contents, read a megabyte at a time: the scan bundles run to hundreds of megabytes. */
export function sha256File(filePath: string): string {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.allocUnsafe(1 << 20);
        for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) hash.update(buf.subarray(0, n));
    } finally {
        fs.closeSync(fd);
    }
    return hash.digest('hex');
}

/** The first `bytes` bytes of a file, or fewer when it is shorter. */
export function readHead(filePath: string, bytes: number): Buffer {
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.alloc(bytes);
        return buf.subarray(0, fs.readSync(fd, buf, 0, bytes, 0));
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Verify a fetched (or already-present) file against its accepted checksum.
 * Throws with remediation guidance on any mismatch or missing entry.
 */
export function verifyChecksum(
    key: string,
    filePath: string,
    checksums: Record<string, AcceptedChecksum> = SOURCE_CHECKSUMS
): void {
    const entry = checksums[key];
    const actual = sha256File(filePath);

    if (!entry) {
        throw new Error(
            `[checksums] No accepted checksum for "${key}" (actual: ${actual}).\n` +
            `  Review the file, then accept it: cd packages/data-pipeline && pnpm run checksums:update`
        );
    }

    if (actual !== entry.sha256) {
        throw new Error(
            `[checksums] "${key}" does not match the checksum accepted on ${entry.accepted}.\n` +
            `  expected ${entry.sha256}\n` +
            `  actual   ${actual}\n` +
            `  The upstream host publishes new builds in place, so this usually means a new\n` +
            `  upstream release (or a corrupted local file - re-fetch with --force to rule\n` +
            `  that out). Diff the content, re-run import + validation + golden tests, then\n` +
            `  accept it: cd packages/data-pipeline && pnpm run checksums:update`
        );
    }
}
