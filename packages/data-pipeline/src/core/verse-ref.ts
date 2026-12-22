import { parseOsisId, type ParsedOsisId } from '@codex-scriptura/core';

/** A strict OSIS verse id ("John.1.14") as book, chapter and verse; anything else is an error naming the id. */
export function verseRef(osisId: string): ParsedOsisId {
    const ref = parseOsisId(osisId);
    if (!ref) throw new Error(`"${osisId}" is not a strict OSIS verse id`);
    return ref;
}
