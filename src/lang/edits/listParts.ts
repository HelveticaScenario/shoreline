import type { SourceSpan } from '../ast';
import {
    type CodePiece,
    type CodePieces,
    codePieces,
    type ListKind,
} from '../codePieces';
import { startsOwnStatement } from '../statementStart';

/** An entry of a list, or a statement, by the pieces that it goes from and to. */
export interface Part {
    readonly first: number;
    readonly last: number;
    /** The lists that are right in it. */
    readonly lists: readonly PartList[];
}

/** A pair of brackets with what is in it. */
export interface PartList extends Part {
    readonly kind: ListKind;
    readonly parts: readonly Part[];
}

export interface ListParts extends CodePieces {
    /** The statements of the text. */
    readonly parts: readonly Part[];
}

/** Code that goes on from the line before, and code that its line leaves open. */
export const GOES_ON = /^[.?:)\]}&|=+*/%<>,-]/;
const IS_OPEN = /[=([{?:&|+*/%<>,-]$/;

/** The entries and statements of a text, whether or not it parses. */
export function listParts(source: string): ListParts {
    const { comments, pieces } = codePieces(source);
    const closers = new Map<number, number>();
    pieces.forEach(({ closes }, k) => {
        if (closes !== undefined) {
            closers.set(closes, k);
        }
    });
    /** Whether a statement starts at a piece, rather than go on there. */
    const isStart = (k: number) => {
        const { list, start, text } = pieces[k];
        // As in recovery, code in column 0 is in no bracket that nothing closes.
        const isOwn =
            source[start - 1] === '\n' &&
            (startsOwnStatement(source, start) ||
                (list !== '' && /[\w$]/.test(text)));
        const isNext =
            !GOES_ON.test(text) &&
            !IS_OPEN.test(pieces[k - 1].text) &&
            source.slice(pieces[k - 1].end, start).includes('\n');
        return isOwn || isNext;
    };
    const partsIn = (from: number, to: number, kind: ListKind): Part[] => {
        const parts: Part[] = [];
        let first = from;
        let lists: PartList[] = [];
        const add = (last: number, next: number) => {
            if (first <= last) {
                parts.push({ first, last, lists });
            }
            first = next;
            lists = [];
        };
        for (let k = from; k <= to; k++) {
            if (kind === '' && k > first && isStart(k)) {
                add(k - 1, k);
            }
            if (pieces[k].text === (kind === '' ? ';' : ',')) {
                add(k - 1, k + 1);
            }
            const last = closers.get(k);
            if (last !== undefined) {
                const list = pieces[k].opens!;
                const inside = partsIn(k + 1, last - 1, list);
                lists.push({
                    first: k,
                    kind: list,
                    last,
                    lists: [],
                    parts: inside,
                });
                k = last;
            }
        }
        add(to, to);
        return parts;
    };
    return { comments, parts: partsIn(0, pieces.length - 1, ''), pieces };
}

/** The options that an argument is, which have entries of their own. */
export function optionsOf(part: Part, list: ListKind): PartList | null {
    const only = part.lists.at(0);
    return list === '(' && only?.kind === '{' && isSame(only, part)
        ? only
        : null;
}

const isSame = (a: Part, b: Part) => a.first === b.first && a.last === b.last;

export function spanOf(
    pieces: readonly CodePiece[],
    { first, last }: Pick<Part, 'first' | 'last'>,
): SourceSpan {
    return { end: pieces[last].end, start: pieces[first].start };
}

/** Where the statements start that start a line. */
export function statementStarts(source: string): number[] {
    const { parts, pieces } = listParts(source);
    return parts
        .map(({ first }) => pieces[first].start)
        .filter((at) => at === 0 || source[at - 1] === '\n');
}
