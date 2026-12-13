import { describe, it, expect } from 'vitest';
import { intendedText, renderingProblems } from './commentary-rendering.js';

describe('intendedText', () => {
    it('takes unescaped markers as markup and resolves escapes', () => {
        expect(intendedText('**Bede.** (*Bede ubi sup.*) As if to say.')).toBe('Bede. (Bede ubi sup.) As if to say.');
        expect(intendedText('> a lemma')).toBe('a lemma');
        expect(intendedText('## Verse 2')).toBe('Verse 2');
        expect(intendedText('**Alcuin.** to save their souls\\*.')).toBe('Alcuin. to save their souls*.');
        expect(intendedText('\\[It is said\\], and \\> and \\\\')).toBe('[It is said], and > and \\');
        expect(intendedText('See [the page](https://example.org/a) here')).toBe('See the page here');
    });
});

describe('renderingProblems (issue #85)', () => {
    it('finds nothing when every marker is read as markup', () => {
        expect(renderingProblems('> a lemma\n\n## Verse 2\n\n**Bede.** (*Bede ubi sup.*) As if to say.')).toEqual([]);
        expect(renderingProblems('See [the page](https://example.org/a) here')).toEqual([]);
    });

    it('does not take an escaped character on show for a leak', () => {
        expect(renderingProblems('**Origen.** (*Orig. 7.\\* t. xxxii.*) He said, \\*Lord,\\* and \\[so\\] on. \\]')).toEqual([]);
        expect(renderingProblems('**Chrysostom.** (*\\>*) Before, though desirous to learn')).toEqual([]);
        // Emphasis that ends on an escaped asterisk (issue #500): the asterisk shows, its markers do not
        expect(renderingProblems('**Augustine.** (*Aug. Mont. ii. 15. 4ox\\**) The Lord had taught above')).toEqual([]);
    });

    it('reports a marker the reader would see', () => {
        // Each of these the grammar leaves literal, where an importer that meant text would have escaped it
        expect(renderingProblems('**Bede.** (* Bede ubi sup. *) As if to say.')).toEqual(['block 1 shows "Bede. (* Bede ubi sup. " where the stored text means "Bede. ( Bede ubi sup. )"']);
        expect(renderingProblems('> a lemma\n\nTwo * three, and an unclosed *run')).toHaveLength(1);
        expect(renderingProblems('[x](javascript:alert(1))')).toHaveLength(1);
        expect(renderingProblems('> a lemma\nand a line that is not quoted')).toHaveLength(1);
        expect(renderingProblems('## Verse 2\nand a second line')).toHaveLength(1);
    });

    it('names the block and the place', () => {
        const [problem, ...rest] = renderingProblems('> a lemma\n\n**Bede.** As if to say.\n\n**Bede.** (*unclosed) The words go on for some way before the end.');
        expect(rest).toEqual([]);
        expect(problem).toBe('block 3 shows "Bede. (*unclosed) The w" where the stored text means "Bede. (unclosed) The wo"');
    });
});
