import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// The script is run as the pipeline runs it, against a publisher that drops
// the connection (issue #598). It finds its data folder from where it lies, so
// a copy in a temporary folder can only write there, and every request it
// makes is sent to the local server.

const src = import.meta.dirname;
const BODIES: Record<string, Buffer> = {
    'ancient.jsonl': Buffer.from(Array.from({ length: 20_000 }, (_, i) => JSON.stringify({ friendly_id: `Place ${i}`, note: 'é' })).join('\n')),
    'license.txt': Buffer.from('CC BY 4.0\n'),
};

const TO_LOCAL_SERVER = `
import http from 'node:http';
import https from 'node:https';
const local = (url) => process.env.PUBLISHER + new URL(url).pathname;
const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(local(url), init);
https.get = (url, done) => http.get(local(url), done);
`;

/** How the publisher answers: the whole file, or half of it and then a closed or a silent connection. */
let publisher: 'whole' | 'cut, length given' | 'cut, chunked' | 'silent';
let halfSent: () => void;
const server = http.createServer((req, res) => {
    const body = BODIES[path.basename(req.url!)];
    if (publisher !== 'cut, chunked') res.setHeader('content-length', body.length);
    if (publisher === 'whole') return void res.end(body);
    res.write(body.subarray(0, body.length / 2), () => {
        halfSent();
        if (publisher !== 'silent') setTimeout(() => res.destroy(), 50);
    });
});

let root: string;
let outDir: string;
beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', done)));
afterAll(() => void server.close());
beforeEach(() => {
    halfSent = () => {};
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-openbible-test-'));
    outDir = path.join(root, 'data', 'texts', 'openbible');
    const pkg = path.join(root, 'packages', 'data-pipeline');
    fs.mkdirSync(path.join(pkg, 'src', 'core'), { recursive: true });
    for (const f of ['package.json', 'src/fetch-openbible.ts', 'src/core/paths.ts']) fs.copyFileSync(path.join(src, '..', f), path.join(pkg, f));
    fs.writeFileSync(path.join(root, 'to-local-server.mjs'), TO_LOCAL_SERVER);
});
afterEach(() => {
    server.closeAllConnections();
    fs.rmSync(root, { recursive: true, force: true });
});

function start(...args: string[]): { child: ChildProcess; exit: Promise<number | null> } {
    const child = spawn(
        process.execPath,
        ['--import', 'tsx', '--import', path.join(root, 'to-local-server.mjs'), path.join(root, 'packages/data-pipeline/src/fetch-openbible.ts'), ...args],
        { cwd: path.join(src, '..'), stdio: 'ignore', env: { ...process.env, PUBLISHER: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } },
    );
    return { child, exit: new Promise((done) => child.on('exit', done)) };
}
const files = () => (fs.existsSync(outDir) ? fs.readdirSync(outDir).sort() : []);
const isWhole = (file: string) => fs.readFileSync(path.join(outDir, file)).equals(BODIES[file]);

async function expectHealthyRunCompletes() {
    publisher = 'whole';
    expect(await start().exit).toBe(0);
    expect(files()).toEqual(['ancient.jsonl', 'license.txt']);
    expect([isWhole('ancient.jsonl'), isWhole('license.txt')]).toEqual([true, true]);
}

describe('fetch:openbible', { timeout: 60_000 }, () => {
    it.each(['cut, length given', 'cut, chunked'] as const)('a connection %s: fails, leaves no file, and the next run downloads it whole', async (how) => {
        publisher = how;
        expect(await start().exit).toBe(1);
        expect(files()).toEqual([]);
        await expectHealthyRunCompletes();
    });

    it('killed in the middle: leaves no file, and the next run downloads it whole', async () => {
        publisher = 'silent';
        const half = new Promise<void>((done) => { halfSent = done; });
        const { child, exit } = start();
        await half;
        await new Promise((r) => setTimeout(r, 300)); // time for the script to take in what was sent
        child.kill('SIGKILL');
        await exit;
        expect(files()).toEqual([]);
        await expectHealthyRunCompletes();
    });

    it('a leftover .part is not taken for the file', async () => {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'ancient.jsonl.part'), 'half');
        await expectHealthyRunCompletes();
    });

    it('--force with a dropped connection keeps the file that was there', async () => {
        await expectHealthyRunCompletes();
        publisher = 'cut, length given';
        expect(await start('--force').exit).toBe(1);
        expect(files()).toEqual(['ancient.jsonl', 'license.txt']);
        expect(isWhole('ancient.jsonl')).toBe(true);
    });
});
