import { describe, expect, it } from 'vitest';
import { CodeRows } from './codeRows';

describe('CodeRows', () => {
    it('puts each line on its own row when there are no blocks', () => {
        const rows = new CodeRows([]);
        expect(rows.rowOf(3.5)).toBe(3.5);
        expect(rows.lineAt(3.5)).toBe(3.5);
    });

    it('moves the lines after a block down by its height', () => {
        const rows = new CodeRows([
            { line: 4, rows: 2 },
            { line: 1, rows: 3 },
        ]);
        expect([0, 1, 2, 4, 5, 6].map((line) => rows.rowOf(line))).toEqual([
            0, 1, 5, 7, 10, 11,
        ]);
    });

    it('stacks the blocks of one line in the order given', () => {
        const rows = new CodeRows([
            { line: 4, rows: 2 },
            { line: 1, rows: 3 },
            { line: 1, rows: 5 },
        ]);
        expect(rows.blockTops).toEqual([13, 2, 5]);
    });

    it('runs a fractional line through its text and its blocks', () => {
        const rows = new CodeRows([{ line: 1, rows: 3 }]);
        expect(rows.rowOf(1.5)).toBe(3);
        expect(rows.lineAt(3)).toBe(1.5);
    });

    it('finds the line of every row', () => {
        const rows = new CodeRows([
            { line: 0, rows: 1.5 },
            { line: 2, rows: 4 },
            { line: 3, rows: 2 },
        ]);
        for (let line = 0; line < 6; line += 0.25) {
            expect(rows.lineAt(rows.rowOf(line))).toBeCloseTo(line, 9);
        }
    });
});
