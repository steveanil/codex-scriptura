import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalPublisher, type Answer } from './core/local-publisher.js';
import { PINNED_PLACES } from './importers/enrich-places.js';

const place = (i: number) => JSON.stringify({ friendly_id: `Place ${i}`, note: 'é'.repeat(200), identifications: [{ resolutions: [{ lonlat: '35.2,31.9' }] }] });
const places = Array.from({ length: PINNED_PLACES }, (_, i) => place(i));
const BODIES: Record<string, Buffer> = {
    'ancient.jsonl': Buffer.from(places.join('\n')),
    'license.txt': Buffer.from('CC BY 4.0\n'),
};
const GEO = 'texts/openbible/ancient.jsonl';
const LICENSE = 'texts/openbible/license.txt';

let halfSent: () => void;
function half(res: http.ServerResponse, file: string, then?: () => void) {
    const body = BODIES[file];
    res.write(body.subarray(0, body.length / 2), () => {
        halfSent();
        if (then) setTimeout(then, 50);
    });
}
const whole: Answer = (res, file) => { res.setHeader('content-length', BODIES[file].length); res.end(BODIES[file]); };
const cutLengthGiven: Answer = (res, file) => { res.setHeader('content-length', BODIES[file].length); half(res, file, () => res.destroy()); };
const cutChunked: Answer = (res, file) => half(res, file, () => res.destroy());
const silent: Answer = (res, file) => { res.setHeader('content-length', BODIES[file].length); half(res, file); };
/** An answer to the request for the places; the licence is always given whole. */
const forPlaces = (answer: (res: http.ServerResponse) => void): Answer => (res, file) => (file === 'ancient.jsonl' ? answer(res) : whole(res, file));

let publisher: LocalPublisher;
beforeEach(async () => {
    halfSent = () => {};
    publisher = await LocalPublisher.open(whole);
});
afterEach(() => publisher.close());
const run = (...args: string[]) => publisher.start('fetch-openbible.ts', ...args).exit;

async function expectHealthyRunCompletes() {
    publisher.answer = whole;
    expect((await run()).code).toBe(0);
    expect(publisher.files()).toEqual({ [GEO]: BODIES['ancient.jsonl'], [LICENSE]: BODIES['license.txt'] });
}

describe('fetch:openbible', { timeout: 60_000 }, () => {
    it.each([['length given', cutLengthGiven], ['chunked', cutChunked]])('a connection cut, %s: fails, leaves no file, and the next run downloads it whole', async (_, answer) => {
        publisher.answer = answer;
        expect((await run()).code).toBe(1);
        expect(publisher.files()).toEqual({});
        await expectHealthyRunCompletes();
    });

    it('killed in the middle: leaves no file, and the next run downloads it whole', async () => {
        publisher.answer = silent;
        const sent = new Promise<void>((done) => { halfSent = done; });
        const { child, exit } = publisher.start('fetch-openbible.ts');
        await sent;
        await new Promise((r) => setTimeout(r, 300)); // time for the script to take in what was sent
        child.kill('SIGKILL');
        await exit;
        expect(publisher.files()).toEqual({});
        await expectHealthyRunCompletes();
    });

    it('a leftover .part is not taken for the file', async () => {
        publisher.put(`${GEO}.99999999.part`, 'half'); // no process has this number
        await expectHealthyRunCompletes();
    });

    it.each<[string, Answer]>([
        ['a dropped connection', cutLengthGiven],
        ['204', forPlaces((res) => void res.writeHead(204).end())],
        ['206 with half of it', forPlaces((res) => void res.writeHead(206, { 'content-range': 'bytes 0-9/20' }).end(places.slice(0, 600).join('\n')))],
        ['200 with nothing in it', forPlaces((res) => void res.end())],
        ['200 cut off at the end of a line', forPlaces((res) => void res.end(places.slice(0, 600).join('\n')))],
        ['200 with a line that is not a record', forPlaces((res) => void res.end([...places, '<html>'].join('\n')))],
        ['404', forPlaces((res) => void res.writeHead(404).end('404: Not Found'))],
        ['503', forPlaces((res) => void res.writeHead(503).end('busy'))],
    ])('--force answered with %s: fails and keeps the file that was there', async (_, answer) => {
        publisher.put(GEO, 'the good file');
        publisher.put(LICENSE, 'its licence');
        publisher.answer = answer;
        const { code } = await run('--force');
        const files = publisher.files();
        expect([code, files[GEO].toString()]).toEqual([1, 'the good file']);
    });

    it('--force answered with a whole file replaces the one that was there', async () => {
        publisher.put(GEO, 'the old file');
        publisher.put(LICENSE, 'its licence');
        expect((await run('--force')).code).toBe(0);
        expect(publisher.files()).toEqual({ [GEO]: BODIES['ancient.jsonl'], [LICENSE]: BODIES['license.txt'] });
    });
});
