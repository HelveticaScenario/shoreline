/** Reading source text: its lines, and the code between its comments. */
import type { Comment, SourceSpan } from '../ast';

/** A regular expression's source for a comment. */
export const COMMENT = String.raw`/\*[^]*?\*/|//.*`;

/** The group keeps comments in `split` output. */
const COMMENTS = new RegExp(`(${COMMENT})`);

/** `text` with its code parts mapped and its comments kept as written. */
export function mapCode(text: string, map: (code: string) => string): string {
    return text
        .split(COMMENTS)
        .map((part, i) => (i % 2 === 1 ? part : map(part)))
        .join('');
}

export function withoutComments(text: string): string {
    return text
        .split(COMMENTS)
        .filter((_, i) => i % 2 === 0)
        .join('');
}

/** Where `char` is in `[from, to)`, outside comments, or -1. */
export function indexInCode(
    source: string,
    char: string,
    from: number,
    to: number,
): number {
    let at = from;
    for (const [i, part] of source.slice(from, to).split(COMMENTS).entries()) {
        const found = i % 2 === 1 ? -1 : part.indexOf(char);
        if (found >= 0) {
            return at + found;
        }
        at += part.length;
    }
    return -1;
}

/** What is before `pos` on its line. */
export function lineHead(source: string, pos: number): string {
    const before = source.slice(0, pos);
    const lineBreak = Math.max(
        before.lastIndexOf('\n'),
        before.lastIndexOf('\r'),
    );
    return before.slice(lineBreak + 1);
}

/** Offset of the line break that ends the line at `pos`, or of the end. */
export function lineEnd(source: string, pos: number): number {
    const length = source.slice(pos).search(/[\r\n]/);
    return length < 0 ? source.length : pos + length;
}

/**
 * The source's line break. Inserted text uses it verbatim so an editor
 * model normalizes nothing and offsets into the inserted text stay exact.
 */
export function eolOf(source: string): string {
    return /\r\n|\n|\r/.exec(source)?.[0] ?? '\n';
}

/** Leading whitespace of the line containing `pos`. */
export function indentAt(source: string, pos: number): string {
    const line = lineHead(source, lineEnd(source, pos));
    return /^[ \t]*/.exec(line)![0];
}

/** How many columns `text` takes up. */
export function columns(text: string, tabWidth: number): number {
    return Array.from(text.replaceAll('\t', ' '.repeat(tabWidth))).length;
}

/** `span` less the space and comments at its ends. */
export function trimmed(
    text: string,
    comments: readonly Comment[],
    span: SourceSpan,
): SourceSpan {
    let { end, start } = span;
    while (true) {
        while (start < end && /\s/.test(text[start])) {
            start++;
        }
        while (start < end && /\s/.test(text[end - 1])) {
            end--;
        }
        const first = comments.find((c) => c.start === start && c.end <= end);
        const last = comments.find((c) => c.end === end && c.start >= start);
        if (!first && !last) {
            return { end, start };
        }
        if (first) {
            start = first.end;
        } else if (last) {
            end = last.start;
        }
    }
}
