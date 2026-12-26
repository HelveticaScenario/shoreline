import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { TextEdit } from '../changes/changes';
import { withWritten, type Written } from '../changes/backlog';

const made = (text: string, { end, start, text: written }: TextEdit) =>
    text.slice(0, start) + written + text.slice(end);

const writtenBy = (
    author: string,
    start: number,
    text: string,
    deleted = 0,
): Written => ({ author, end: start + deleted, kind: 'typing', start, text });

const backlogOf = (edits: readonly Written[]) =>
    edits.reduce<Written[]>(
        (backlog, each) => withWritten(backlog, each, 0),
        [],
    );

describe('what is written while an update waits', () => {
    it('is one edit for each place that a performer types in', () => {
        const edits = [
            writtenBy('ana', 10, 'a'),
            writtenBy('ben', 2, 'x'),
            writtenBy('ana', 12, 'b'),
            writtenBy('ben', 3, 'y'),
            writtenBy('ana', 13, 'c', 1),
            writtenBy('ben', 20, '', 1),
            writtenBy('ben', 19, '', 1),
        ];
        expect(backlogOf(edits)).toEqual([
            writtenBy('ana', 10, 'ac'),
            writtenBy('ben', 2, 'xy'),
            writtenBy('ben', 19, '', 2),
        ]);
    });

    it('is as many edits as there are where performers type over one another', () => {
        const edits = [
            writtenBy('ana', 0, 'one'),
            writtenBy('ben', 1, 'x'),
            writtenBy('ana', 4, 's'),
        ];
        expect(backlogOf(edits)).toEqual(edits);
    });

    it('leaves the same text as every edit in turn, from each update on', () => {
        const step = fc.record({
            author: fc.constantFrom('ana', 'ben'),
            deleted: fc.nat(3),
            isMark: fc.boolean(),
            kind: fc.constantFrom<Written['kind']>('typing', 'control', 'undo'),
            place: fc.nat(1000),
            text: fc.string({ maxLength: 3 }),
        });
        void fc.assert(
            fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
                const before = '0123456789abcdef';
                let text = before;
                let backlog: Written[] = [];
                const marks = [{ at: 0, text: before }];
                for (const { deleted, isMark, place, ...each } of steps) {
                    if (isMark) {
                        marks.push({ at: backlog.length, text });
                    }
                    const start = place % (text.length + 1);
                    const end = Math.min(text.length, start + deleted);
                    const edit = { ...each, end, start };
                    text = made(text, edit);
                    backlog = withWritten(backlog, edit, marks.at(-1)!.at);
                }
                for (const mark of marks) {
                    expect(backlog.slice(mark.at).reduce(made, mark.text)).toBe(
                        text,
                    );
                }
            }),
            { numRuns: 500 },
        );
    });
});
