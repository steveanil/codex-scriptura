/**
 * Downloads for the fetch scripts: a file is replaced by a whole one that
 * passed its check, or it stays (issue #598). The publishers of the
 * checksummed sources keep no old builds, so the accepted file on disk may be
 * the only copy there is.
 */

import fs from 'node:fs';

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

/** Give a complete download its name. `check` throws to refuse it; the download is then kept beside `dest` for review. */
export function putInPlace(partial: string, dest: string, check?: (file: string) => void): void {
    const refused = `${dest}.refused`;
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
    const partial = `${dest}.part`;
    fs.writeFileSync(partial, data);
    putInPlace(partial, dest, check);
}
