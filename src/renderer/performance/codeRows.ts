/** A block under a line of code, and its height in rows of code. */
export interface BlockRows {
    /** 0-based. */
    line: number;
    rows: number;
}

/**
 * Where lines of code sit once blocks stand between them, in rows one line
 * of code tall. A line reaches down to the next one, so a fractional line
 * runs through the line's text and then through the blocks under it.
 */
export class CodeRows {
    /** The row each block starts at, in the order the blocks were given. */
    readonly blockTops: readonly number[];
    /** The lines with blocks, in order: the row each is at, and its rows. */
    private readonly lines: { line: number; row: number; rows: number }[] = [];

    constructor(blocks: readonly BlockRows[]) {
        const rowsByLine = new Map<number, number>();
        const offsets = blocks.map(({ line, rows }) => {
            const above = rowsByLine.get(line) ?? 1;
            rowsByLine.set(line, above + rows);
            return above;
        });
        let added = 0;
        for (const [line, rows] of [...rowsByLine].sort(([a], [b]) => a - b)) {
            this.lines.push({ line, row: line + added, rows });
            added += rows - 1;
        }
        this.blockTops = blocks.map(
            ({ line }, i) => this.rowOf(line) + offsets[i],
        );
    }

    /** The row `line` is at. */
    rowOf(line: number): number {
        const whole = Math.floor(line);
        const last = this.lines.findLast((entry) => entry.line <= whole);
        if (last === undefined) return line;
        return last.line === whole
            ? last.row + (line - whole) * last.rows
            : last.row + last.rows + (line - last.line - 1);
    }

    /** The line at `row`. */
    lineAt(row: number): number {
        const last = this.lines.findLast((entry) => entry.row <= row);
        if (last === undefined) return row;
        const into = row - last.row;
        const line =
            into < last.rows
                ? last.line + into / last.rows
                : last.line + 1 + (into - last.rows);
        // The row of a whole line gives back that line, free of rounding error.
        const whole = Math.round(line);
        return Math.abs(line - whole) < 1e-6 ? whole : line;
    }

    /** The row nearest `topRow` that puts `line` in a view of `fullRows` from
     *  there, with as much of its blocks as fits under it. */
    topRowShowing(line: number, topRow: number, fullRows: number): number {
        const row = this.rowOf(line);
        const lowest = Math.min(row, this.rowOf(line + 1) - fullRows);
        return Math.min(row, Math.max(lowest, topRow));
    }
}
