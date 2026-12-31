/**
 * Client view of the deploy's dataset manifest (issue #311).
 *
 * The pipeline writes /data/manifest.json describing every dataset it
 * published: identity (id, version, content hash), record count, the files
 * to fetch, and for translations the catalog record. Seeding reads the
 * translation list and file layout from here instead of hard-coding them.
 */

import type { DatasetManifest, DatasetManifestEntry, ProvenanceSource, ResourceDescriptor, TranslationMeta } from '@codex-scriptura/core';
import { DATASET_MANIFEST_FORMAT, RESOURCE_TYPES, REUSE_BASES } from '@codex-scriptura/core';

export const DATA_BASE_URL = '/data';
export const MANIFEST_FILE = 'manifest.json';

/** A translation as the manifest describes it, plus the dataset entry that holds its verses and the resource it belongs to. */
export type TranslationCatalogEntry = TranslationMeta & { datasetId: string; resourceId: string };

/**
 * How long a download may be silent before it is given up (issue #596).
 * There is no limit on the whole: a slow line may need minutes for one
 * file. 30 s of nothing outlasts a few lost packets and their retries.
 */
export const SILENCE_LIMIT_MS = 30_000;

/** A timer this much too late was held up with the whole page: asleep, frozen or busy. In a hidden tab one is up to a second late as a matter of course. */
const HELD_UP_MS = 3000;

export class SilentDownloadError extends Error {
    constructor(file: string) {
        super(`${file}: nothing arrived for ${SILENCE_LIMIT_MS / 1000} seconds`);
        this.name = 'SilentDownloadError';
    }
}

/** A file that arrived whole and is not the one it was asked to be. */
export class WrongFileError extends Error {
    constructor(file: string) {
        super(`${file} is not the file the manifest describes`);
        this.name = 'WrongFileError';
    }
}

/**
 * Whether these bytes have this SHA-256. A page served without https has no
 * `crypto.subtle`; there every file passes, as it does without a hash.
 */
async function hasHash(bytes: Uint8Array<ArrayBuffer>, sha256: string): Promise<boolean> {
    if (!globalThis.crypto?.subtle) return true;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === sha256;
}

/**
 * Fetch a data file and read it to the end, for as long as it keeps coming.
 * Rejects when the headers or the next bytes stay away too long, and with
 * its reason when `cancel` aborts; the request is dropped in both cases.
 */
async function downloadAsset(file: string, fetchFn: typeof fetch, cancel?: AbortSignal): Promise<{ status: number; ok: boolean; bytes: Uint8Array<ArrayBuffer> }> {
    cancel?.throwIfAborted();
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let giveUp!: (reason: unknown) => void;
    const givenUp = new Promise<never>((_, reject) => { giveUp = reject; });
    // Judged by the clock, because a timer can stand still while the computer sleeps. A page that was held up
    // starts the full limit again: its connection may need a moment to come back as well
    const wait = (ms: number, then: () => void) => {
        clearTimeout(timer);
        const due = Date.now() + ms;
        timer = setTimeout(() => (Date.now() - due > HELD_UP_MS ? heard() : then()), ms);
    };
    // The last second is a timer of its own. After a shorter pause, the timers that are due run before the
    // bytes that were waiting are read, and those still count
    const heard = () => wait(SILENCE_LIMIT_MS - 1000, () => wait(1000, () => giveUp(new SilentDownloadError(file))));
    const onCancel = () => giveUp(cancel?.reason);
    cancel?.addEventListener('abort', onCancel);

    async function read() {
        const res = await fetchFn(`${DATA_BASE_URL}/${file}`, { signal: request.signal });
        const chunks: Uint8Array[] = [];
        const body = res.ok ? res.body?.getReader() : undefined;
        for (;;) {
            heard();
            const next = await body?.read();
            if (!next || next.done) break;
            chunks.push(next.value);
        }
        const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, at);
            at += chunk.length;
        }
        return { status: res.status, ok: res.ok, bytes };
    }

    heard();
    try {
        return await Promise.race([read(), givenUp]);
    } finally {
        clearTimeout(timer);
        cancel?.removeEventListener('abort', onCancel);
        request.abort();
    }
}

/** A data file as text, or null when the server does not have it. The bytes are let go here, before the text is parsed. */
async function downloadText(file: string, fetchFn: typeof fetch, cancel?: AbortSignal, sha256?: string): Promise<string | null> {
    const { status, ok, bytes } = await downloadAsset(file, fetchFn, cancel);
    if (!ok) {
        console.warn(`[seed] Data file not found: ${file} (HTTP ${status}) - skipping`);
        return null;
    }
    if (sha256 && !(await hasHash(bytes, sha256))) throw new WrongFileError(file);
    return new TextDecoder().decode(bytes);
}

/**
 * Fetch a JSON data asset, tolerating broken deployments.
 *
 * Returns null (with a console warning) when the file is missing, the fetch
 * fails, or the body isn't valid JSON. The parse check matters because SPA
 * hosts serve index.html with HTTP 200 for unknown paths - `res.ok` alone
 * cannot detect a missing data file there. Throws when the download went
 * silent or was cancelled, or when its bytes do not have the SHA-256 given,
 * so that the caller can say so.
 */
export async function fetchJsonAsset<T>(file: string, fetchFn: typeof fetch = fetch, cancel?: AbortSignal, sha256?: string): Promise<T | null> {
    try {
        const text = await downloadText(file, fetchFn, cancel, sha256);
        if (text === null) return null;
        try {
            return JSON.parse(text) as T;
        } catch {
            console.warn(`[seed] Data file ${file} is not valid JSON (SPA fallback page?) - skipping`);
            return null;
        }
    } catch (err) {
        if (err instanceof SilentDownloadError || err instanceof WrongFileError || cancel?.aborted) throw err;
        console.warn(`[seed] Failed to fetch ${file}:`, err);
        return null;
    }
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * Boundary guard for the manifest. Identity is id + version + contentHash
 * (#310 stores exactly that as the installed identity), so an entry that
 * cannot carry a full identity is rejected rather than half-trusted.
 */
export function isDatasetManifestEntry(value: unknown): value is DatasetManifestEntry {
    const d = value as Partial<DatasetManifestEntry> | null;
    if (!d || typeof d !== 'object') return false;
    if (!nonEmptyString(d.id) || !nonEmptyString(d.version)) return false;
    if (typeof d.contentHash !== 'string' || !SHA256_HEX.test(d.contentHash)) return false;
    if (!Number.isInteger(d.recordCount) || (d.recordCount as number) < 0) return false;
    if (d.bytes !== undefined && (!Number.isInteger(d.bytes) || (d.bytes as number) < 0)) return false;
    if (!Array.isArray(d.files) || d.files.length === 0 || !d.files.every(nonEmptyString)) return false;
    if (d.fileHashes !== undefined && !(Array.isArray(d.fileHashes) && d.fileHashes.length === d.files.length && d.fileHashes.every((h) => typeof h === 'string' && SHA256_HEX.test(h)))) return false;
    // A text without verses would be installed over a good one, and match its own manifest while doing it (issue #441)
    if (d.translation !== undefined && (!nonEmptyString((d.translation as Partial<TranslationMeta>)?.id) || d.recordCount === 0)) return false;
    if (d.derivedFrom !== undefined && (!nonEmptyString(d.derivedFrom?.id) || typeof d.derivedFrom.contentHash !== 'string' || !SHA256_HEX.test(d.derivedFrom.contentHash))) return false;
    if (!nonEmptyString(d.resourceId)) return false;
    if (d.contentFormat !== undefined && !nonEmptyString(d.contentFormat)) return false;
    return true;
}

const isProvenanceSource = (value: unknown): value is ProvenanceSource => {
    const p = value as Partial<ProvenanceSource> | null;
    if (!p || typeof p !== 'object') return false;
    if (!nonEmptyString(p.sourceId) || !nonEmptyString(p.name) || !nonEmptyString(p.url) || !nonEmptyString(p.license)) return false;
    if (p.attribution !== undefined && !nonEmptyString(p.attribution)) return false;
    if (p.licenseNotice !== undefined && !nonEmptyString(p.licenseNotice)) return false;
    const a = p.acquisition;
    if (!a || typeof a !== 'object') return false;
    if (!(REUSE_BASES as readonly string[]).includes(a.basis as string) || !nonEmptyString(a.source) || !nonEmptyString(a.method)) return false;
    if (typeof a.thirdPartyTranscriptionReused !== 'boolean') return false;
    if (a.basis === 'permission' && !nonEmptyString(a.permissionRecord)) return false;
    return true;
};

const isResourceType = (value: unknown): value is ResourceDescriptor['type'] =>
    typeof value === 'string' && (RESOURCE_TYPES as readonly string[]).includes(value);

/**
 * A descriptor is trusted only whole: the credits screen shows its license
 * and provenance as fact, so one without them is rejected rather than
 * displayed with blanks.
 */
export function isResourceDescriptor(value: unknown): value is ResourceDescriptor {
    const r = value as Partial<ResourceDescriptor> | null;
    if (!r || typeof r !== 'object') return false;
    if (!nonEmptyString(r.id) || !isResourceType(r.type) || !nonEmptyString(r.title) || !nonEmptyString(r.version)) return false;
    if (!r.license || typeof r.license !== 'object' || !nonEmptyString(r.license.spdx) || !nonEmptyString(r.license.name)) return false;
    if (!Array.isArray(r.provenance) || r.provenance.length === 0 || !r.provenance.every(isProvenanceSource)) return false;
    return true;
}

/** Format 2 (issue #51): descriptors present and complete, and every dataset's resource among them. */
export function isDatasetManifest(value: unknown): value is DatasetManifest {
    const m = value as Partial<DatasetManifest> | null;
    if (!m || typeof m !== 'object' || m.format !== DATASET_MANIFEST_FORMAT) return false;
    if (!Array.isArray(m.resources) || !m.resources.every(isResourceDescriptor)) return false;
    if (!Array.isArray(m.datasets) || !m.datasets.every(isDatasetManifestEntry)) return false;
    const resources = new Set(m.resources.map((r) => r.id));
    return m.datasets.every((d) => resources.has(d.resourceId));
}

let atHand: DatasetManifest | null = null;
let asking: Promise<DatasetManifest | null> | null = null;

/**
 * The deploy's manifest, fetched once and then kept. Null when it cannot be
 * had: no connection, one that went silent, a login page in its place, or a
 * broken deployment. That answer is not kept, so whoever asks next tries again.
 */
export async function getDataManifest(fetchFn: typeof fetch = fetch): Promise<DatasetManifest | null> {
    return asking ?? atHand ?? refreshDataManifest(fetchFn);
}

/**
 * Ask for the manifest again, for whatever tries something a second time: a
 * deploy may have renamed the files since the one at hand was read, and a
 * retry that goes by the old names cannot succeed. When no new one can be
 * had the one at hand still stands. One request serves all who ask meanwhile.
 */
export function refreshDataManifest(fetchFn: typeof fetch = fetch): Promise<DatasetManifest | null> {
    if (asking) return asking;
    const asked = readManifest(fetchFn).then((m) => {
        if (asking !== asked) return m;
        asking = null;
        atHand = m ?? atHand;
        return atHand;
    });
    asking = asked;
    return asked;
}

async function readManifest(fetchFn: typeof fetch): Promise<DatasetManifest | null> {
    const m = await fetchJsonAsset<unknown>(MANIFEST_FILE, fetchFn).catch((err) => {
        console.warn('[seed]', err);
        return null;
    });
    if (m === null) return null;
    if (!isDatasetManifest(m)) {
        console.warn('[seed] manifest.json has an unexpected shape - ignoring it');
        return null;
    }
    return m;
}

/** Forget the manifest, as a new page load does (tests). */
export function resetDataManifest(): void {
    atHand = null;
    asking = null;
}

export function findDataset(manifest: DatasetManifest | null, id: string): DatasetManifestEntry | undefined {
    return manifest?.datasets.find((d) => d.id === id);
}

/** A commentary dataset as the manifest describes it: its entry and the resource whose content it is. */
export type CommentaryCatalogEntry = { entry: DatasetManifestEntry; resource: ResourceDescriptor };

/** Every dataset whose resource is a commentary (issue #83), in manifest order. */
export function commentaryCatalog(manifest: DatasetManifest | null): CommentaryCatalogEntry[] {
    if (!manifest) return [];
    const resources = new Map(manifest.resources.map((r) => [r.id, r]));
    return manifest.datasets.flatMap((entry) => {
        const resource = resources.get(entry.resourceId);
        return resource?.type === 'commentary' ? [{ entry, resource }] : [];
    });
}

/** The translation catalog, in manifest order. Empty when there is no manifest. */
export function translationCatalog(manifest: DatasetManifest | null): TranslationCatalogEntry[] {
    if (!manifest) return [];
    return manifest.datasets.flatMap((d) => (d.translation ? [{ ...d.translation, datasetId: d.id, resourceId: d.resourceId }] : []));
}
