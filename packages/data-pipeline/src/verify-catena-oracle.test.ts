import { describe, it, expect } from 'vitest';
import { alignExcerpts, similarity, oracleBlocks, sameAuthor, citationAgrees, splitInlineLabels, textDifferences, differenceShape } from './verify-catena-oracle.js';

describe('Catena oracle comparison (issue #85)', () => {
    it('measures word-level similarity', () => {
        expect(similarity('In those days came John', 'In those days came John')).toBe(1);
        expect(similarity('In those days came John', 'In those days carne John')).toBeCloseTo(0.8, 2);
        expect(similarity('', '')).toBe(1);
    });

    it('lets one of ours absorb the unlabelled paragraph the transcription split off its excerpt', () => {
        const ours = [
            { author: 'Pseudo-Chrysostom', text: 'This mother of the sons of Zebedee is the same whom Mark calls Salome. Except any will say that between the time of the calling and the suffering Zebedee was dead' },
            { author: 'Chrysostom', text: 'This He says to shew either that they asked nothing spiritual' },
        ];
        const oracle = [
            { author: 'Pseudo-Chrys.', text: 'This mother of the sons of Zebedee is the same whom Mark calls Salome.' },
            { author: '?', text: 'Except any will say that between the time of the calling and the suffering Zebedee was dead' },
            { author: 'Chrys.', text: 'This He says to shew either that they asked nothing spiritual' },
        ];
        expect(alignExcerpts(ours, oracle)).toEqual([[0, 0, 0, 1], [1, 2]]);
        // the transcription ran an ID. excerpt on inside the one before: two of ours, one of the oracle's
        const twoOfOurs = [{ author: 'Augustine', text: 'Also the line of descent ought to be brought down to Joseph.' }, { author: 'Augustine', text: 'Hence then we believe that Mary was in the line of David.' }, { author: 'Jerome', text: 'Quite another matter.' }];
        const oneOfTheirs = [{ author: 'Augustine', text: 'Also the line of descent ought to be brought down to Joseph. Hence then we believe that Mary was in the line of David.' }, { author: 'Jerome', text: 'Quite another matter.' }];
        expect(alignExcerpts(twoOfOurs, oneOfTheirs)).toEqual([[1, 0, 1], [2, 1]]);
    });

    it('aligns excerpt sequences so one missed token does not shift every later comparison', () => {
        const ours = [
            { author: 'Pseudo-Chrys.', text: 'The Sun as he approaches the horizon sends out his rays' },
            { author: 'Remig.', text: 'In these words we have time place and person. Aug. Luke describes the time by the reigning sovereigns' },
            { author: 'Chrys.', text: 'But why must John thus go before Christ' },
        ];
        const oracle = [
            { author: 'Pseudo-Chrys.', text: 'The Sun as he approaches the horizon sends out his rays' },
            { author: 'Remig.', text: 'In these words we have time place and person' },
            { author: 'Aug.', text: 'Luke describes the time by the reigning sovereigns' },
            { author: 'Chrys.', text: 'But why must John thus go before Christ' },
        ];
        expect(alignExcerpts(ours, oracle)).toEqual([[0, 0], [1, 1], [-1, 2], [2, 3]]);
    });

    it('checks attribution by identity, not spelling, and citations loosely', () => {
        expect(sameAuthor('Pseudo-Chrysostom', 'Pseudo-Chrys.')).toBe(true);
        expect(sameAuthor('Gloss', 'Gloss. interlin.')).toBe(true);
        expect(sameAuthor('Augustine', 'Aug. Serm.')).toBe(true);
        expect(sameAuthor('Chrysostom', 'CHRYS')).toBe(true);
        expect(sameAuthor('Remigius', 'Rabanus')).toBe(false);
        expect(sameAuthor('Chrysostom', 'Pseudo-Chrys.')).toBe(false);
        expect(citationAgrees('Aug. De Con. Evan. ii. 6.', 'de Cons. Evan., ii, 6')).toBe(true);
        expect(citationAgrees('Hom. in Matt. xi.', 'de Cons. Evan., ii, 6')).toBe(false);
        expect(citationAgrees(undefined, 'de Cons. Evan., ii, 6')).toBe(false);
        expect(citationAgrees('anything', undefined)).toBeNull();
        expect(citationAgrees('Gloss. nonocc.', 'non occ.')).toBe(true);
        expect(citationAgrees('Chryso- logus ubi sup.', 'Chrys ologus')).toBe(true);
        expect(citationAgrees('Gloss.', 'ap. Anselm')).toBe(false);
    });

    it('takes a citation as agreeing when the two share their numbers in either numeral', async () => {
        const { citationAgrees } = await import('./verify-catena-oracle.js');
        expect(citationAgrees('Aug. Civ.De xx.5.', 'City of God, book xx, ch. 5')).toBe(true);
        expect(citationAgrees('Aug. Quast.', 'Quaest. Ev., i, 2')).toBe(false);
    });

    it('reads both transcription layouts into blocks', () => {
        const matthew = `<span style="color:green">Gospel of Matthew, Chapter 3</span><p><span style="color:red">1. In those days</span><p><span style="color:red">2. And saying</span><hr><p><span style="color:blue">Pseudo-Chrys</span>.: The Sun rises.<p>More of the same.<p><span style="color:blue">Remig</span>.: Second.<p><span style="color:green">Gospel of Matthew, Chapter 4</span>`;
        expect(oracleBlocks(matthew, 3)).toEqual([{ chapter: 3, verseStart: 1, verseEnd: 2, excerpts: [{ author: 'Pseudo-Chrys.', text: 'The Sun rises. More of the same.' }, { author: 'Remig.', text: 'Second.' }] }]);
        const cited = `<span style="color:green">Gospel of Matthew, Chapter 3</span><p><span style="color:red">1. In those days</span><hr><p><span style="color:blue">Aug</span>., de Cons. Evan., ii, 6: Luke describes the time.<p>Cassian, Collat. ix, 35: Also we should observe silence.<p>Or: this is no name.`;
        expect(oracleBlocks(cited, 3)[0].excerpts).toEqual([{ author: 'Aug.', citation: 'de Cons. Evan., ii, 6', text: 'Luke describes the time.' }, { author: 'Cassian', citation: 'Collat. ix, 35', text: 'Also we should observe silence. Or: this is no name.' }]);
        const mark = `<span style="color:green">Gospel of Mark, Chapter 4</span><p><span style="font-family:Arial">1. And he began again to teach</span><hr><p><span style="font-family:Arial;mso-bidi-font-family:" times="" new="">Chrys</span>., Hom. in Matt., 44: Which we must understand.<p><span style="font-family:Arial">Chrys</span>.: For He rouses the minds.<p><span style="font-family:Arial">Bede</span>: Now this ship.`;
        expect(oracleBlocks(mark, 4)[0].excerpts).toEqual([{ author: 'Chrys.', citation: 'Hom. in Matt., 44', text: 'Which we must understand.' }, { author: 'Chrys.', text: 'For He rouses the minds.' }, { author: 'Bede', text: 'Now this ship.' }]);
        const john = `<a name="1"><p><span style="font-weight: bold">CHAPTER I</span><p><span style="color: #ff0000">1a. In the beginning was the Word,</span><hr><p><b>CHRYS</b>. While all. <b>AUG</b>. The Greek word, as he says, <span style="color: #ff0000">In the beginning</span>, is one.<p><span style="color: #ff0000">1b. and the Word</span><hr><p><b>HILARY</b>; Years pass.<p><span style="font-weight: bold">CHAPTER II</span>`;
        expect(oracleBlocks(john, 1)).toEqual([
            { chapter: 1, verseStart: 1, verseEnd: 1, excerpts: [{ author: 'CHRYS', text: 'While all.' }, { author: 'AUG', text: 'The Greek word, as he says, In the beginning, is one.' }] },
            { chapter: 1, verseStart: 1, verseEnd: 1, excerpts: [{ author: 'HILARY', text: 'Years pass.' }] },
        ]);
    });
});

describe('the transcription\'s editorial notes', () => {
    it('leaves the editor\'s notes out of the excerpts, whether a paragraph of their own or inline', () => {
        const html = `<span style="color:green">Gospel of Matthew, Chapter 1</span><p><span style="color:red">1. The book</span><hr><p>[ed. note: This passage is from a work ascribed to Hilary.]<p><span style="color:blue">Aug</span>.: Text one [ed. note: see Enchir.] more.<p>[ed. note: a long note<p>continues here.]<p><span style="color:blue">Remig</span>.: Second.`;
        expect(oracleBlocks(html, 1)[0].excerpts).toEqual([{ author: 'Aug.', text: 'Text one more.' }, { author: 'Remig.', text: 'Second.' }]);
        expect(splitInlineLabels({ author: 'Cyril', text: 'Carried in the womb for nine months. GREEK EX. But since it happens. ID. And more. AMEN. So be it.' })).toEqual([
            { author: 'Cyril', text: 'Carried in the womb for nine months.' }, { author: 'Greek Expositor', text: 'But since it happens.' }, { author: 'Greek Expositor', text: 'And more. AMEN. So be it.' },
        ]);
        expect(splitInlineLabels({ author: 'Theophylact', text: 'Gave him also of that Sacrament. Chrys ostom: For Christ offered His Blood. The Lord: no.' })).toEqual([
            { author: 'Theophylact', text: 'Gave him also of that Sacrament.' }, { author: 'Chrysostom', text: 'For Christ offered His Blood. The Lord: no.' },
        ]);
    });
});

describe('text review classification and the page queue', () => {
    it('accepts only mechanical differences as benign', async () => {
        const { classifyText, reviewQueue } = await import('./verify-catena-oracle.js');
        expect(classifyText('In those days came John', 'In those days came John')).toBe('exact');
        expect(classifyText('the remem- brance of his mercy; and', 'the remembrance of His mercy, and')).toBe('benign-ocr');
        expect(classifyText('a ﬁre of judgment', 'a fire of judgment [p. 92]')).toBe('benign-ocr');
        // The transcription modernises the English; that is its change, not the scan's
        expect(classifyText('he shews that he sorrows', 'he shows that he sorrows')).toBe('benign-ocr');
        expect(classifyText('Ye know that He hath the Lord\u2019s word, and cometh', 'You know that He has the Lord\u00e2\u20ac\u2122s word, and comes')).toBe('benign-ocr');
        expect(classifyText('he sees that he sorrows', 'he shows that he sorrows')).toBe('lexical');
        expect(classifyText('not to them that believe', 'to them that believe')).toBe('lexical');
        expect(classifyText('the Father loves the Son', 'the Father loves the Son [ed. note: see Enchir. 68]')).toBe('benign-ocr');
        // A spelling variant is the same word; a change of number or of letters is not, however small
        expect(classifyText('he marvelled at their labours and offence', 'he marveled at their labors and offense')).toBe('benign-ocr');
        expect(classifyText('all these things he commands', 'all these thing he command')).toBe('lexical');
        expect(classifyText('cut it of; stil he did sufer', 'cut it off; still he did suffer')).toBe('lexical');
        expect(classifyText('as he saith, so he believeth', 'as he said, so he believes')).toBe('benign-ocr');
        // Different words that looser rules took for spellings of one: "our" read as "or", a dropped -est, one "say"
        expect(classifyText('four', 'for')).toBe('lexical');
        expect(classifyText('forest', 'for')).toBe('lexical');
        expect(classifyText('lowest', 'low')).toBe('lexical');
        expect(classifyText('the king said', 'the king says')).toBe('lexical');
        expect(classifyText('the filling', 'the filing')).toBe('lexical');
        expect(classifyText('a tire', 'a tier')).toBe('lexical');
        expect(classifyText('he saith', 'he says')).toBe('benign-ocr');
        expect(classifyText('thou gavest and knowest', 'you gave and know')).toBe('benign-ocr');
        const q = reviewQueue([
            { id: 'a#1', page: '', kind: 'text', detail: 'x: similarity 0.950;', item: 'i', leaf: 5 },
            { id: 'b', page: '', kind: 'missing-excerpt', detail: '', item: 'i', leaf: 9 },
            { id: 'c#2', page: '', kind: 'text', detail: 'x: similarity 0.400;', item: 'i', leaf: 7 },
            { id: 'd#1', page: '', kind: 'author', detail: '', item: 'i', leaf: 6 },
        ]);
        expect(q.map((g) => g.leaf)).toEqual([9, 7, 6, 5]);
    });
});

describe('difference shapes', () => {
    const shapes = (ours: string, oracle: string) => {
        const a = ours.split(' '), b = oracle.split(' ');
        return textDifferences(a, b).map((d) => differenceShape(d, a.length, b.length));
    };

    it('takes a run only the comparison has, inside the excerpt, for a suspected omission', () => {
        expect(shapes('he went up into the mountain', 'he went up and when he was set into the mountain')).toEqual(['suspected-omission']);
        expect(textDifferences('a b'.split(' '), 'a w x y z b'.split(' '))).toEqual([{ at: 1, bt: 1, ours: [], oracle: ['w', 'x', 'y', 'z'] }]);
    });

    it('takes the same run at either edge for a difference of division', () => {
        expect(shapes('he went up', 'and it came to pass he went up')).toEqual(['boundary']);
        expect(shapes('he went up', 'he went up into a high mountain')).toEqual(['boundary']);
    });

    it('does not take short or two-sided differences for omissions', () => {
        expect(shapes('he went up the mountain', 'he went up into the mountain')).toEqual(['words-only-in-comparison']);
        expect(shapes('he went tip the mountain', 'he went up the mountain')).toEqual(['word']);
        expect(shapes('he went up in to the mountain', 'he went up into the mountain')).toEqual(['spacing']);
        expect(shapes('see chap 14 above', 'see chap 15 above')).toEqual(['reference']);
        expect(shapes('a b c d e f', 'a p q r s f')).toEqual(['reworded-run']);
        expect(shapes('a w x y z b', 'a b')).toEqual(['run-only-in-ours']);
    });
});

describe('findings on a verse range the edition prints as two blocks', () => {
    it('name the entry each excerpt was read in, and its leaf', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { verify } = await import('./verify-catena-oracle.js');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        fs.writeFileSync(path.join(dir, 'CAMatthew.htm'), `<span style="color:green">Gospel of Matthew, Chapter 1</span><p><span style="color:red">1. The book</span><hr><p><span style="color:blue">Aug</span>.: The first excerpt has these words.<p><span style="color:blue">Remig</span>.: The second excerpt has its own words.<p><span style="color:blue">Bede</span>.: The third excerpt speaks of the generation of Christ.`);
        const entries = [
            { id: 'catena-matt-1-1', startRef: 'Matt.1.1', endRef: 'Matt.1.1', content: '> The book\n\n**Augustine.** The first excerpt has these words.', source: { item: 'scan', leafStart: 10, leafEnd: 11 } },
            { id: 'catena-matt-1-1_2', startRef: 'Matt.1.1', endRef: 'Matt.1.1', content: '> The book\n\n**Remigius.** The second excerpt has its own words.\n\n**Bede.** The third excerpt tells of the generation of Christ.', source: { item: 'scan', leafStart: 12, leafEnd: 13 } },
        ];
        const review = { 'catena-matt-1-1': { item: 'scan', excerptLeaves: [10] }, 'catena-matt-1-1_2': { item: 'scan', excerptLeaves: [12, 13] } };
        try {
            const { findings } = verify(entries, dir, review);
            expect(findings.map((f) => ({ id: f.id, kind: f.kind, item: f.item, leaf: f.leaf }))).toEqual([{ id: 'catena-matt-1-1_2#2', kind: 'text', item: 'scan', leaf: 13 }]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('link to the scan of the entry each excerpt was read in, never the first block\'s', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { verify, reviewQueue } = await import('./verify-catena-oracle.js');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        fs.writeFileSync(path.join(dir, 'CAMatthew.htm'), `<span style="color:green">Gospel of Matthew, Chapter 1</span><p><span style="color:red">1. The book</span><hr><p><span style="color:blue">Aug</span>.: The first excerpt has these words.<p><span style="color:blue">Remig</span>.: The second excerpt has its own words.<p><span style="color:blue">Bede</span>.: The third excerpt speaks of the generation of Christ.`);
        const entries = [
            { id: 'catena-matt-1-1', startRef: 'Matt.1.1', endRef: 'Matt.1.1', content: '> The book\n\n**Augustine.** The first excerpt has those words.', source: { item: 'scan', leafStart: 10, leafEnd: 11, pageStart: '1', pageEnd: '2' } },
            { id: 'catena-matt-1-1_2', startRef: 'Matt.1.1', endRef: 'Matt.1.1', content: '> The book\n\n**Remigius.** The second excerpt has its own words.\n\n**Bede.** The third excerpt tells of the generation of Christ.', source: { item: 'scan', leafStart: 12, leafEnd: 13, pageStart: '3', pageEnd: '4' } },
        ];
        const review = { 'catena-matt-1-1': { item: 'scan', excerptLeaves: [10] }, 'catena-matt-1-1_2': { item: 'scan', excerptLeaves: [12, 13] } };
        try {
            const { findings } = verify(entries, dir, review);
            expect(findings.map((f) => [f.id, f.leaf, f.page])).toEqual([
                ['catena-matt-1-1#1', 10, 'https://archive.org/details/scan/page/n10 (p. 1-2)'],
                ['catena-matt-1-1_2#2', 13, 'https://archive.org/details/scan/page/n12 (p. 3-4)'],
            ]);
            expect(reviewQueue(findings).map((g) => g.url)).toEqual(['https://archive.org/details/scan/page/n10', 'https://archive.org/details/scan/page/n13']);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('an excerpt the transcription has and ours lacks, in a range the edition prints as two blocks', () => {
    it('is filed under the block it stands in there, or that of the excerpt before it, not always the first', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { verify } = await import('./verify-catena-oracle.js');
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        let dir = root;
        const chain = (...names: string[]) => names.map((n) => `<p><span style="color:blue">${n}</span>.: ${text[n]}`).join('');
        const text: Record<string, string> = { Aug: 'The first excerpt has these words.', Remig: 'A second one speaks of other things entirely.', Hilary: 'Our reading of the page lost this Father and all he says.', Bede: 'The last tells of the generation of Christ.' };
        const transcription = (...blocks: string[][]) => fs.writeFileSync(path.join((dir = fs.mkdtempSync(path.join(root, 't-'))), 'CAMatthew.htm'), `<span style="color:green">Gospel of Matthew, Chapter 1</span>${blocks.map((names) => `<p><span style="color:red">1. The book</span><hr>${chain(...names)}`).join('')}`);
        const block = (id: string, leaf: number, ...excerpts: string[]) => ({ id, startRef: 'Matt.1.1', endRef: 'Matt.1.1', content: ['> The book', ...excerpts].join('\n\n'), source: { item: 'scan', leafStart: leaf, leafEnd: leaf + 1, pageStart: String(leaf), pageEnd: String(leaf + 1) } });
        const aug = `**Augustine.** ${text.Aug}`, remig = `**Remigius.** ${text.Remig}`, bede = `**Bede.** ${text.Bede}`;
        const missing = (first: string[], second: string[]) => verify([block('catena-matt-1-1', 10, ...first), block('catena-matt-1-1_2', 12, ...second)], dir, { 'catena-matt-1-1': { item: 'scan', excerptLeaves: first.map(() => 10) }, 'catena-matt-1-1_2': { item: 'scan', excerptLeaves: second.map(() => 12) } })
            .findings.map((f) => [f.kind, f.id, f.leaf, f.page]);
        try {
            // One block there: the excerpt before it decides
            transcription(['Aug', 'Remig', 'Hilary', 'Bede']);
            expect(missing([aug], [remig, bede])).toEqual([['missing-excerpt', 'catena-matt-1-1_2#oracle3', 12, 'https://archive.org/details/scan/page/n12 (p. 12-13)']]);
            expect(missing([aug, remig], [bede])).toEqual([['missing-excerpt', 'catena-matt-1-1#oracle3', 10, 'https://archive.org/details/scan/page/n10 (p. 10-11)']]);
            // Two blocks there, as in the edition: the first excerpt of the second block is missing from the second
            transcription(['Aug', 'Remig'], ['Hilary', 'Bede']);
            expect(missing([aug, remig], [bede])).toEqual([['missing-excerpt', 'catena-matt-1-1_2#oracle3', 12, 'https://archive.org/details/scan/page/n12 (p. 12-13)']]);
            // And the last of the first block from the first
            transcription(['Aug', 'Remig', 'Hilary'], ['Bede']);
            expect(missing([aug, remig], [bede])).toEqual([['missing-excerpt', 'catena-matt-1-1#oracle3', 10, 'https://archive.org/details/scan/page/n10 (p. 10-11)']]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('a passage over a chapter end (issue #541)', () => {
    it('is compared once with the transcription\'s blocks in both chapters, and counted in both chapters\' boundaries', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { verify } = await import('./verify-catena-oracle.js');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        // As the transcription has it: 15:39 a block of its own with nothing under it, the chain under 16:1-4
        fs.writeFileSync(path.join(dir, 'CAMatthew.htm'), `<span style="color:green">Gospel of Matthew, Chapter 15</span><p><span style="color:red">38. And they that did eat</span><hr><p><span style="color:blue">Bede</span>.: The palm of their eternal reward.<p><span style="color:red">39. And he sent away the multitude</span><hr>`
            + `<span style="color:green">Gospel of Matthew, Chapter 16</span><p><span style="color:red">1. The Pharisees also</span><p><span style="color:red">4. A wicked and adulterous generation</span><hr><p><span style="color:blue">Chrys</span>.: As the Lord sent the multitudes away after the miracle.<p><span style="color:blue">Aug</span>.: Mark says Dalmanutha; no doubt the same place.<p><span style="color:red">5. And when his disciples</span><hr><p><span style="color:blue">Gloss</span>.: As the Lord had left the Pharisees.`);
        const entries = [
            { id: 'catena-matt-15-38', startRef: 'Matt.15.38', endRef: 'Matt.15.38', content: '> And they that did eat\n\n**Bede.** The palm of their eternal reward.', source: { item: 'scan', leafStart: 179, leafEnd: 180 } },
            { id: 'catena-matt-15-39-16-4', startRef: 'Matt.15.39', endRef: 'Matt.16.4', content: '> And he sent away the multitude. The Pharisees also\n\n**Chrysostom.** As the Lord sent the multitudes away after the miracle.\n\n**Augustine.** Mark says Dalmanutha; no doubt the same place.', source: { item: 'scan', leafStart: 180, leafEnd: 181 } },
            { id: 'catena-matt-16-5', startRef: 'Matt.16.5', endRef: 'Matt.16.5', content: '> And when his disciples\n\n**Gloss.** As the Lord had left the Pharisees.', source: { item: 'scan', leafStart: 181, leafEnd: 181 } },
        ];
        const review = { 'catena-matt-15-38': { item: 'scan', excerptLeaves: [179] }, 'catena-matt-15-39-16-4': { item: 'scan', excerptLeaves: [180, 181] }, 'catena-matt-16-5': { item: 'scan', excerptLeaves: [181] } };
        try {
            const pairs: string[] = [];
            const { findings, summary } = verify(entries, dir, review, (p) => pairs.push(`${p.id} ${p.kind}`), () => ({ 15: 39, 16: 28 }));
            expect(findings).toEqual([]);
            expect(summary).toMatchObject({ excerptsCompared: 4, exact: 4 });
            expect(pairs).toEqual(['catena-matt-15-38#1 exact', 'catena-matt-15-39-16-4#1 exact', 'catena-matt-15-39-16-4#2 exact', 'catena-matt-16-5#1 exact']);
            // The chapter lengths are read once for the Gospel, however many chapters and entries ask for them
            let reads = 0;
            verify(entries, dir, review, undefined, () => { reads++; return { 15: 39, 16: 28 }; });
            expect(reads).toBe(1);
            // A passage the transcription does not end where ours does is still a boundary finding, in the chapter where they differ
            const short = verify([entries[0], { ...entries[1], endRef: 'Matt.16.3' }, entries[2]], dir, review, undefined, () => ({ 15: 39, 16: 28 })).findings;
            expect(short.map((f) => [f.kind, f.id, f.detail])).toEqual([['no-oracle-block', 'catena-matt-15-39-16-4', ''], ['block-boundaries', 'Matt.16', 'ours 1-3 5-5 | oracle 1-4 5-5']]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('a passage whose range is wider than its printed lemma (issue #546)', () => {
    it('is compared by the verses its lemma prints, as the transcription sets them', async () => {
        const fs = await import('node:fs');
        const os = await import('node:os');
        const path = await import('node:path');
        const { verify } = await import('./verify-catena-oracle.js');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catena-oracle-'));
        fs.writeFileSync(path.join(dir, 'CAMatthew.htm'), `<span style="color:green">Gospel of Matthew, Chapter 5</span><p><span style="color:red">14. Ye are the light of the world</span><hr><p><span style="color:blue">Gloss</span>.: As the doctors by their good conversation.<p><span style="color:blue">Hilary</span>.: He instructs the Apostles to shine.<p><span style="color:red">17. Think not that I am come</span><hr><p><span style="color:blue">Gloss</span>.: Having now exhorted His hearers.`);
        const entries = [
            { id: 'catena-matt-5-14-16', startRef: 'Matt.5.14', endRef: 'Matt.5.16', lemmaRange: { startRef: 'Matt.5.14', endRef: 'Matt.5.14' }, content: '> Ye are the light of the world\n\n**Gloss.** As the doctors by their good conversation.\n\n**Hilary.** He instructs the Apostles to shine.', source: { item: 'scan', leafStart: 185, leafEnd: 188 } },
            { id: 'catena-matt-5-17', startRef: 'Matt.5.17', endRef: 'Matt.5.17', content: '> Think not that I am come\n\n**Gloss.** Having now exhorted His hearers.', source: { item: 'scan', leafStart: 188, leafEnd: 189 } },
        ];
        const review = { 'catena-matt-5-14-16': { item: 'scan', excerptLeaves: [185, 188] }, 'catena-matt-5-17': { item: 'scan', excerptLeaves: [188] } };
        try {
            const { findings, summary } = verify(entries, dir, review);
            expect(findings).toEqual([]);
            expect(summary).toMatchObject({ excerptsCompared: 3, exact: 3 });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
