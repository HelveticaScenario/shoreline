import { describe, expect, it } from 'vitest';
import type { TextEdit } from '../marks';
import { holesIn } from '../holes';
import { changeBetween, settleEdit } from '../settle';

/** Settles changes made to `before`, with the caret after each or at `at`. */
function settle(before: string, changes: TextEdit[], at?: number[]) {
    let after = before;
    for (const { from, text, to } of changes.toReversed()) {
        after = after.slice(0, from) + text + after.slice(to);
    }
    let shift = 0;
    const carets = changes.map(({ from, text, to }) => {
        const caret = from + text.length + shift;
        shift += text.length - (to - from);
        return caret;
    });
    return settleEdit({ after, before, carets: at ?? carets, changes });
}

describe('settling an edit an editor made', () => {
    it('completes what was typed', () => {
        expect(settle('a: 1', [{ from: 4, text: '+', to: 4 }])).toEqual({
            isRefused: false,
            selections: [[5, 5]],
            text: 'a: 1+_',
        });
    });

    it('completes what several carets typed', () => {
        const at = [4, 9].map((from) => ({ from, text: '(', to: from }));
        expect(settle('a: f\nb: g', at)).toEqual({
            isRefused: false,
            selections: [
                [5, 5],
                [12, 12],
            ],
            text: 'a: f()\nb: g()',
        });
    });

    it('leaves an edit made away from the caret as it is', () => {
        const space = { from: 1, text: ' ', to: 1 };
        const made = settle('a = 1', [space], [0]);
        expect(made).toMatchObject({ selections: null, text: 'a  = 1' });
    });

    it('leaves brackets put around a selection', () => {
        const around = [
            { from: 3, text: '(', to: 3 },
            { from: 8, text: ')', to: 8 },
        ];
        expect(settle('a: 1 + 2', around, [9])).toMatchObject({
            selections: null,
            text: 'a: (1 + 2)',
        });
    });

    it('takes back a paste that leaves code which does not parse', () => {
        const source = 'a: $f(1)\nb: 2';
        const paste = { from: 7, text: '2 3', to: 7 };
        expect(settle(source, [paste])).toEqual({
            isRefused: true,
            selections: [[7, 7]],
            text: source,
        });
    });

    it('leaves what is typed or deleted where nothing completes it', () => {
        const cut = { from: 5, text: '', to: 6 };
        expect(settle('a: 1 + 2', [cut])).toMatchObject({ text: 'a: 1  2' });
        const typed = { from: 4, text: '#', to: 4 };
        expect(settle('a: 1', [typed])).toMatchObject({ text: 'a: 1#' });
    });

    it('lets a patch that does not parse be mended', () => {
        const made = settle('a: (1', [{ from: 5, text: ')', to: 5 }]);
        expect(made).toMatchObject({ isRefused: false, text: 'a: (1)' });
    });
});

it('finds the change between two texts', () => {
    expect(changeBetween('a: 11', 'a: 1')).toEqual({
        from: 4,
        text: '',
        to: 5,
    });
    expect(changeBetween('ab', 'axb')).toEqual({ from: 1, text: 'x', to: 1 });
});

it('finds holes, and not text, notes or parameters', () => {
    const at = (source: string) => holesIn(source).map(([start]) => start);
    expect(at('a: _ + $`_`\n// _')).toEqual([3]);
    expect(at('a: f(_, _x)')).toEqual([5]);
    expect(at('a: f((_, i) => _)')).toEqual([15]);
    expect(at('a: f(_ => 1)')).toEqual([]);
});
