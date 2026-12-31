import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it, expect } from 'vitest';
import { LocalPublisher, type Answer } from './core/local-publisher.js';
import { SOURCE_CHECKSUMS } from './core/source-checksums.js';

const { scripts } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf-8')) as { scripts: Record<string, string> };

/** A zip with the file each of the zipped sources is read for, holding "another build". */
const ANOTHER_BUILD = Buffer.from(
    'UEsDBBQAAAAAAAAAIVzC8ZVZDQAAAA0AAAAKAAAAeF91c2Z4LnhtbGFub3RoZXIgYnVpbGRQSwMEFAAAAAAAAAAhXMLxlVkNAAAADQAAABQAAABjcm9zc19yZWZlcmVuY2VzLnR4dGFub3RoZXIgYnVpbGRQSwMEFAAAAAAAAAAhXMLxlVkNAAAADQAAACEAAABtb2R1bGVzL2xleGRpY3QvemxkL25hdmUvZGljdC56ZHRhbm90aGVyIGJ1aWxkUEsBAhQDFAAAAAAAAAAhXMLxlVkNAAAADQAAAAoAAAAAAAAAAAAAAIABAAAAAHhfdXNmeC54bWxQSwECFAMUAAAAAAAAACFcwvGVWQ0AAAANAAAAFAAAAAAAAAAAAAAAgAE1AAAAY3Jvc3NfcmVmZXJlbmNlcy50eHRQSwECFAMUAAAAAAAAACFcwvGVWQ0AAAANAAAAIQAAAAAAAAAAAAAAgAF0AAAAbW9kdWxlcy9sZXhkaWN0L3psZC9uYXZlL2RpY3QuemR0UEsFBgAAAAADAAMAyQAAAMAAAAAAAA==',
    'base64',
);
/** The Internet Archive names its file server first; only the files themselves are answered badly. */
const archiveServer = JSON.stringify({ server: 'archive.example', dir: '/scans' });
const files = (answer: Answer): Answer => (res, file) => (path.extname(file) ? answer(res, file) : void res.end(archiveServer));
const partOfIt = files((res) => void res.writeHead(206, { 'content-range': 'bytes 0-3/8' }).end('half'));
const anotherBuild = files((res, file) => void res.end(file.endsWith('.zip') ? ANOTHER_BUILD : 'another build'));

describe('a download that is not the whole, accepted file', { timeout: 60_000 }, () => {
    let publisher: LocalPublisher;
    afterEach(() => publisher.close());

    const scriptFiles = Object.entries(scripts).flatMap(([name, command]) => {
        const file = /^tsx src\/(fetch-[\w-]+\.ts)$/.exec(command)?.[1];
        return name.startsWith('fetch:') && file ? [[name, file]] : [];
    });

    it.each(scriptFiles)('%s puts nothing in place when it is given a part (206)', async (_, file) => {
        publisher = await LocalPublisher.open(partOfIt);
        const { code } = await publisher.start(file).exit;
        expect([code, Object.keys(publisher.files())]).toEqual([1, []]);
    });

    // The publisher no longer serves the accepted build, so what is on disk may be the only copy (issue #579)
    it.each([
        ['fetch-texts.ts', /^texts\/eng-/],
        ['fetch-cross-references.ts', /^texts\/openbible\//],
        ['fetch-naves.ts', /^texts\/naves\//],
        ['fetch-catena.ts', /^texts\/catena\//],
    ])('%s --force keeps the accepted file when the publisher has another build, and says where that one is', async (file, own) => {
        publisher = await LocalPublisher.open(anotherBuild);
        const accepted = [...Object.keys(SOURCE_CHECKSUMS), 'openbible/cross-references.zip'].map((key) => `texts/${key}`).filter((key) => own.test(key));
        for (const key of accepted) publisher.put(key, 'the accepted build');
        const { code, output } = await publisher.start(file, '--force').exit;
        const now = publisher.files();
        expect([code, ...accepted.map((key) => now[key].toString())]).toEqual([1, ...accepted.map(() => 'the accepted build')]);
        const refused = Object.keys(now).filter((f) => f.endsWith('.refused'));
        expect(refused).not.toEqual([]);
        for (const f of refused) expect(output).toContain(f);
    });
});

describe('import:naves', { timeout: 60_000 }, () => {
    /** A module of one topic, zipped as CrossWire does. */
    const ONE_TOPIC = Buffer.from(
        'UEsDBBQAAAAAAAAAIVwPT7jmCAAAAAgAAAAhAAAAbW9kdWxlcy9sZXhkaWN0L3psZC9uYXZlL2RpY3QuemR4AAAAAGEAAABQSwMEFAAAAAAAAAAhXPBYvkxhAAAAYQAAACEAAABtb2R1bGVzL2xleGRpY3QvemxkL25hdmUvZGljdC56ZHR42mNkYGDgAeIYILZJzSspqnQrSk1VyLNV8nMNV7KzSUlNs7PJSdK3e9Q2ScHfTcEzRMGmKDVNIb84szgoNc1WyT01T89Qz1DJzj1VwdDK0Ea/CKRDH6xPH26gHQCQVx3LUEsBAhQDFAAAAAAAAAAhXA9PuOYIAAAACAAAACEAAAAAAAAAAAAAAIABAAAAAG1vZHVsZXMvbGV4ZGljdC96bGQvbmF2ZS9kaWN0LnpkeFBLAQIUAxQAAAAAAAAAIVzwWL5MYQAAAGEAAAAhAAAAAAAAAAAAAACAAUcAAABtb2R1bGVzL2xleGRpY3QvemxkL25hdmUvZGljdC56ZHRQSwUGAAAAAAIAAgCeAAAA5wAAAAAA',
        'base64',
    );

    // The steps for a refresh put the new zip in place of the accepted one; the import must then read that one (issue #579)
    it('reads the zip that is there, and not what an earlier one was unpacked to', async () => {
        const publisher = await LocalPublisher.open(partOfIt);
        try {
            publisher.put('texts/naves/Nave.zip', ONE_TOPIC);
            for (const f of ['dict.zdx', 'dict.zdt']) publisher.put(`texts/naves/modules/lexdict/zld/nave/${f}`, ''); // an earlier build, without a topic
            expect((await publisher.start('import-naves.ts').exit).output).toContain('Parse looks broken: 1 topics, 1 refs');
        } finally {
            publisher.close();
        }
    });
});
