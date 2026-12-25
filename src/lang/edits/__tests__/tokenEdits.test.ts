import { describe, expect, test } from 'vitest';
import { applyEdits, type SourceEdit } from '@shoreline/lang';
import { seededRandom } from '../../__tests__/randomPatch';
import { tokenEdits } from '../tokenEdits';

function apply(text: string, edits: SourceEdit[]): string {
    return applyEdits(text, edits).text;
}

describe('tokenEdits', () => {
    test('equal texts need no edits', () => {
        expect(tokenEdits('a\nb\n', 'a\nb\n')).toEqual([]);
    });

    test('one edit for each changed place, and none between them', () => {
        expect(tokenEdits('a  1\nkeep\nb  2\n', 'a 1\nkeep\nb 2\n')).toEqual([
            { end: 3, start: 2, text: '' },
            { end: 13, start: 12, text: '' },
        ]);
    });

    test('lines that come and go leave the others alone', () => {
        const before = 'one\ntwo\nthree\nfour\nfive\n';
        const after = 'zero\none\nthree\nfour\nnew\nfive\n';
        const edits = tokenEdits(before, after);
        expect(apply(before, edits)).toBe(after);
        expect(edits).toHaveLength(3);
        for (const { end, start } of edits) {
            expect(before.slice(start, end)).not.toMatch(/one|three|four|five/);
        }
    });

    test('never splits a CRLF', () => {
        const [edit] = tokenEdits('a\r\nb', 'a\nb');
        expect(edit).toEqual({ end: 3, start: 1, text: '\n' });
    });

    test('never splits an emoji', () => {
        const [edit] = tokenEdits('\u{1F600}', '\u{1F601}');
        expect(edit).toEqual({ end: 2, start: 0, text: '\u{1F601}' });
    });

    test('a word replaced by one like its neighbour leaves the neighbour', () => {
        expect(tokenEdits('c2 g2 c2', 'g2 g2 c2')).toEqual([
            { end: 1, start: 0, text: 'g' },
        ]);
    });

    test('the edits of any two texts turn one into the other', () => {
        const random = seededRandom(7);
        const pieces = [
            'a',
            'b',
            ' ',
            '\n',
            '\r\n',
            '\r',
            '\u{1F600}',
            '\u{1F601}',
        ];
        const text = (): string =>
            Array.from(
                { length: random(14) },
                () => pieces[random(pieces.length)],
            ).join('');
        for (let i = 0; i < 3000; i++) {
            const before = text();
            const after = text();
            const edits = tokenEdits(before, after);
            expect(apply(before, edits)).toBe(after);
            edits.slice(1).forEach(({ start }, at) => {
                expect(start).toBeGreaterThanOrEqual(edits[at].end);
            });
        }
    });
});
