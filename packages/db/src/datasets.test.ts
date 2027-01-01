import 'fake-indexeddb/auto';
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi, type MockInstance } from 'vitest';
import Dexie from 'dexie';
import type { DatasetManifestEntry, InstalledDataset, ResourceDescriptor, Translation, VerseRecord } from '@codex-scriptura/core';

// Exactly the stores a v29 profile has, so opening CodexDB on top of it
// exercises the real v29 -> v30 upgrade rather than a fresh create.
const V29_STORES = {
    verses: 'id, translationId, [translationId+book+chapter], [translationId+osisId]',
    translations: 'id',
    annotations: 'id, type, book, verseStart, verseEnd, *tags, created, modified',
    tags: 'id, name',
    settings: 'id',
    savedSearches: 'id, created',
    persons: 'id, name, *verseRefs',
    places: 'id, name, lat, lng, *verseRefs',
    events: 'id, name, *verseRefs',
    dictionary: 'id, term',
    searchIndexes: 'id, translationId',
    crossReferences: 'id, sourceVerse, targetVerse',
    relationships: 'id, personFrom, personTo, type, [personFrom+type], [personTo+type]',
    lexicon: 'id, strongsNumber, language, lemma',
    topics: 'id, name',
    kv: 'id',
};

const hash = (seed: string) => seed.padEnd(64, '0');
const entry = (id: string, seed: string, recordCount = 1): DatasetManifestEntry => ({
    id,
    version: seed.slice(0, 12).padEnd(12, '0'),
    contentHash: hash(seed),
    recordCount,
    files: [`${id}.json`],
});

type Db = typeof import('./index');
let m: Db;
type StreamInstallPlan<T> = import('./datasets').StreamInstallPlan<T>;

/** What can be wrong with the reference of Genesis 1:3 in the ASV while the record still has every field, and the reason given. */
const WRONG_REFERENCES: Array<[string, Partial<VerseRecord>, string]> = [
    ['a verse is in chapter 0', { id: 'ASV.Gen.0.3', osisId: 'Gen.0.3', chapter: 0 }, 'chapter or verse number below 1'],
    ['a verse is in a negative chapter', { id: 'ASV.Gen.-1.3', osisId: 'Gen.-1.3', chapter: -1 }, 'chapter or verse number below 1'],
    ['a verse is numbered 0', { id: 'ASV.Gen.1.0', osisId: 'Gen.1.0', verse: 0 }, 'chapter or verse number below 1'],
    ['a verse has a negative number', { id: 'ASV.Gen.1.-3', osisId: 'Gen.1.-3', verse: -3 }, 'chapter or verse number below 1'],
    ['a verse is in a book nobody knows', { id: 'ASV.Hez.1.3', osisId: 'Hez.1.3', book: 'Hez' }, 'unknown book "Hez"'],
    ['a verse is in a book named by its alias, which no lookup finds', { id: 'ASV.Genesis.1.3', osisId: 'Genesis.1.3', book: 'Genesis' }, 'unknown book "Genesis"'],
    ['a verse gives one book and its reference another', { book: 'Exod' }, 'its fields say Exod\\.1\\.3'],
    ['a verse gives one chapter and its reference another', { chapter: 2 }, 'its fields say Gen\\.2\\.3'],
    ['a verse gives one number and its reference another', { verse: 4 }, 'its fields say Gen\\.1\\.4'],
    ['a verse is filed under another reference', { id: 'ASV.Gen.1.4' }, 'filed as ASV\\.Gen\\.1\\.4'],
    ['a verse is filed under another translation', { id: 'WEB.Gen.1.3' }, 'filed as WEB\\.Gen\\.1\\.3'],
    ['a verse belongs to another translation', { translationId: 'WEB' }, 'filed as .* of WEB'],
    ['a joined verse ends before it begins', { verseEnd: 2 }, 'ends at verse 2'],
    ['a joined verse ends at no whole number', { verseEnd: 4.5 }, 'ends at verse 4\\.5'],
];

beforeAll(async () => {
    const legacy = new Dexie('codex-scriptura');
    legacy.version(29).stores(V29_STORES);
    await legacy.open();
    await legacy.table('verses').bulkPut([
        { id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'a' },
        { id: 'KJV.Gen.1.2', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 2, osisId: 'Gen.1.2', text: 'b' },
        { id: 'WEB.Gen.1.1', translationId: 'WEB', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'c' },
    ]);
    await legacy.table('translations').bulkPut([
        { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 2 },
        { id: 'WEB', name: 'WEB', abbreviation: 'WEB', language: 'en', license: 'PD', description: '', verseCount: 1 },
    ]);
    await legacy.table('persons').put({ id: 'aaron_1', name: 'Aaron', verseRefs: ['Exod.4.14'] });
    await legacy.table('crossReferences').put({ id: 'Gen.1.1→Ps.136.5', sourceVerse: 'Ps.136.5', targetVerse: 'Gen.1.1', type: 'theme', votes: 1 });
    await legacy.table('lexicon').bulkPut([
        { id: 'H1', strongsNumber: 'H1', language: 'hebrew', lemma: 'אָב', transliteration: 'ab', gloss: 'father', description: '' },
        { id: 'G1', strongsNumber: 'G1', language: 'greek', lemma: 'Α', transliteration: 'A', gloss: 'Alpha', description: '' },
    ]);
    // User-writable tables that reconciliation must never touch
    await legacy.table('annotations').put({ id: 'a1', type: 'note', book: 'Gen', verseStart: 'Gen.1.1', verseEnd: 'Gen.1.1', tags: [], created: 1, modified: 1, data: 'keep me' });
    await legacy.table('kv').put({ id: 'wantedTranslations', value: ['KJV', 'WEB'] });
    await legacy.table('settings').put({ id: 'default', activeTranslation: 'KJV' });
    legacy.close();

    m = await import('./index');
    await m.db.open();
});

describe('compareDataset', () => {
    const e = entry('persons', 'abc');
    it('classifies missing, legacy, stale and current', () => {
        expect(m.compareDataset(undefined, e)).toBe('missing');
        const legacyRow: InstalledDataset = { id: 'persons', version: 'legacy', contentHash: null, installedAt: 0, recordCount: 1 };
        expect(m.compareDataset(legacyRow, e)).toBe('legacy');
        expect(m.compareDataset({ ...legacyRow, version: e.version }, e)).toBe('legacy');
        const current: InstalledDataset = { id: 'persons', version: e.version, contentHash: e.contentHash, installedAt: 0, recordCount: 1 };
        expect(m.compareDataset(current, e)).toBe('current');
        expect(m.compareDataset({ ...current, version: 'other' }, e)).toBe('stale');
        expect(m.compareDataset({ ...current, contentHash: hash('zzz') }, e)).toBe('stale');
        // The identity alone is not believed: v0.4.3 wrote it over whatever number of records had arrived
        expect(m.compareDataset({ ...current, recordCount: 999 }, e)).toBe('stale');
    });
});

describe('v30 upgrade', () => {
    it('reaches the current schema with the datasets and aggregates tables', () => {
        expect(m.db.verno).toBe(34);
        expect(m.db.tables.map((t) => t.name)).toContain('resources');
        expect(m.db.tables.map((t) => t.name)).toContain('commentaryEntries');
        expect(m.db.tables.map((t) => t.name)).toContain('strongsPostings');
        expect(m.db.tables.map((t) => t.name)).toContain('datasets');
        expect(m.db.tables.map((t) => t.name)).toContain('aggregates');
    });

    it('backfills one legacy row per dataset the profile held, and nothing for empty ones', async () => {
        const rows = await m.listInstalledDatasets();
        const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
        expect(Object.keys(byId).sort()).toEqual(['cross-references', 'lexicon-greek', 'lexicon-hebrew', 'persons', 'translation:kjv', 'translation:web']);
        for (const row of rows) {
            expect(row.version).toBe('legacy');
            expect(row.contentHash).toBeNull();
            expect(row.installedAt).toBeGreaterThan(0);
        }
        expect(byId['translation:kjv'].recordCount).toBe(2);
        expect(byId['translation:web'].recordCount).toBe(1);
        expect(byId['lexicon-hebrew'].recordCount).toBe(1);
    });

    it('leaves user-writable tables and existing data untouched', async () => {
        expect((await m.db.annotations.get('a1'))?.data).toBe('keep me');
        expect(await m.getKv('wantedTranslations')).toEqual(['KJV', 'WEB']);
        expect((await m.db.settings.get('default'))?.activeTranslation).toBe('KJV');
        expect(await m.db.verses.count()).toBe(3);
        expect(await m.db.persons.count()).toBe(1);
    });
});

describe('reconciliation', () => {
    it('reports a legacy row as needing replacement, then current after one install', async () => {
        const e = entry('persons', 'p1', 2);
        expect(await m.getDatasetState(e)).toBe('legacy');

        await m.installWholeTable(e, m.db.persons, [
            { id: 'abel_1', name: 'Abel', verseRefs: [] },
            { id: 'adam_1', name: 'Adam', verseRefs: [] },
        ]);

        expect(await m.getDatasetState(e)).toBe('current');
        expect(await m.getDatasetState(entry('persons', 'p2', 2))).toBe('stale');
        // The previous copy is gone, the new one is in
        expect((await m.db.persons.toCollection().primaryKeys()).sort()).toEqual(['abel_1', 'adam_1']);
        expect((await m.getInstalledDataset('persons'))?.recordCount).toBe(2);
    });

    it('installs part by part, each part its own transaction, identity last', async () => {
        const e = { ...entry('persons', 'p3', 3), files: ['persons-part1.json', 'persons-part2.json'] };
        const seen: Array<{ afterPart: number; rows: number; identity: boolean }> = [];
        async function* parts() {
            const batches = [[{ id: 'cain_1', name: 'Cain', verseRefs: [] }], [{ id: 'seth_1', name: 'Seth', verseRefs: [] }, { id: 'enos_1', name: 'Enos', verseRefs: [] }]];
            for (const [i, records] of batches.entries()) {
                yield { records, index: i, count: batches.length };
                seen.push({ afterPart: i, rows: await m.db.persons.count(), identity: !!(await m.getInstalledDataset('persons')) });
            }
        }
        const progress: number[] = [];
        await m.installDatasetStream(e, m.wholeTablePlan(m.db.persons), parts(), (f) => progress.push(f));

        // The previous copy went when part one had arrived; no identity until the end
        expect(seen).toEqual([
            { afterPart: 0, rows: 1, identity: false },
            { afterPart: 1, rows: 3, identity: false },
        ]);
        expect(await m.getDatasetState(e)).toBe('current');
        expect((await m.getInstalledDataset('persons'))?.recordCount).toBe(3);
        expect(progress[progress.length - 1]).toBe(1);
        expect(progress).toEqual([...progress].sort((a, b) => a - b));
    });

    it('leaves no identity when a later part fails, so the dataset reads as missing and reinstalls', async () => {
        const e = { ...entry('persons', 'p4', 2), files: ['persons-part1.json', 'persons-part2.json'] };
        async function* parts() {
            yield { records: [{ id: 'noah_1', name: 'Noah', verseRefs: [] }], index: 0, count: 2 };
            throw new Error('network dropped mid-part');
        }
        await expect(m.installDatasetStream(e, m.wholeTablePlan(m.db.persons), parts())).rejects.toThrow('network dropped');

        expect(await m.getInstalledDataset('persons')).toBeUndefined();
        expect(await m.getDatasetState(e)).toBe('missing');
        // A half-written table is never mistaken for a current one: the next install clears it
        await m.installWholeTable(e, m.db.persons, [{ id: 'abel_1', name: 'Abel', verseRefs: [] }, { id: 'adam_1', name: 'Adam', verseRefs: [] }]);
        expect((await m.db.persons.toCollection().primaryKeys()).sort()).toEqual(['abel_1', 'adam_1']);
        expect(await m.getDatasetState(e)).toBe('current');
    });

    describe('a shared dataset whose number of records is not the one in the manifest (issue #441)', () => {
        const person = (id: string) => ({ id, name: id, verseRefs: [] });
        async function* inParts(...parts: string[][]) {
            for (const [index, ids] of parts.entries()) yield { records: ids.map(person), index, count: parts.length };
        }
        const install = (e: DatasetManifestEntry, ...parts: string[][]) => m.installDatasetStream(e, m.wholeTablePlan(m.db.persons), inParts(...parts));

        beforeEach(async () => { await m.db.persons.clear(); await m.forgetDataset('persons'); });

        it.each<[string, string[]]>([['short', ['abel_1']], ['long', ['abel_1', 'adam_1', 'cain_1']], ['empty', []]])('is refused when it is %s: none of it is written, and no receipt', async (_what, ids) => {
            const e = entry('persons', 'c1', 2);
            await expect(install(e, ids)).rejects.toThrow(`persons: the install was refused, because it holds ${ids.length} records and the manifest says 2`);
            expect(await m.db.persons.count()).toBe(0);
            expect(await m.getDatasetState(e)).toBe('missing');
        });

        it('says how many each file held when it came in several', async () => {
            const e = { ...entry('persons', 'c2', 4), files: ['persons-part1.json', 'persons-part2.json'] };
            await expect(install(e, ['abel_1', 'adam_1'], ['cain_1'])).rejects.toThrow('it holds 3 records and the manifest says 4 (persons-part1.json: 2, persons-part2.json: 1)');
            expect(await m.getDatasetState(e)).toBe('missing');
        });

        it('is refused when the parts stop early without an error', async () => {
            const e = entry('persons', 'c3', 2);
            async function* cut() { yield { records: [person('abel_1')], index: 0, count: 2 }; }
            await expect(m.installDatasetStream(e, m.wholeTablePlan(m.db.persons), cut())).rejects.toThrow('it holds 1 records and the manifest says 2');
            expect(await m.getDatasetState(e)).toBe('missing');
        });

        afterAll(() => m.installWholeTable(entry('persons', 'p4', 2), m.db.persons, [person('abel_1'), person('adam_1')]));
    });

    describe('the copy of a shared dataset a device holds, when its update goes wrong (issue #440)', () => {
        type Rows = Array<Record<string, unknown>>;
        const relationship = (n: number) => ({ id: `r${n}`, personFrom: 'adam_1', personTo: `p${n}`, type: 'father-of' });
        const word = (id: string, language: string, gloss = id) => ({ id, strongsNumber: id, language, lemma: id, transliteration: id, gloss, description: '' });
        const comment = (id: string) => ({ id, resourceId: 'mh', startRef: 'Gen.1.1', endRef: 'Gen.1.1', content: id, chapters: ['Gen.1'] });
        /** Every kind of plan a shared dataset installs with. `other` is what shares its table and is not its business. */
        const KINDS: Array<{ id: string; plan: () => StreamInstallPlan<never>; old: Rows; next: Rows; other?: () => Promise<unknown>; read: () => Promise<unknown> }> = [
            { id: 'genealogy', plan: () => m.wholeTablePlan(m.db.relationships) as never, old: [relationship(1)], next: [relationship(2), relationship(3)], read: () => m.db.relationships.toArray() },
            { id: 'book-matrix', plan: () => m.aggregatePlan('book-matrix'), old: [{ from: 'Ps', to: 'Gen', count: 1 }], next: [{ from: 'Rev', to: 'Gen', count: 2 }], read: () => m.getBookConnectionMatrix() },
            {
                id: 'lexicon-greek', old: [word('G26', 'greek', 'love')], next: [word('G26', 'greek', 'charity'), word('G25', 'greek')], plan: () => m.lexiconPlan('greek') as never,
                other: () => m.db.lexicon.where('language').equals('hebrew').toArray(), read: () => m.db.lexicon.where('language').equals('greek').toArray(),
            },
            { id: 'commentary:mh', plan: () => m.commentaryPlan('mh') as never, old: [comment('a')], next: [comment('b'), comment('c')], read: () => m.getCommentaryForChapter('Gen', 1, 'mh') },
            { id: 'strongs-index:ylt', plan: () => m.strongsIndexPlan('YLT') as never, old: [{ strongsId: 'H430', osisIds: ['Gen.1.1'] }], next: [{ strongsId: 'H430', osisIds: ['Gen.1.2'] }], other: () => m.db.strongsPostings.where('translationId').equals('WEB').toArray(), read: () => m.db.strongsPostings.where('translationId').equals('YLT').toArray() },
        ];
        type Kind = (typeof KINDS)[number];
        async function* inParts(...parts: Rows[]) {
            for (const [index, records] of parts.entries()) yield { records: records as never[], index, count: parts.length };
        }
        const e = (k: Kind, version: string, recordCount: number, files = 1): DatasetManifestEntry => ({ ...entry(k.id, version, recordCount), files: Array.from({ length: files }, (_, i) => `f${i + 1}.json`) });
        const held = async (k: Kind) => ({ rows: await k.read(), receipt: await m.getInstalledDataset(k.id), other: await k.other?.() });

        describe.each(KINDS.map((k): [string, Kind] => [k.id, k]))('%s, which comes in one file', (_id, k) => {
            let before: Awaited<ReturnType<typeof held>>;
            beforeEach(async () => {
                await m.db.lexicon.bulkPut([word('H1', 'hebrew')] as never[]);
                await m.db.strongsPostings.put({ translationId: 'WEB', strongsId: 'H1', osisIds: ['Gen.1.1'] });
                await m.forgetDataset(k.id);
                await m.installDatasetStream(e(k, 'a0', k.old.length), k.plan(), inParts(k.old));
                before = await held(k);
            });
            afterAll(async () => {
                await m.db.transaction('rw', k.plan().tables, () => k.plan().clear());
                await m.forgetDataset(k.id);
                await m.db.strongsPostings.where('translationId').equals('WEB').delete();
            });

            it.each<[string, () => Promise<unknown>, RegExp]>([
                ['nothing arrives', () => m.installDatasetStream(e(k, 'a1', 2), k.plan(), (async function* () { throw new Error('HTTP 503'); })()), /HTTP 503/],
                ['it is a record short', () => m.installDatasetStream(e(k, 'a1', k.next.length + 1), k.plan(), inParts(k.next)), /was refused.*manifest says/],
                ['it arrives empty', () => m.installDatasetStream(e(k, 'a1', k.next.length), k.plan(), inParts([])), /was refused.*holds 0 records/],
                ['fewer rows would be stored than arrived', () => m.installDatasetStream(e(k, 'a1', k.next.length), { ...k.plan(), stored: async () => k.next.length - 1 }, inParts(k.next)), /given up and the installed copy kept.*would hold \d of its \d records/],
                ['a record comes twice', () => m.installDatasetStream(e(k, 'a1', 2), k.plan(), inParts([k.next[0], { ...k.next[0] }])), /was refused and the installed copy kept.*f1\.json: .* is in it twice/],
            ])('stays in use, receipt and all, when %s', async (_what, update, reason) => {
                await expect(update()).rejects.toThrow(reason);
                expect(await held(k)).toEqual(before);
                expect(await m.getDatasetState(e(k, 'a1', k.next.length))).toBe('stale');
            });

            it('stays in use when the last write fails', async () => {
                const put = vi.spyOn(m.db.datasets, 'put').mockImplementation((async () => { throw new Error('QuotaExceededError'); }) as never);
                try {
                    await expect(m.installDatasetStream(e(k, 'a1', k.next.length), k.plan(), inParts(k.next))).rejects.toThrow('QuotaExceededError');
                } finally { put.mockRestore(); }
                expect(await held(k)).toEqual(before);
            });

            it('stays readable while its update arrives, and is then replaced', async () => {
                const next = e(k, 'a1', k.next.length);
                await m.installDatasetStream(next, k.plan(), (async function* () {
                    expect(await held(k)).toEqual(before);
                    yield* inParts(k.next);
                })());
                expect(await m.getDatasetState(next)).toBe('current');
                const after = await held(k);
                expect(after.rows).not.toEqual(before.rows);
                expect(after.other).toEqual(before.other);
            });

            it('is replaced by nothing when the manifest says it is empty now', async () => {
                const next = e(k, 'a1', 0);
                await m.installDatasetStream(next, k.plan(), inParts([]));
                expect(await m.getDatasetState(next)).toBe('current');
                expect([await k.read()].flatMap((r) => (r instanceof Map ? [...r] : (r as unknown[])))).toEqual([]);
            });

            it('that is installed for the first time is not there until it is whole', async () => {
                await m.db.transaction('rw', k.plan().tables, () => k.plan().clear());
                await m.forgetDataset(k.id);
                await expect(m.installDatasetStream(e(k, 'a1', 9), k.plan(), inParts(k.next))).rejects.toThrow('the install was refused');
                expect(await m.getInstalledDataset(k.id)).toBeUndefined();
                await m.installDatasetStream(e(k, 'a1', k.next.length), k.plan(), inParts(k.next));
                expect(await m.getDatasetState(e(k, 'a1', k.next.length))).toBe('current');
            });
        });

        // A receipt is written last, over parts that other tabs may have touched (issue #445)
        describe.each(KINDS.filter((k) => k.id !== 'book-matrix').map((k): [string, Kind] => [k.id, k]))('%s, were it to come in several files', (_id, k) => {
            const split = (records: Rows) => [records.slice(0, 1), records.slice(1)];
            const next = k.next.length > 1 ? k.next : [...k.next, { strongsId: 'H999', osisIds: ['Gen.1.3'] }];
            beforeEach(async () => {
                await m.db.lexicon.bulkPut([word('H1', 'hebrew')] as never[]);
                await m.db.strongsPostings.put({ translationId: 'WEB', strongsId: 'H1', osisIds: ['Gen.1.1'] });
                await m.db.transaction('rw', k.plan().tables, () => k.plan().clear());
                await m.forgetDataset(k.id);
            });
            afterAll(async () => {
                await m.db.transaction('rw', k.plan().tables, () => k.plan().clear());
                await m.forgetDataset(k.id);
                await m.db.strongsPostings.where('translationId').equals('WEB').delete();
            });

            it('gets its receipt when all of it is there, whatever else its table holds', async () => {
                await m.installDatasetStream(e(k, 'c1', 2, 2), k.plan(), inParts(...split(next)));
                expect(await m.getDatasetState(e(k, 'c1', 2, 2), k.plan())).toBe('current');
            });

            it('gets none when another tab has cleared the first file meanwhile', async () => {
                const [one, two] = split(next);
                const other = await k.other?.();
                await expect(m.installDatasetStream(e(k, 'c1', 2, 2), k.plan(), (async function* () {
                    yield { records: one as never[], index: 0, count: 2 };
                    await m.db.transaction('rw', k.plan().tables, () => k.plan().clear());
                    yield { records: two as never[], index: 1, count: 2 };
                })())).rejects.toThrow(`${k.id}: the install was given up, because the device holds 1 of its 2 records`);
                expect(await m.getInstalledDataset(k.id)).toBeUndefined();
                expect(await k.other?.()).toEqual(other);
            });

            it('leaves the copy another tab has finished meanwhile, and answers with its receipt', async () => {
                const [one, two] = split(next);
                const theirs = { ...e(k, 'c2', 2), recordCount: 2 };
                const answer = await m.installDatasetStream(e(k, 'c1', 2, 2), k.plan(), (async function* () {
                    yield { records: one as never[], index: 0, count: 2 };
                    await m.installDatasetStream(theirs, k.plan(), inParts(next));
                    yield { records: two as never[], index: 1, count: 2 };
                })());
                expect(answer).toEqual(await m.getInstalledDataset(k.id));
                expect(answer?.version).toBe(theirs.version);
            });
        });

        it('a first install of a text in two files gets no receipt, and no verse count in the catalog, when another tab has cleared the first meanwhile', async () => {
            const dby = { id: 'DBY', name: 'Darby', abbreviation: 'DBY', language: 'en', license: 'PD', description: '', verseCount: 0 } as Translation;
            const verse = (n: number) => ({ id: `DBY.Gen.1.${n}`, translationId: 'DBY', book: 'Gen', chapter: 1, verse: n, osisId: `Gen.1.${n}`, text: `${n}` });
            const files = { ...entry('translation:dby', 'dd', 2), files: ['dby-part1.json', 'dby-part2.json'] };
            await expect(m.installDatasetStream(files, m.translationInstallPlan(dby), (async function* () {
                yield { records: [verse(1)], index: 0, count: 2 };
                await m.db.transaction('rw', m.translationInstallPlan(dby).tables.concat(m.db.datasets), () => m.translationInstallPlan(dby).clear());
                yield { records: [verse(2)], index: 1, count: 2 };
            })())).rejects.toThrow('translation:dby: the install was given up, because the device holds 1 of its 2 records');
            expect([await m.getInstalledDataset('translation:dby'), await m.db.translations.get('DBY')]).toEqual([undefined, undefined]);
            await m.db.verses.where('translationId').equals('DBY').delete();
        });

        describe('and its receipt, looked at after an install', () => {
            const [k] = KINDS;
            const stored = vi.fn(() => k.plan().stored!());
            const state = (version: string, files: number) => m.getDatasetState(e(k, version, 2, files), { tables: k.plan().tables, stored });
            const install = (version: string, files: number, whole = false) =>
                m.installDatasetStream(e(k, version, 2, files), { ...k.plan(), keepUntilReplaced: whole }, files === 1 ? inParts(k.next) : inParts([k.next[0]], [k.next[1]]));
            beforeEach(async () => { await m.forgetDataset(k.id); stored.mockClear(); });
            afterAll(async () => { await m.db.relationships.clear(); await m.forgetDataset(k.id); });

            it.each<[string, () => Promise<unknown>]>([
                ['written part by part', () => install('d1', 2)],
                ['replaced in one piece', async () => { await install('d0', 2); await install('d1', 2, true); }],
            ])('is counted once for a dataset in several files, %s, and never again', async (_how, put) => {
                await put();
                expect(await state('d2', 2)).toBe('stale');
                expect(stored).not.toHaveBeenCalled();
                expect([await state('d1', 2), await state('d1', 2), await state('d1', 2)]).toEqual(['current', 'current', 'current']);
                expect(stored).toHaveBeenCalledTimes(1);
            });

            it('is counted again after the next install', async () => {
                await install('d1', 2);
                await state('d1', 2);
                await install('d1', 2);
                expect([await state('d1', 2), await state('d1', 2)]).toEqual(['current', 'current']);
                expect(stored).toHaveBeenCalledTimes(2);
            });

            it('is counted once for a dataset in one file too: two tabs of v0.4.3 could leave a full receipt over none of it', async () => {
                await install('d1', 1);
                expect([await state('d1', 1), await state('d1', 1)]).toEqual(['current', 'current']);
                expect(stored).toHaveBeenCalledTimes(1);
                await m.db.relationships.clear();
                await m.db.datasets.update(k.id, { counted: undefined });
                expect(await state('d1', 1)).toBe('missing');
            });

            it.each([1, 2])('of another number than the manifest is not believed for a dataset in %i file(s), counted or not', async (files) => {
                await install('d1', files);
                await m.db.relationships.delete('r2');
                for (const counted of [undefined, true] as const) {
                    await m.db.datasets.update(k.id, { recordCount: 1, counted });
                    expect(await state('d1', files)).toBe('stale');
                }
                expect(stored).not.toHaveBeenCalled();
                await install('d1', files);
                expect(await state('d1', files)).toBe('current');
            });

            it('is looked at again in the moment of counting: a copy that another tab has replaced since is neither marked nor called current', async () => {
                await install('d1', 2);
                const entryOf = e(k, 'd1', 2, 2);
                const get = m.db.datasets.get.bind(m.db.datasets) as (id: string) => Promise<InstalledDataset | undefined>;
                const spy = vi.spyOn(m.db.datasets, 'get').mockImplementationOnce((async (id: string) => {
                    const seen = await get(id);
                    await m.db.datasets.update(k.id, { version: 'theirs', contentHash: hash('theirs') });
                    return seen;
                }) as never);
                try {
                    expect(await m.getDatasetState(entryOf, k.plan())).toBe('stale');
                } finally { spy.mockRestore(); }
                expect(await m.getInstalledDataset(k.id)).not.toHaveProperty('counted');
            });

            it.each<[string, () => Promise<unknown>]>([
                ['fewer', () => m.db.relationships.delete('r2')],
                ['more', () => m.db.relationships.put({ ...k.next[0], id: 'r9' } as never)],
            ])('is not believed over %s rows', async (_what, meddle) => {
                await install('d1', 2);
                await meddle();
                expect([await state('d1', 2), await state('d1', 2)]).toEqual(['missing', 'missing']);
                await install('d1', 2);
                expect(await state('d1', 2)).toBe('current');
            });
        });

        describe('that comes in several files, as the cross-references do', () => {
            const [k] = KINDS;
            let before: Awaited<ReturnType<typeof held>>;
            beforeEach(async () => {
                await m.forgetDataset(k.id);
                await m.installDatasetStream(e(k, 'b0', 1), k.plan(), inParts(k.old));
                before = await held(k);
            });
            afterAll(async () => { await m.db.relationships.clear(); await m.forgetDataset(k.id); });

            it.each<[string, () => AsyncIterable<{ records: never[]; index: number; count: number }>, RegExp]>([
                ['the first file does not arrive', async function* () { throw new Error('HTTP 503'); }, /HTTP 503/],
                ['the source ends before the first file', () => inParts(), /holds 0 records/],
            ])('stays in use when %s', async (_what, parts, reason) => {
                await expect(m.installDatasetStream(e(k, 'b1', 2, 2), k.plan(), parts())).rejects.toThrow(reason);
                expect(await held(k)).toEqual(before);
            });

            it('is gone once the first file has been taken and a later one fails, until an install succeeds', async () => {
                const next = e(k, 'b1', 2, 2);
                await expect(m.installDatasetStream(next, k.plan(), (async function* () {
                    yield { records: [k.next[0]] as never[], index: 0, count: 2 };
                    throw new Error('HTTP 503');
                })())).rejects.toThrow('HTTP 503');
                expect(await m.getDatasetState(next)).toBe('missing');
                await m.installDatasetStream(next, k.plan(), inParts([k.next[0]], [k.next[1]]));
                expect(await m.getDatasetState(next)).toBe('current');
                expect(await k.read()).toEqual(k.next);
            });
        });
    });

    it.each([['nonsense', 'John.1.1'], ['Gen.1.1', 'John 1:1'], ['Gen.1', 'John.1.1'], ['Gen.1.1', 'Hez.1.1'], ['Gen.0.1', 'John.1.1'], ['Gen.1.1', 'John.1.0']])('refuses a cross-reference from "%s" to "%s" (issue #441)', async (sourceVerse, targetVerse) => {
        const sound = { id: 'a', sourceVerse: 'Gen.1.1', targetVerse: 'John.1.1', type: 'theme', votes: 1 } as const;
        const before = [await m.db.crossReferences.toArray(), await m.getInstalledDataset('cross-references')];
        await expect(m.installDatasetStream(entry('cross-references', 'xr', 2), m.crossReferencePlan(), m.singlePart([sound, { ...sound, id: 'b', sourceVerse, targetVerse }])))
            .rejects.toThrow(`"b" leads from "${sourceVerse}" to "${targetVerse}", which are not two verses`);
        expect([await m.db.crossReferences.toArray(), await m.getInstalledDataset('cross-references')]).toEqual(before);
    });

    describe('a record that comes twice would be stored once and counted twice, so it is refused before anything is written', () => {
        const PLANS: Array<[string, () => StreamInstallPlan<never>, Record<string, unknown>, Record<string, unknown>, string]> = [
            ['genealogy', () => m.wholeTablePlan(m.db.relationships) as never, { id: 'r1', personFrom: 'a', personTo: 'b', type: 'father-of' }, { id: 'r2', personFrom: 'a', personTo: 'c', type: 'father-of' }, 'r1'],
            ['strongs-index:ylt', () => m.strongsIndexPlan('YLT') as never, { strongsId: 'H430', osisIds: ['Gen.1.1'] }, { strongsId: 'H776', osisIds: ['Gen.1.1'] }, 'H430'],
            ['commentary:mh', () => m.commentaryPlan('mh') as never, { id: 'a', resourceId: 'mh', chapters: ['Gen.1'] }, { id: 'b', resourceId: 'mh', chapters: ['Gen.1'] }, 'a'],
            ['book-matrix', () => m.aggregatePlan('book-matrix') as never, { from: 'Rev', to: 'Gen', count: 1 }, { from: 'Rev', to: 'Ps', count: 1 }, 'Rev Gen'],
            ['verse-degrees', () => m.aggregatePlan('verse-degrees') as never, { osisId: 'Gen.1.1', degree: 1 }, { osisId: 'Gen.1.2', degree: 1 }, 'Gen.1.1'],
        ];
        it.each(PLANS)('%s', async (id, plan, one, two, key) => {
            const parts = async function* () { yield { records: [one, two, { ...one }] as never[], index: 0, count: 1 }; };
            const rows = () => Promise.all(plan().tables.map((t) => t.count()));
            const before = await rows();
            await expect(m.installDatasetStream(entry(id, 'twice', 3), plan(), parts())).rejects.toThrow(`${id}: the install was refused, because ${id}.json: ${key} is in it twice`);
            expect([await rows(), await m.getInstalledDataset(id)]).toEqual([before, undefined]);
        });

        it('also when it comes again in a later file', async () => {
            const e = { ...entry('genealogy', 'twice2', 3), files: ['g1.json', 'g2.json'] };
            const [, plan, one, two] = PLANS[0];
            await expect(m.installDatasetStream(e, plan(), (async function* () {
                yield { records: [one, two] as never[], index: 0, count: 2 };
                yield { records: [one] as never[], index: 1, count: 2 };
            })())).rejects.toThrow('g2.json: r1 is in it twice');
            expect(await m.getInstalledDataset('genealogy')).toBeUndefined();
            await m.db.relationships.clear();
        });
    });

    it('replaces only the mismatched dataset', async () => {
        const kjvBefore = await m.getInstalledDataset('translation:kjv');
        const xref = entry('cross-references', 'x1', 1);
        await m.installWholeTable(xref, m.db.crossReferences, [
            { id: 'Gen.1.1→Heb.1.10', sourceVerse: 'Heb.1.10', targetVerse: 'Gen.1.1', type: 'allusion', votes: 5 },
        ]);
        expect(await m.getDatasetState(xref)).toBe('current');
        expect(await m.getInstalledDataset('translation:kjv')).toEqual(kjvBefore);
        expect(await m.db.verses.count()).toBe(3);
    });

    it('installs a partial-table dataset (one lexicon language) without touching the other', async () => {
        const greek = entry('lexicon-greek', 'g1', 1);
        await m.installDatasetStream(greek, m.lexiconPlan('greek'), m.singlePart([{ id: 'G2', strongsNumber: 'G2', language: 'greek', lemma: 'Ἀαρών', transliteration: 'Aaron', gloss: 'Aaron', description: '' }]));
        expect((await m.db.lexicon.toCollection().primaryKeys()).sort()).toEqual(['G2', 'H1']);
        expect(await m.getDatasetState(greek)).toBe('current');
        expect((await m.getInstalledDataset('lexicon-hebrew'))?.version).toBe('legacy');
    });

    it.each<[string, string, string]>([['whose id starts with the other letter', 'H26', 'greek'], ['of the other language', 'G26', 'hebrew'], ['without a letter', '26', 'greek']])('refuses a lexicon entry %s: clearing by key range would leave it behind for ever', async (_what, id, language) => {
        const before = await m.db.lexicon.toArray();
        const wrong = { id, strongsNumber: id, language, lemma: 'x', transliteration: 'x', gloss: 'x', description: '' } as never;
        await expect(m.installDatasetStream(entry('lexicon-greek', 'g2', 1), m.lexiconPlan('greek'), m.singlePart([wrong]))).rejects.toThrow(`"${id}" (${language}) is no greek entry; their ids start with G`);
        expect(await m.db.lexicon.toArray()).toEqual(before);
    });

    it('records identity for a valid empty dataset so it is not fetched again', async () => {
        const e = entry('genealogy', 'gen0', 0);
        expect(await m.getDatasetState(e)).toBe('missing');
        await m.installWholeTable(e, m.db.relationships, []);
        expect(await m.getDatasetState(e)).toBe('current');
        expect((await m.getInstalledDataset('genealogy'))?.recordCount).toBe(0);
        expect(await m.db.relationships.count()).toBe(0);
        // A second boot with the same manifest leaves it alone
        expect(await m.getDatasetState(e)).toBe('current');
    });

    it('replacing a translation drops only that translation\'s search caches, in the same transaction', async () => {
        await m.db.searchIndexes.bulkPut([
            { id: 'minisearch:KJV', translationId: 'KJV', serializedIndex: '{}', verseCount: 2, createdAt: 0 },
            { id: 'palette:KJV', translationId: 'KJV', serializedIndex: '{}', verseCount: 2, createdAt: 0 },
            { id: 'minisearch:WEB', translationId: 'WEB', serializedIndex: '{}', verseCount: 1, createdAt: 0 },
        ]);
        const kjv = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 1 };
        const e = entry('translation:kjv', 'kjv2', 1);
        await m.installTranslationDataset(e, kjv, [
            { id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'replaced' },
        ]);
        expect(await m.getDatasetState(e)).toBe('current');
        expect(await m.db.searchIndexes.where('translationId').equals('KJV').count()).toBe(0);
        expect(await m.db.searchIndexes.get('minisearch:WEB')).toBeDefined();
        expect((await m.db.verses.where('translationId').equals('KJV').toArray()).map((v) => v.text)).toEqual(['replaced']);
        expect((await m.db.translations.get('KJV'))?.verseCount).toBe(1);
    });

    it('a translation install that fails with no installed copy leaves no identity and no stale cache; the catalog record waits for the last part', async () => {
        // Rows without a receipt: an earlier install that never finished
        await m.forgetDataset('translation:kjv');
        await m.db.searchIndexes.put({ id: 'minisearch:KJV', translationId: 'KJV', serializedIndex: '{}', verseCount: 1, createdAt: 1 });
        const kjv = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', verseCount: 0 };
        const e = entry('translation:kjv', 'kjv3', 2);
        async function* parts() {
            yield { records: [{ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'half' }], index: 0, count: 2 };
            throw new Error('tab died');
        }
        await expect(m.installDatasetStream(e, m.translationInstallPlan(kjv), parts())).rejects.toThrow('tab died');

        expect(await m.getInstalledDataset('translation:kjv')).toBeUndefined();
        expect(await m.getDatasetState(e)).toBe('missing');
        // The old cache went with the old verses in the first transaction, so nothing answers from the previous text
        expect(await m.db.searchIndexes.get('minisearch:KJV')).toBeUndefined();
        // The partial verse rows do not make KJV "installed": the receipt is the source of truth
        expect(await m.db.verses.where('translationId').equals('KJV').count()).toBe(1);
        expect(await m.getInstalledTranslationIds()).not.toContain('KJV');
        // The catalog count was zeroed with the clear, so nothing advertises verses that are not there
        expect((await m.db.translations.get('KJV'))?.verseCount).toBe(0);

        // Reinstalling writes the record with the final count
        await m.installTranslationDataset(e, kjv, [
            { id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text: 'again' },
            { id: 'KJV.Gen.1.2', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 2, osisId: 'Gen.1.2', text: 'again' },
        ]);
        expect(await m.getDatasetState(e)).toBe('current');
        expect((await m.db.translations.get('KJV'))?.verseCount).toBe(2);
    });

    describe('an installed translation is replaced whole or not at all (issue #562)', () => {
        const asv = { id: 'ASV', name: 'ASV', abbreviation: 'ASV', language: 'en', license: 'PD', description: '', verseCount: 0 };
        const verse = (n: number, text: string) => ({ id: `ASV.Gen.1.${n}`, translationId: 'ASV', book: 'Gen', chapter: 1, verse: n, osisId: `Gen.1.${n}`, text });
        type Verse = ReturnType<typeof verse> & Partial<VerseRecord>;
        const NEW: Verse[] = [verse(1, 'new 1'), verse(2, 'new 2'), verse(3, 'new 3')];
        async function* inParts(...parts: Verse[][]) {
            for (const [index, records] of parts.entries()) yield { records, index, count: parts.length };
        }
        const held = async () => ({
            verses: (await m.db.verses.where('translationId').equals('ASV').toArray()).map((v) => v.text),
            index: await m.db.searchIndexes.get('minisearch:ASV'),
            postings: await m.db.strongsPostings.where('translationId').equals('ASV').toArray(),
            receipts: [await m.getInstalledDataset('translation:asv'), await m.getInstalledDataset('strongs-index:asv')],
            catalog: await m.db.translations.get('ASV'),
        });
        const update = (records: AsyncIterable<{ records: Verse[]; index: number; count: number }>, recordCount = 3, onProgress?: (f: number) => void) =>
            m.installDatasetStream(entry('translation:asv', 'a2', recordCount), m.translationInstallPlan(asv), records, onProgress, { id: 'asv' } as ResourceDescriptor);
        let before: Awaited<ReturnType<typeof held>>;

        beforeEach(async () => {
            await m.removeTranslationData('ASV');
            await m.installTranslationDataset(entry('translation:asv', 'a1', 2), asv, [verse(1, 'old 1'), verse(2, 'old 2')]);
            await m.installDatasetStream(entry('strongs-index:asv', 'ia1', 1), m.strongsIndexPlan('ASV'), m.singlePart([{ strongsId: 'H430', osisIds: ['Gen.1.1'] }]));
            await m.db.searchIndexes.put({ id: 'minisearch:ASV', translationId: 'ASV', serializedIndex: '{}', key: 'old', createdAt: 1 });
            before = await held();
            expect(before.verses).toEqual(['old 1', 'old 2']);
        });
        afterAll(async () => {
            await m.removeTranslationData('ASV');
            await m.db.translations.delete('ASV');
        });

        it.each<[string, () => Promise<unknown>, RegExp]>([
            ['the download stops after the first part', () => update((async function* () { yield { records: NEW.slice(0, 2), index: 0, count: 2 }; throw new Error('network dropped'); })()), /network dropped/],
            ['a record is missing', () => update(inParts(NEW.slice(0, 2))), /translation:asv.*holds 2 records and the manifest says 3/],
            ['there is a record too many', () => update(inParts(NEW), 2), /translation:asv.*holds 3 records and the manifest says 2/],
            ['a later verse has no text', () => update(inParts(NEW.slice(0, 2), [verse(3, '')])), /translation:asv.*record 3 \(Gen\.1\.3\) is not a complete verse/],
            ['a later verse has a number that is not one', () => update(inParts([NEW[0], { ...NEW[1], verse: '2' as unknown as number }, NEW[2]])), /translation:asv.*record 2 \(Gen\.1\.2\) is not a complete verse/],
            ['a verse is in it twice', () => update(inParts([NEW[0], NEW[1]], [NEW[1]])), /translation:asv.*Gen\.1\.2 is in it twice/],
            ['it has no verses and the manifest says so too', () => update(inParts([]), 0), /translation:asv.*it holds no records/],
            ['it has no parts and the manifest says zero', () => update(inParts(), 0), /translation:asv.*it holds no records/],
            ...WRONG_REFERENCES.map(([what, change, why]): [string, () => Promise<unknown>, RegExp] =>
                [what, () => update(inParts(NEW.slice(0, 2), [{ ...NEW[2], ...change }])), new RegExp(`translation:asv.*installed copy kept.*record 3 .*${why}`)]),
        ])('kept exactly as it was when %s', async (_what, attempt, reason) => {
            await expect(attempt()).rejects.toThrow(reason);
            expect(await held()).toEqual(before);
            expect(await m.getInstalledTranslationIds()).toContain('ASV');
        });

        it('a joined verse is a verse: the replacement that has one is installed', async () => {
            await update(inParts([NEW[0], { ...NEW[1], verseEnd: 3 }]), 2);
            expect((await held()).verses).toEqual(['new 1', 'new 2']);
            expect((await m.db.verses.get('ASV.Gen.1.2'))?.verseEnd).toBe(3);
        });

        describe('and a first install is held to the same checks', () => {
            beforeEach(() => m.removeTranslationData('ASV'));

            it.each<[string, () => Promise<unknown>, RegExp]>([
                ['has no verses and the manifest says so too', () => update(inParts([]), 0), /the install was refused.*it holds no records/],
                ['is a verse short', () => update(inParts(NEW.slice(0, 2))), /the install was refused.*holds 2 records and the manifest says 3/],
                ['has a verse too many', () => update(inParts(NEW), 2), /the install was refused.*holds 3 records and the manifest says 2/],
                ['has a verse without text', () => update(inParts([NEW[0], NEW[1], { ...NEW[2], text: '' }])), /the install was refused.*record 3 \(Gen\.1\.3\) is not a complete verse/],
                ...WRONG_REFERENCES.map(([what, change, why]): [string, () => Promise<unknown>, RegExp] =>
                    [`is wrong because ${what}`, () => update(inParts([NEW[0], NEW[1], { ...NEW[2], ...change }])), new RegExp(`the install was refused.*record 3 .*${why}`)]),
            ])('one that %s writes no verse and leaves no receipt', async (_what, attempt, reason) => {
                await expect(attempt()).rejects.toThrow(reason);
                expect(await held()).toMatchObject({ verses: [], receipts: [undefined, undefined], catalog: { verseCount: 0 } });
                expect(await m.getInstalledTranslationIds()).not.toContain('ASV');
            });

            it('a verse that comes again in a later part is found, and the part it came in is named', async () => {
                await expect(update(inParts([NEW[0], NEW[1]], [NEW[1]]))).rejects.toThrow(/part 2: Gen\.1\.2 is in it twice/);
                expect(await m.getInstalledDataset('translation:asv')).toBeUndefined();
            });
        });

        it.each<[string, () => MockInstance]>([
            ['a write fails half way through the verses', () => {
                const write = m.db.verses.bulkPut.bind(m.db.verses) as (items: readonly unknown[]) => PromiseLike<unknown>;
                return vi.spyOn(m.db.verses, 'bulkPut').mockImplementation((async (items: readonly unknown[]) => { await write(items.slice(0, 2)); throw new Error('disk full'); }) as never);
            }],
            ['the receipt, the last write, fails', () => vi.spyOn(m.db.datasets, 'put').mockImplementation((async () => { throw new Error('disk full'); }) as never)],
        ])('kept exactly as it was when %s', async (_what, fail) => {
            const failing = fail();
            try {
                await expect(update(inParts(NEW))).rejects.toThrow('disk full');
                expect(failing).toHaveBeenCalledTimes(1);
            } finally {
                failing.mockRestore();
            }
            expect(await held()).toEqual(before);
        });

        it.each<[string, () => Promise<unknown>]>([
            ['removed', () => m.removeTranslationData('ASV')],
            ['updated', () => m.installTranslationDataset(entry('translation:asv', 'a3', 1), asv, [verse(1, 'from the other tab')])],
        ])('writes nothing when another tab %s the copy while the parts arrived, and that is no failure', async (_what, otherTab) => {
            let theirs: unknown;
            const progress: number[] = [];
            const receipt = await update((async function* () {
                yield { records: NEW, index: 0, count: 1 };
                await otherTab();
                theirs = await held();
            })(), 3, (f) => progress.push(f));
            expect(await held()).toEqual(theirs);
            expect(receipt).toEqual(await m.getInstalledDataset('translation:asv'));
            expect(progress.at(-1)).toBe(1);
        });

        it('stays readable while the parts arrive, then changes places with the new copy, its postings and its search index in one step', async () => {
            const progress: number[] = [];
            const during: unknown[] = [];
            await update((async function* () {
                yield { records: NEW.slice(0, 2), index: 0, count: 2 };
                during.push(await held());
                yield { records: NEW.slice(2), index: 1, count: 2 };
                during.push(await held());
            })(), 3, (f) => progress.push(f));

            expect(during).toEqual([before, before]);
            const after = await held();
            expect(after.verses).toEqual(['new 1', 'new 2', 'new 3']);
            expect([after.index, after.postings, after.receipts[1]]).toEqual([undefined, [], undefined]);
            expect(after.receipts[0]).toMatchObject({ contentHash: hash('a2'), recordCount: 3, resourceId: 'asv' });
            expect(after.catalog?.verseCount).toBe(3);
            // The bar moves through the download and the write, and never back
            expect(progress).toEqual([0.25, 0.5, 1, 1]);
        });
    });

    describe("Strong's postings follow their translation (issue #166)", () => {
        const kjv = { id: 'KJV', name: 'KJV', abbreviation: 'KJV', language: 'en', license: 'PD', description: '', strongs: true, verseCount: 0 };
        const verse = (text: string) => ({ id: 'KJV.Gen.1.1', translationId: 'KJV', book: 'Gen', chapter: 1, verse: 1, osisId: 'Gen.1.1', text, lemmas: 'H430' });
        const installIndex = (translationId: string, version: string) =>
            m.installDatasetStream(entry(`strongs-index:${translationId.toLowerCase()}`, version, 1), m.strongsIndexPlan(translationId), m.singlePart([{ strongsId: 'H430', osisIds: ['Gen.1.1'] }]));

        it('installs postings under their translation and replaces only its own rows', async () => {
            // Ids next to it in key order, which a deletion by key range must not reach
            const neighbours = [['KJ', 'Z9'], ['KJV-2', 'G1'], ['KJV ', 'H1'], ['KJVA', 'H430']].map(([translationId, strongsId]) => ({ translationId, strongsId, osisIds: ['Gen.1.1'] }));
            await m.db.strongsPostings.bulkPut(neighbours);
            await installIndex('KJV', 'ik1');
            await installIndex('WEB', 'iw1');
            await installIndex('KJV', 'ik2');
            expect(await m.db.strongsPostings.where('translationId').anyOf(neighbours.map((n) => n.translationId)).count()).toBe(4);
            await m.db.strongsPostings.bulkDelete(neighbours.map((n) => [n.translationId, n.strongsId] as [string, string]));
            expect(await m.db.strongsPostings.toCollection().primaryKeys()).toEqual([['KJV', 'H430'], ['WEB', 'H430']]);
            expect(await m.getDatasetState(entry('strongs-index:kjv', 'ik2', 1))).toBe('current');
        });

        it('a translation replacement removes the old postings and their receipt with the old verses', async () => {
            async function* parts() {
                // Nothing leaves before the new verses are in hand
                expect(await m.db.strongsPostings.where('translationId').equals('KJV').count()).toBe(1);
                expect(await m.getInstalledDataset('strongs-index:kjv')).toBeDefined();
                yield { records: [verse('v2')], index: 0, count: 1 };
            }
            await m.installDatasetStream(entry('translation:kjv', 'kjv4', 1), m.translationInstallPlan(kjv), parts());
            expect(await m.db.strongsPostings.where('translationId').equals('KJV').count()).toBe(0);
            expect(await m.getInstalledDataset('strongs-index:kjv')).toBeUndefined();
            expect(await m.strongsSearch('KJV', 'H430')).toEqual([]);
            // Another translation's postings are not this replacement's business
            expect(await m.getInstalledDataset('strongs-index:web')).toBeDefined();
            expect(await m.db.strongsPostings.get(['WEB', 'H430'])).toBeDefined();
        });

        it('a failed replacement keeps the old postings beside the old verses, and they still answer', async () => {
            await installIndex('KJV', 'ik3');
            const answer = async () => (await m.strongsSearch('KJV', 'H430')).map((r) => r.verse.text);
            expect(await answer()).toEqual(['v2']);
            async function* parts(): AsyncGenerator<{ records: ReturnType<typeof verse>[]; index: number; count: number }> {
                throw new Error('tab died');
            }
            await expect(m.installDatasetStream(entry('translation:kjv', 'kjv5', 1), m.translationInstallPlan(kjv), parts())).rejects.toThrow('tab died');
            expect(await answer()).toEqual(['v2']);
            expect((await m.getInstalledDataset('strongs-index:kjv'))?.contentHash).toBe(hash('ik3'));
            await m.installTranslationDataset(entry('translation:kjv', 'kjv5', 2), kjv, [verse('again'), { ...verse('again'), id: 'KJV.Gen.1.2', verse: 2, osisId: 'Gen.1.2' }]);
        });

        it('rows without a receipt (an interrupted postings install) are never searched', async () => {
            await m.db.strongsPostings.put({ translationId: 'KJV', strongsId: 'H430', osisIds: ['Gen.1.1'] });
            expect(await m.strongsSearch('KJV', 'H430')).toEqual([]);
            await installIndex('KJV', 'ik4');
            expect((await m.strongsSearch('KJV', 'H430')).map((r) => r.verse.id)).toEqual(['KJV.Gen.1.1']);
        });

        it('removing a translation removes its postings and their receipt', async () => {
            await m.removeTranslationData('KJV');
            expect(await m.db.strongsPostings.where('translationId').equals('KJV').count()).toBe(0);
            expect(await m.getInstalledDataset('strongs-index:kjv')).toBeUndefined();
            expect(await m.db.strongsPostings.get(['WEB', 'H430'])).toBeDefined();
            await m.installTranslationDataset(entry('translation:kjv', 'kjv5', 2), kjv, [verse('again'), { ...verse('again'), id: 'KJV.Gen.1.2', verse: 2, osisId: 'Gen.1.2' }]);
        });
    });

    it('removing a translation drops its identity row and nothing else', async () => {
        await m.removeTranslationData('WEB');
        expect(await m.getInstalledDataset('translation:web')).toBeUndefined();
        expect(await m.getInstalledDataset('translation:kjv')).toBeDefined();
        // KJV holds the two verses the reinstall above wrote
        expect(await m.db.verses.where('translationId').equals('KJV').count()).toBe(2);
        expect(await m.getKv('wantedTranslations')).toEqual(['KJV', 'WEB']);
    });

    it.each([1, 3])('a sound and current copy in %i file(s) stays current on a full disk, where the mark that it was counted cannot be stored', async (count) => {
        const of = { ...entry('genealogy', 'full', 1), files: Array.from({ length: count }, (_, i) => `genealogy-${i}.json`) };
        const link = { id: 'full', personFrom: 'a', personTo: 'b', type: 'father-of' } as never;
        async function* parts() { for (let index = 0; index < count; index++) yield { records: index ? [] : [link], index, count }; }
        await m.installDatasetStream(of, m.wholeTablePlan(m.db.relationships), parts());
        const full = vi.spyOn(m.db.datasets, 'update').mockRejectedValue(new DOMException('full', 'QuotaExceededError'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(await m.getDatasetState(of, m.wholeTablePlan(m.db.relationships))).toBe('current');
            expect(warn).toHaveBeenCalledOnce();
        } finally { full.mockRestore(); warn.mockRestore(); await m.db.relationships.clear(); await m.forgetDataset('genealogy'); }
    });

    it('forgetDataset drops only the identity row', async () => {
        await m.forgetDataset('cross-references');
        expect(await m.getInstalledDataset('cross-references')).toBeUndefined();
        expect(await m.db.crossReferences.count()).toBe(1);
    });
});
