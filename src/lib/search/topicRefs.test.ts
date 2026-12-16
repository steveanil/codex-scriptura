import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Topic } from '@codex-scriptura/core';
import { topicRefHref } from './topicRefs';

describe('topicRefHref', () => {
    it('links a verse reference to its verse', () => {
        expect(topicRefHref('Ruth.1.16')).toBe('/read?book=Ruth&chapter=1#verse-16');
    });

    it('links a range to its first verse', () => {
        expect(topicRefHref('Exod.6.16-Exod.6.20')).toBe('/read?book=Exod&chapter=6#verse-16');
    });

    it('links a whole-chapter reference to the chapter with no anchor', () => {
        expect(topicRefHref('Ruth.1')).toBe('/read?book=Ruth&chapter=1');
    });

    it('returns null for a reference it cannot resolve', () => {
        expect(topicRefHref('')).toBeNull();
        expect(topicRefHref('Ruth')).toBeNull();
        expect(topicRefHref('Gen.1.1a')).toBeNull();
        expect(topicRefHref('not a ref')).toBeNull();
    });
});

// The built topical index is gitignored, so this runs wherever the data
// pipeline has run and skips cleanly elsewhere (CI has no data).
const topicsPath = path.resolve(import.meta.dirname, '../../../static/data/naves-topics.json');
const available = fs.existsSync(topicsPath);

describe.runIf(available)('topicRefHref over naves-topics.json', () => {
    // Guarded: a skipped describe body still executes during collection.
    const topics: Topic[] = available ? JSON.parse(fs.readFileSync(topicsPath, 'utf-8')) : [];
    const refs = topics.flatMap((t) => t.sections.flatMap((s) => s.entries.flatMap((e) => e.refs)));

    it('links every reference to a book and chapter', () => {
        expect(refs.length).toBeGreaterThan(0);
        // Collected rather than one expect per ref: there are ~78,000
        const bad = refs
            .map((r) => ({ osis: r.osis, href: topicRefHref(r.osis) }))
            .filter(({ href }) => !href || !/^\/read\?book=[^&#]+&chapter=\d+(#verse-\d+)?$/.test(href));
        expect(bad).toEqual([]);
    });

    it('links every whole-chapter reference without a verse anchor', () => {
        const chapterRefs = refs.filter((r) => /^[^.]+\.\d+$/.test(r.osis.split('-')[0]));
        expect(chapterRefs.length).toBeGreaterThan(0);
        const anchored = chapterRefs.filter((r) => topicRefHref(r.osis)?.includes('#'));
        expect(anchored).toEqual([]);
    });
});
