import type { SourceSpan } from '../ast';
import { type CodePiece, type ListKind, pieceAt } from '../codePieces';
import {
    listParts,
    optionsOf,
    type Part,
    type PartList,
    spanOf,
} from './listParts';
import { wordsIn } from './undoneText';

/** What is known of the places in a text that someone takes theirs out of. */
export interface Places {
    /** Whether what is at an offset goes. */
    readonly goes: (at: number) => boolean;
    /** Whether others wrote it since. */
    readonly isNew: (at: number) => boolean;
    /** Whether it is there already, rather than come back. */
    readonly isThere: (at: number) => boolean;
    /** Whether some code comes back in place of what is in a span. */
    readonly isReplaced: (span: SourceSpan) => boolean;
}

export interface Theirs {
    /** Code that stays as it is, also in place of what it replaced. */
    readonly whole: readonly SourceSpan[];
    /** The braces around options that some go of. */
    readonly braces: readonly SourceSpan[];
    /** Values in them that go, as those that they took the place of come back. */
    readonly over: readonly SourceSpan[];
}

const OPERATOR = /^[-+*/%&|^<>=!]$/;
const CHOICE = /^[?:]$/;

/**
 * What stays of the text that goes, for the sake of code that others put in it
 * since. A word, an entry, a module or a statement that they wrote in is theirs,
 * with all of it. Options are only the braces around the entries in them.
 */
export function theirsIn(source: string, places: Places): Theirs {
    const { goes, isNew, isReplaced, isThere } = places;
    const { comments, parts, pieces } = listParts(source);
    const whole: SourceSpan[] = [];
    const braces: SourceSpan[] = [];
    const goesAny = (span: SourceSpan) => offsetsIn(span).some(goes);
    /** Whether others wrote what stays of some spans. */
    const isTheirs = (spans: readonly SourceSpan[]) => {
        const left = spans.flatMap(offsetsIn).filter((at) => !goes(at));
        return left.length > 0 && left.every(isNew);
    };
    const codeOf = (first: number, last: number) =>
        pieces.slice(first, last + 1).filter(({ text }) => text !== ',');

    /** Whether others put a part around code that goes, and other comes back there. */
    const isFilled = ({ first, last }: Part) => {
        const gone = pieces
            .slice(first, last + 1)
            .filter((piece) => goesAny(piece));
        return (
            gone.length > 0 &&
            ![pieces[first], pieces[last]].some(goesAny) &&
            isReplaced({ end: gone.at(-1)!.end, start: gone[0].start })
        );
    };

    /** Whether others have code of their own in the parts of a list. */
    const judge = (all: readonly Part[], kind: ListKind): boolean => {
        const isAny = all.map((part) => {
            const { first, last, lists } = part;
            const options = optionsOf(part, kind);
            const isIn = lists.map((list) =>
                judgeList(
                    list,
                    list === options && !isReplaced(spanOf(pieces, part)),
                ),
            );
            const colon = kind === '{' ? colonOf(part) : null;
            const value = colon === null ? first : colon + 1;
            const isValue =
                colon !== null &&
                goes(pieces[colon].start) &&
                isTheirs(codeOf(value, last));
            const isPart =
                isValue || (isTheirs(codeOf(first, last)) && !isFilled(part));
            if (isPart && !(options && !isReplaced(spanOf(pieces, part)))) {
                whole.push(spanOf(pieces, part));
            }
            return isPart || isIn.includes(true);
        });
        return isAny.includes(true);
    };
    /** Whether others have code in a pair of brackets, which keeps those. */
    const judgeList = (list: PartList, isOptions: boolean): boolean => {
        const { first, kind, last, parts: inside } = list;
        const ends = [pieces[first], pieces[last]];
        const head = headOf(first);
        const isIn = judge(inside, kind);
        // A method is called by its own name, whatever it is of.
        const called = codeOf(head, first - 1);
        const name = called.slice(
            called.findLastIndex(({ closes }) => closes !== undefined) + 1,
        );
        const isNamed = isTheirs(name);
        if (!ends.some(goesAny)) {
            // One that they put around older code needs what it is in too.
            const code = codeOf(first + 1, last - 1);
            return isIn && isTheirs(ends) && !isTheirs(code);
        }
        if (!isIn && !isNamed) {
            return false;
        }
        if (isOptions) {
            braces.push(...ends);
        } else {
            whole.push(spanOf(pieces, { first: head, last }));
        }
        return true;
    };
    /** Where what is called at a bracket starts, less any code that was there. */
    const headOf = (at: number) => {
        let first = at;
        for (let k = at - 1; pieces[at].text === '(' && k >= 0; k--) {
            const { closes, end, text } = pieces[k];
            const isNext =
                end === pieces[first].start || pieces[first].text === '.';
            const isWhole = /^[)\]]$/.test(text) && closes !== undefined;
            const from = isWhole ? closes : k;
            const isOld = offsetsIn(pieces[k]).some(
                (i) => !goes(i) && !isNew(i),
            );
            if (!isNext || isOld || !(isWhole || /^[\w$.]$/.test(text))) {
                break;
            }
            first = from;
            k = from;
        }
        return first;
    };
    /** Where the name of an entry ends, with its colon. */
    const colonOf = ({ first, last }: Part): number | null => {
        let k = first;
        while (k < last && /^(?:[\w$]|(['"]).*\1)$/.test(pieces[k].text)) {
            k++;
        }
        return k > first && pieces[k].text === ':' ? k : null;
    };

    /**
     * A span with the operators that go beside it, where they join it to code that
     * stays. One that is part of a choice comes with the choice.
     */
    const withOperators = (span: SourceSpan): SourceSpan => {
        const part = partAround(pieces, parts, span);
        if (!part) {
            return span;
        }
        const isLeft = (at: number) => !goesAny(pieces[at]);
        const reach = (from: number, step: 1 | -1, last: number): number => {
            let at = from;
            while (
                at !== last &&
                OPERATOR.test(pieces[at + step].text) &&
                !isLeft(at + step)
            ) {
                at += step;
            }
            for (let k = at; k !== last; k += step) {
                if (isLeft(k + step)) {
                    return at;
                }
            }
            return from;
        };
        const first = pieceAt(pieces, span.start);
        const last = pieceAt(pieces, span.end - 1);
        const [before, after] = [pieces[first - 1], pieces[last + 1]];
        const isChoice = [
            first > part.first && before,
            last < part.last && after,
        ].some((piece) => piece && CHOICE.test(piece.text) && goesAny(piece));
        return spanOf(
            pieces,
            isChoice
                ? part
                : {
                      first: reach(first, -1, part.first),
                      last: reach(last, 1, part.last),
                  },
        );
    };

    /** Whether a piece that goes is part of the value that starts at another. */
    const isValue = (k: number, first: number): boolean => {
        const piece: CodePiece | undefined = pieces[k];
        return (
            piece !== undefined &&
            goes(piece.start) &&
            !/^[,;:]$/.test(piece.text) &&
            (piece.closes === undefined
                ? !/^[)\]}]$/.test(piece.text)
                : piece.closes >= first)
        );
    };

    judge(parts, '');
    const isMixed = (span: SourceSpan) =>
        goesAny(span) && offsetsIn(span).some((at) => !goes(at) && isNew(at));
    whole.push(
        ...comments.filter((span) => isMixed(span) && isTheirs([span])),
        ...wordsIn(source).filter(
            (span) => isMixed(span) && (isTheirs([span]) || isReplaced(span)),
        ),
    );
    const over = pieces.flatMap(({ start }, k) => {
        const isAfter =
            /[^\s,;:]/.test(source.charAt(start - 1)) &&
            isNew(start - 1) &&
            !isThere(start - 1);
        let last = k;
        while (isValue(last, k)) {
            last++;
        }
        return isAfter && last > k
            ? [spanOf(pieces, { first: k, last: last - 1 })]
            : [];
    });
    return {
        braces,
        over,
        whole: whole.map((span) => withOperators(span)),
    };
}

/** The innermost part that has a span and more. */
function partAround(
    pieces: readonly CodePiece[],
    parts: readonly Part[],
    { end, start }: SourceSpan,
): Part | null {
    for (const part of parts) {
        const around = spanOf(pieces, part);
        if (around.start <= start && end <= around.end) {
            const inner = part.lists
                .map((list) => partAround(pieces, list.parts, { end, start }))
                .find((found) => found !== null);
            const isMore = around.start < start || end < around.end;
            return inner ?? (isMore ? part : null);
        }
    }
    return null;
}

const offsetsIn = ({ end, start }: SourceSpan): number[] =>
    Array.from({ length: end - start }, (_, i) => start + i);
