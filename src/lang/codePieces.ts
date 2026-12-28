import type { SourceSpan } from './ast';
import { pieceEnd } from './brokenLines';
import { keepingLast } from './keepingLast';

/** What a bracket opens: a `{` that starts a block is no list. */
export type ListKind = '(' | '[' | '{' | '';

/** A character of code, a string or a template. */
export interface CodePiece extends SourceSpan {
    readonly text: string;
    /** The list that it is in. */
    readonly list: ListKind;
    /** The list that it opens. */
    readonly opens?: ListKind;
    /** Which piece opened the list that it closes. */
    readonly closes?: number;
}

export interface CodePieces {
    readonly pieces: readonly CodePiece[];
    readonly comments: readonly SourceSpan[];
}

const CLOSERS: Readonly<Record<string, string>> = {
    '(': ')',
    '[': ']',
    '{': '}',
};

/** Code that a value follows, so that a `{` after it starts an object. */
const OBJECT_FOLLOWS = /(?:[([{,=?&|]|(?<![\w$.])return)$/;

/** Code that the parameters of a function follow. */
const FUNCTION = /\bfunction\b[\s\w$*]*$/;

/** The code of a text without its space, whether or not it parses. */
export const codePieces = keepingLast(16, (source): CodePieces => {
    const pieces: CodePiece[] = [];
    const comments: SourceSpan[] = [];
    const open: {
        readonly at: number;
        readonly bracket: string;
        readonly list: ListKind;
    }[] = [];
    const kindOf = (bracket: string, list: ListKind): ListKind => {
        const { closes, end = 0 } = pieces.at(-1) ?? {};
        const before = source.slice(Math.max(0, end - 8), end);
        // One after a label is a block, as in `a: { }`.
        const isObject = before.endsWith(':')
            ? list !== ''
            : OBJECT_FOLLOWS.test(before);
        const { start = 0 } = pieces[closes ?? -1] ?? {};
        const isBody =
            before.endsWith('=>') ||
            FUNCTION.test(source.slice(Math.max(0, start - 40), start));
        // An argument is one, also where no comma is before it yet.
        const isArgument = /^[([]$/.test(list) && !isBody;
        return bracket === '{'
            ? isObject || isArgument
                ? '{'
                : ''
            : (bracket as '(' | '[');
    };
    let at = 0;
    while (at < source.length) {
        const end = pieceEnd(source, at);
        const text = source.slice(at, end);
        if (/^\/[*/]/.test(text)) {
            comments.push({ end, start: at });
        } else if (!/^\s/.test(text)) {
            const closed = open.findLastIndex(
                ({ bracket }) => CLOSERS[bracket] === text,
            );
            const closes = open[closed]?.at;
            if (closed !== -1) {
                // Those in it that nothing closes can hold any code.
                open.length = closed;
            }
            const list = open.at(-1)?.list ?? '';
            const opens = text in CLOSERS ? kindOf(text, list) : undefined;
            if (opens !== undefined) {
                open.push({ at: pieces.length, bracket: text, list: opens });
            }
            pieces.push({ closes, end, list, opens, start: at, text });
        }
        at = end;
    }
    return { comments, pieces };
});

/** The first piece that ends after `at`. */
export function pieceAt(
    pieces: readonly Pick<SourceSpan, 'end'>[],
    at: number,
): number {
    let [low, high] = [0, pieces.length];
    while (low < high) {
        const mid = (low + high) >> 1;
        if (pieces[mid].end > at) {
            high = mid;
        } else {
            low = mid + 1;
        }
    }
    return low;
}
