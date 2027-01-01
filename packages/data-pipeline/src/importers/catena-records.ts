/**
 * The records kept beside the Catena corpus (corrections/catena-aurea.*.json):
 * what each must say of itself, and how a refused one is named. Each file is
 * checked as it is loaded, by the import, the gate and the review tools alike
 * (navigation ranges by the import, which knows the chapters a part owns).
 *
 * A field name the record's type does not have is refused. A misspelt name
 * would otherwise be read as a field left out, and a question that leaves out
 * its excerpt, or a line correction that leaves out what it restores, does
 * nothing without a word.
 */

import fs from 'node:fs';
import { SOURCE_CHECKSUMS } from '../core/source-checksums.js';

/** The scan parts a page can have been read from: those whose page images have an accepted checksum. */
export const SCAN_ITEMS: string[] = Object.keys(SOURCE_CHECKSUMS).flatMap((key) => /^catena\/source\/(.+)_jp2\.zip$/.exec(key)?.[1] ?? []);

/** Every field name of a record type, or the fields of a record inside it. The type check keeps the list whole: none missing, none the type lacks. */
export type Fields<T> = { [K in keyof T]-?: true | Fields<NonNullable<T[K]>> };

function unknownFields(record: object, fields: Record<string, unknown>, within = ''): string[] {
    return Object.entries(record).flatMap(([name, value]) => {
        if (!Object.hasOwn(fields, name)) return [`"${within}${name}" is not a field it can have (${Object.keys(fields).join(', ')})`];
        const inner = fields[name];
        return inner !== true && value && typeof value === 'object' ? unknownFields(value, inner as Record<string, unknown>, `${within}${name}.`) : [];
    });
}

/** What is wrong with each record, one line per record: the fields its type lacks, then whatever `wrong` finds. `where` says which record it is, beside its number in the file. */
export function recordProblems<T extends object>(records: T[], name: string, fields: Fields<T>, where: (r: T) => string, wrong: (r: T) => string[]): string[] {
    if (!Array.isArray(records)) return [`not a list of ${name} records`];
    return records.flatMap((r, at) => {
        if (!r || typeof r !== 'object' || Array.isArray(r)) return [`${name} ${at + 1}: not a record`];
        const problems = [...unknownFields(r, fields), ...wrong(r)];
        return problems.length ? [`${name} ${at + 1} (${where(r)}): ${problems.join('; ')}`] : [];
    });
}

/** What is wrong with the page a record says it was read from. */
export function pageProblems(r: { item?: unknown; leaf?: unknown }, items: string[] = SCAN_ITEMS): string[] {
    return [
        ...(items.includes(r.item as string) ? [] : [`item ${JSON.stringify(r.item)} is not a scan part`]),
        ...(Number.isInteger(r.leaf) && (r.leaf as number) >= 0 ? [] : [`leaf ${JSON.stringify(r.leaf)} is not a leaf number`]),
    ];
}

/** Each text in `said`, by its field name, that is missing or empty. */
export const unsaid = (said: Record<string, unknown>): string[] => Object.entries(said).filter(([, text]) => typeof text !== 'string' || !text.trim()).map(([field]) => `no ${field}`);

/** What is missing or of the wrong type in what a record says of its own page reading: the scan and leaf read, each text in `said`, and the date. */
export function pageReadingProblems(r: { item?: unknown; leaf?: unknown; reviewed?: unknown }, said: Record<string, unknown>, items: string[] = SCAN_ITEMS): string[] {
    return [...pageProblems(r, items), ...unsaid(said), ...(typeof r.reviewed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.reviewed) ? [] : ['reviewed is not a YYYY-MM-DD date'])];
}

/** A value outside the known words, for a field that `r` has. */
export const notAWord = (field: string, value: unknown, words: readonly string[]): string[] => (words.includes(value as string) ? [] : [`${field} ${JSON.stringify(value)} is not one of ${words.join(', ')}`]);

/** Stops when any record of a file is refused, naming the file to open and each record in it. */
export function refuseRecords(file: string, problems: string[]): void {
    if (problems.length) throw new Error(`[catena] ${file}: ${problems.length} refused\n  ${problems.join('\n  ')}`);
}

/** The records of one file, checked; none when the file does not exist. */
export function loadRecords<T>(file: string, problems: (records: T[]) => string[]): T[] {
    if (!fs.existsSync(file)) return [];
    const records = JSON.parse(fs.readFileSync(file, 'utf-8')) as T[];
    refuseRecords(file, problems(records));
    return records;
}
