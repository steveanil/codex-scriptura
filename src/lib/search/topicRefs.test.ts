import { describe, expect, it } from 'vitest';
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
