import { computeLineStarts } from 'typescript-7/ast/scanner';

function editorLineStarts(text: string): number[] {
    const starts = [0];
    for (const { 0: lineBreak, index } of text.matchAll(/\r\n|\n|\r/g)) {
        starts.push(index + lineBreak.length);
    }
    return starts;
}

/** Lines as the editor and LSP count them, ended by `\n`, `\r\n` or `\r`. */
export class LineIndex {
    constructor(
        readonly text: string,
        private readonly starts: readonly number[] = editorLineStarts(text),
    ) {}

    /** 0-based `{ line, character }` for UTF-16 `offset`. */
    positionAt(offset: number): { line: number; character: number } {
        const clamped = Math.max(0, Math.min(offset, this.text.length));
        let lo = 0;
        let hi = this.starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.starts[mid] <= clamped) {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        return {
            character: clamped - this.starts[lo],
            line: lo,
        };
    }

    /** UTF-16 offset for 0-based `{ line, character }`, at most the line's end. */
    offsetAt(line: number, character: number): number {
        if (line < 0) {
            return 0;
        }
        if (line >= this.starts.length) {
            return this.text.length;
        }
        const start = this.starts[line];
        const end = this.lineEnd(line);
        return Math.max(start, Math.min(start + character, end));
    }

    /** Where `line` ends, before its line break. */
    private lineEnd(line: number): number {
        if (line + 1 === this.starts.length) {
            return this.text.length;
        }
        const lastBreak = this.starts[line + 1] - 1;
        return this.text.startsWith('\r\n', lastBreak - 1)
            ? lastBreak - 1
            : lastBreak;
    }
}

/**
 * Lines as V8 and TypeScript's emitter count them: U+2028 and U+2029 end a
 * line too. Stack frames and source maps use these.
 */
export class V8LineIndex extends LineIndex {
    constructor(text: string) {
        super(text, computeLineStarts(text));
    }
}
