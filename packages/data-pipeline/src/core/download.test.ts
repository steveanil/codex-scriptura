import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchWhole, fetchWholeText, saveDownload } from './download.js';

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

describe('saveDownload', () => {
    let dir: string;
    let dest: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-download-')); dest = path.join(dir, 'a.txt'); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = () => Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf-8')]));

    it('keeps the old file and sets a refused download beside it, until one passes', () => {
        saveDownload(dest, 'accepted');
        const mustBeAccepted = (file: string) => { if (fs.readFileSync(file, 'utf-8') !== 'accepted') throw new Error('not the accepted build'); };
        expect(() => saveDownload(dest, 'new build', mustBeAccepted)).toThrow(`not the accepted build\n  Not put in place: the download is ${dest}.refused, and ${dest} was not touched.`);
        expect(files()).toEqual({ 'a.txt': 'accepted', 'a.txt.refused': 'new build' });
        saveDownload(dest, 'accepted', mustBeAccepted);
        expect(files()).toEqual({ 'a.txt': 'accepted' });
    });
});
