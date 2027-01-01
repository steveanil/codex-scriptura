/**
 * For tests: a publisher on this machine, and the fetch scripts run against it
 * as the pipeline runs them (issue #598). A script finds its data folder from
 * where it lies, so a copy in a temporary folder can only write there, and
 * every request it makes is sent to the local server.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const pkg = path.resolve(import.meta.dirname, '..', '..');

const TO_LOCAL_SERVER = `
const real = globalThis.fetch;
globalThis.fetch = (url, init) => real(process.env.PUBLISHER + new URL(url).pathname, init);
`;

export type Answer = (res: http.ServerResponse, file: string) => void;

export class LocalPublisher {
    readonly dataDir: string;
    private readonly server: http.Server;

    private constructor(private readonly root: string, public answer: Answer) {
        this.dataDir = path.join(root, 'data');
        this.server = http.createServer((req, res) => this.answer(res, path.basename(req.url!)));
    }

    static async open(answer: Answer): Promise<LocalPublisher> {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-publisher-'));
        const copy = path.join(root, 'packages', 'data-pipeline');
        fs.cpSync(path.join(pkg, 'src'), path.join(copy, 'src'), { recursive: true, filter: (f) => !f.endsWith('.test.ts') });
        for (const f of ['package.json', 'catena-ocr.manifest.json']) fs.copyFileSync(path.join(pkg, f), path.join(copy, f));
        fs.symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'));
        fs.writeFileSync(path.join(root, 'to-local-server.mjs'), TO_LOCAL_SERVER);
        const publisher = new LocalPublisher(root, answer);
        await new Promise<void>((done) => publisher.server.listen(0, '127.0.0.1', done));
        return publisher;
    }

    start(script: string, ...args: string[]): { child: ChildProcess; exit: Promise<{ code: number | null; output: string }> } {
        const child = spawn(
            process.execPath,
            ['--import', 'tsx', '--import', path.join(this.root, 'to-local-server.mjs'), path.join(this.root, 'packages/data-pipeline/src', script), ...args],
            { cwd: pkg, env: { ...process.env, PUBLISHER: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}` } },
        );
        let output = '';
        child.stdout.on('data', (d) => { output += d; });
        child.stderr.on('data', (d) => { output += d; });
        return { child, exit: new Promise((done) => child.on('close', (code) => done({ code, output }))) };
    }

    /** What lies in the data folder: path to contents. */
    files(): Record<string, Buffer> {
        if (!fs.existsSync(this.dataDir)) return {};
        const found = fs.readdirSync(this.dataDir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
        return Object.fromEntries(found.sort().map((f) => [path.relative(this.dataDir, f), fs.readFileSync(f)]));
    }

    put(file: string, contents: string | Buffer): void {
        const at = path.join(this.dataDir, file);
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.writeFileSync(at, contents);
    }

    close(): void {
        this.server.closeAllConnections();
        this.server.close();
        fs.rmSync(this.root, { recursive: true, force: true });
    }
}
