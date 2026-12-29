import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TextEdit } from '../changes/changes';
import { type Made, onlyNew, together, type Written } from '../changes/backlog';
import { textOf } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { keysOf, paramResolver } from './writtenEdits';

const made = (text: string, { end, start, text: written }: TextEdit) =>
    text.slice(0, start) + written + text.slice(end);

const writtenBy = (
    author: string,
    start: number,
    text: string,
    gone = '',
): Made => ({
    author,
    end: start + gone.length,
    gone,
    kind: 'typing',
    start,
    text,
});

describe('what is written while an update waits', () => {
    it('is one edit for each place that a performer types in', () => {
        const edits = [
            writtenBy('ana', 10, 'a'),
            writtenBy('ben', 2, 'x'),
            writtenBy('ana', 12, 'b'),
            writtenBy('ben', 3, 'y'),
            writtenBy('ana', 13, 'c', 'b'),
            writtenBy('ben', 20, '', '2'),
            writtenBy('ben', 19, '', '1'),
        ];
        expect(together(edits)).toEqual([
            writtenBy('ana', 10, 'ac'),
            writtenBy('ben', 2, 'xy'),
            writtenBy('ben', 19, '', '12'),
        ]);
    });

    it('is as many edits as there are where performers type over one another', () => {
        const edits = [
            writtenBy('ana', 0, 'one'),
            writtenBy('ben', 1, 'x'),
            writtenBy('ana', 4, 's'),
        ];
        expect(together(edits)).toEqual(edits);
    });

    it('leaves the same text as every edit in turn', () => {
        const step = fc.record({
            author: fc.constantFrom('ana', 'ben'),
            deleted: fc.nat(3),
            kind: fc.constantFrom<Written['kind']>('typing', 'control', 'undo'),
            place: fc.nat(1000),
            text: fc.string({ maxLength: 3 }),
        });
        return fc.assert(
            fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
                const before = '0123456789abcdef';
                let text = before;
                const edits = steps.map(({ deleted, place, ...each }): Made => {
                    const start = place % (text.length + 1);
                    const end = Math.min(text.length, start + deleted);
                    const edit = {
                        ...each,
                        end,
                        gone: text.slice(start, end),
                        start,
                    };
                    text = made(text, edit);
                    return edit;
                });
                expect(together(edits).reduce(made, before)).toBe(text);
            }),
            { numRuns: 500 },
        );
    });
});

describe('what several performers type at once', () => {
    const PEOPLE = ['ana', 'ben', 'cy', 'dee', 'eve', 'fay'];
    const LINES = PEOPLE.map((_, i) => `v${i}: $sine('c${i}')`);
    const TRACKS = `${LINES.join('\n')}\n`;
    const LIST = `a: $mix([${LINES.map((each) => each.slice(4)).join(', ')}])\n`;

    // Each key is told again with what was typed beside it, which adds up where
    // that has others told again with it.
    it.each([
        ['tracks of their own', TRACKS, ".lpf(800).hpf($tri('c2', { fm: 3 }))"],
        ['one statement', LIST, ', { fmMode: 12, pw: 0.5, sync: $tri(3) }'],
    ])('takes as little for each key as in turn, in %s', (_, playing, code) => {
        let edits = 0;
        const timeline = new Timeline(
            { changes: [], playing, taken: [] },
            () => {
                edits++;
                return paramResolver();
            },
        );
        const places = PEOPLE.map((__, i) => `'c${i}'`);
        let most = 0;
        const keys = keysOf({ end: 0, start: 0, text: code }, true);
        for (const [n, { text }] of keys.entries()) {
            for (const [i, author] of PEOPLE.entries()) {
                const at = textOf(timeline.state).indexOf(places[i]);
                const isInside = code.startsWith(',');
                const start = at + places[i].length + (isInside ? 0 : 1) + n;
                edits = 0;
                timeline.write({
                    author,
                    end: start,
                    kind: 'typing',
                    start,
                    text,
                });
                most = Math.max(most, edits);
            }
        }
        expect(timeline.state.changes.length).toBeGreaterThan(0);
        expect(most).toBeLessThan(60);
    });
});

describe('what is new in an edit', () => {
    const newIn = (gone: string, text: string) => {
        const { gone: was, text: is } = onlyNew(
            writtenBy('ana', 0, text, gone),
        );
        return [was, is];
    };

    it('is what it adds to code that it leaves', () => {
        expect(newIn('.hpf(1)', '.hpf(1).amp(2)')).toEqual(['', '.amp(2)']);
        expect(newIn('.hpf(1)', '.amp(2).hpf(1)')).toEqual(['', '.amp(2)']);
    });

    it.each(['125', '251', '0.25', '25.5', '-25'])(
        'is all of %s, written from 25',
        (value) => {
            expect(newIn('25', value)).toEqual(['25', value]);
        },
    );
});
