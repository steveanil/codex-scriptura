/**
 * Downloads for the fetch scripts: a failed one leaves the file on disk as it
 * was (issue #598). The publishers of the checksummed sources keep no old
 * builds, so the accepted file may be the only copy there is.
 *
 * The files pinned to a commit have no check but the places: a 200 answer that
 * holds something else, or half the file without saying how long it is, still
 * replaces one of them. Checksums for them are step 3 of #598.
 */

import fs from 'node:fs';
import path from 'node:path';

/** The body of a 200 answer. A 204, a 206 and an empty 200 are `ok` to fetch(), and none of them is the file. */
export async function fetchWhole(url: string): Promise<Buffer> {
    const res = await fetch(url);
    if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${url}`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length === 0) throw new Error(`Empty answer for ${url}`);
    return body;
}

/** The same as text, without its byte-order mark: some sources have one, and the importers read them without (issue #579). */
export async function fetchWholeText(url: string): Promise<string> {
    return new TextDecoder().decode(await fetchWhole(url));
}

/** A name beside `dest` for this run alone: worktrees share one data folder, so two runs can save the same file at once. */
export const ownName = (dest: string, kind: 'part' | 'refused'): string => `${dest}.${process.pid}.${kind}`;

/** Remove what runs that are over left in `dir`: the names `left` finds a process id in, unless that process still runs. */
function clearLeftovers(dir: string, left: (name: string) => string | undefined): void {
    for (const name of fs.readdirSync(dir)) {
        const pid = left(name);
        if (pid && !isRunning(Number(pid))) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0); // sends nothing, only asks
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** Run `work` in a folder of this run's own in `parent`, and remove the folder after it. */
export async function inWorkFolder<T>(parent: string, work: (dir: string) => T | Promise<T>): Promise<T> {
    clearLeftovers(parent, (name) => /^unpack-(\d+)$/.exec(name)?.[1]);
    const dir = path.join(parent, `unpack-${process.pid}`);
    fs.rmSync(dir, { recursive: true, force: true }); // left by a killed run that had the same process id
    fs.mkdirSync(dir);
    try {
        return await work(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/** Give a complete download its name. `check` throws to refuse it; the download is then kept beside `dest` for review. */
export function putInPlace(partial: string, dest: string, check?: (file: string) => void): void {
    const refused = ownName(dest, 'refused');
    clearLeftovers(path.dirname(dest), (name) => (name.startsWith(`${path.basename(dest)}.`) ? /^\.(\d+)\.(?:part|refused)$/.exec(name.slice(path.basename(dest).length))?.[1] : undefined));
    try {
        check?.(partial);
    } catch (err) {
        fs.renameSync(partial, refused);
        throw new Error(`${err instanceof Error ? err.message : String(err)}\n  Not put in place: the download is ${refused}, and ${dest} was not touched.`);
    }
    fs.renameSync(partial, dest);
    fs.rmSync(refused, { force: true });
}

export function saveDownload(dest: string, data: Buffer | string, check?: (file: string) => void): void {
    const partial = ownName(dest, 'part');
    fs.writeFileSync(partial, data);
    putInPlace(partial, dest, check);
}
