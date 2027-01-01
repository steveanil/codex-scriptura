import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchWhole, fetchWholeText, inWorkFolder, ownName, saveDownload } from './download.js';

let answer: (res: http.ServerResponse) => void;
const server = http.createServer((_, res) => answer(res));
let url: string;
beforeAll(() => new Promise<void>((done) => server.listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`; done(); })));
afterAll(() => void server.close());

describe('fetchWhole', () => {
    it.each<[string, (res: http.ServerResponse) => void, RegExp]>([
        ['204', (res) => res.writeHead(204).end(), /HTTP 204/],
        ['206', (res) => res.writeHead(206, { 'content-range': 'bytes 0-3/8' }).end('half'), /HTTP 206/],
        ['an empty 200', (res) => res.end(), /Empty answer/],
        ['404', (res) => res.writeHead(404).end('Not Found'), /HTTP 404/],
        ['503', (res) => res.writeHead(503).end('busy'), /HTTP 503/],
        ['a dropped connection', (res) => { res.setHeader('content-length', 8); res.write('half', () => setTimeout(() => res.destroy(), 20)); }, /./],
    ])('refuses %s', async (_, how, why) => {
        answer = how;
        await expect(fetchWhole(url)).rejects.toThrow(why);
    });

    it('gives the bytes as they came, and as text without the byte-order mark', async () => {
        answer = (res) => res.end('\ufeffid,name\né');
        expect((await fetchWhole(url)).toString()).toBe('\ufeffid,name\né');
        expect(await fetchWholeText(url)).toBe('id,name\né');
    });
});

// No process has this number; the parent of the test run is still running
const OVER = 99_999_999, RUNNING = process.ppid;

describe('saveDownload', () => {
    let dir: string;
    let dest: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-download-')); dest = path.join(dir, 'a.txt'); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = () => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf-8')]));

    it('keeps the old file and sets a refused download beside it, until one passes', () => {
        saveDownload(dest, 'accepted');
        const mustBeAccepted = (file: string) => { if (fs.readFileSync(file, 'utf-8') !== 'accepted') throw new Error('not the accepted build'); };
        expect(() => saveDownload(dest, 'new build', mustBeAccepted)).toThrow(`not the accepted build\n  Not put in place: the download is ${ownName(dest, 'refused')}, and ${dest} was not touched.`);
        expect(files()).toEqual({ 'a.txt': 'accepted', [path.basename(ownName(dest, 'refused'))]: 'new build' });
        saveDownload(dest, 'accepted', mustBeAccepted);
        expect(files()).toEqual({ 'a.txt': 'accepted' });
    });

    // Worktrees share one data folder, so the same file can be fetched twice at once
    it('is not disturbed by another run that saves the same file meanwhile', () => {
        const other = `import { saveDownload } from ${JSON.stringify(path.join(import.meta.dirname, 'download.ts'))}; saveDownload(process.env.DEST, 'theirs');`;
        saveDownload(dest, 'ours', (file) => {
            const { status, stderr } = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', other], { cwd: path.resolve(import.meta.dirname, '..', '..'), encoding: 'utf-8', env: { ...process.env, DEST: dest } });
            expect([status, stderr]).toEqual([0, '']);
            expect(fs.readFileSync(dest, 'utf-8')).toBe('theirs');
            expect(fs.readFileSync(file, 'utf-8')).toBe('ours');
        });
        expect(files()).toEqual({ 'a.txt': 'ours' });
    });

    it('clears what a killed run left of that file, and nothing of a run still at work or of another file', () => {
        const left = ['a.txt.part', 'a.txt.refused', 'b.txt.part'].map((f) => f.replace(/(part|refused)$/, `${OVER}.$1`));
        const atWork = [`a.txt.${RUNNING}.part`, `a.txt.${RUNNING}.refused`];
        for (const f of [...left, ...atWork]) fs.writeFileSync(path.join(dir, f), 'half');
        saveDownload(dest, 'whole');
        expect(Object.keys(files())).toEqual(['a.txt', ...atWork, `b.txt.${OVER}.part`].sort());
    });
});

describe('inWorkFolder', () => {
    it('gives each run a folder of its own, gone when the work is done or fails, and clears one a killed run left', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-download-'));
        try {
            for (const pid of [OVER, RUNNING]) fs.mkdirSync(path.join(dir, `unpack-${pid}`));
            await inWorkFolder(dir, (work) => fs.writeFileSync(path.join(work, 'x_usfx.xml'), 'text'));
            await expect(inWorkFolder(dir, () => { throw new Error('no such file in the zip'); })).rejects.toThrow('no such file');
            expect(fs.readdirSync(dir)).toEqual([`unpack-${RUNNING}`]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
