import { codePieces } from '../codePieces';
import type { Move } from './inPlace';
import { GOES_ON } from './listParts';
import { isBack, isNew, type UndoneChar, versionOf } from './undoneText';

/** Characters, by the places of the first and the last. */
type Stretch = Omit<Move, 'to'>;

/** The marks of a comment with nothing in it, which can be of what comes back. */
const IS_MARKS = /^[/*\s]*$/;

/**
 * The code of each statement or comment that others wrote in and that starts a
 * line, where nothing is of before the step, by its places.
 */
function theirCode(chars: readonly UndoneChar[]): number[][] {
    const { at, text } = versionOf(chars, ({ is }) => is);
    const { comments, pieces } = codePieces(text);
    const notes = comments.filter(
        ({ end, start }) => !IS_MARKS.test(text.slice(start, end)),
    );
    const starts = new Set(
        [...notes, ...pieces.filter(({ list }) => list === '')].map(
            ({ start }) => at[start],
        ),
    );
    const all: number[][] = [];
    let isOpen = false;
    let start = 0;
    for (const line of text.split('\n')) {
        const code = at
            .slice(start, start + line.length)
            .filter((i) => /\S/.test(chars[i].text));
        start += line.length + 1;
        if (code.length === 0) {
            continue;
        }
        const isStart = starts.has(code[0]);
        if (code.some((i) => chars[i].was)) {
            isOpen = false;
        } else if (isOpen && (!isStart || GOES_ON.test(chars[code[0]].text))) {
            all.at(-1)!.push(...code);
        } else if (isStart) {
            all.push(code);
            isOpen = true;
        }
    }
    return all.filter((code) => code.some((i) => isNew(chars[i])));
}

/** The whole lines that come back, together where nothing is left in between. */
function backLines(chars: readonly UndoneChar[]): Stretch[] {
    const { at, text } = versionOf(chars, ({ was }) => was);
    const runs: Stretch[] = [];
    let isOpen = false;
    chars.forEach((char, i) => {
        if (isBack(char)) {
            const first = isOpen ? runs.pop()!.first : i;
            runs.push({ first, last: i });
        }
        isOpen = isBack(char) || (isOpen && !char.is);
    });
    return runs.filter(({ first, last }) => {
        const [start, end] = [at.indexOf(first), at.indexOf(last)];
        return (
            /\S/.test(text.slice(start, end + 1)) &&
            /(?:^|\n)$/.test(text.slice(0, start)) &&
            /^.?(?:\n|$)/.test(text.slice(end))
        );
    });
}

/** Lines that come back beside a statement or amid it, where a line of it is. */
interface Beside {
    readonly back: Stretch;
    readonly theirs: Stretch;
}

/** The lines that come back where others wrote a statement, not in their place. */
function linesBeside(chars: readonly UndoneChar[]): Beside[] {
    const statements = theirCode(chars);
    // A line break that the step wrote goes with the undo.
    const isOnLine = (from: number, to: number) =>
        !chars
            .slice(from, to)
            .some(
                ({ is, stays, text, was }) =>
                    text === '\n' && is && (stays || was),
            );
    return backLines(chars).flatMap((back) => {
        const code = statements.find(
            (each) =>
                isOnLine(back.last, each[0]) &&
                isOnLine(each.at(-1)!, back.first),
        );
        return code
            ? [{ back, theirs: { first: code[0], last: code.at(-1)! } }]
            : [];
    });
}

/** What puts lines that come back amid a statement of others in front of that. */
export const linesOut = (chars: readonly UndoneChar[]): Move[] =>
    linesBeside(chars)
        .filter(
            ({ back, theirs }) =>
                theirs.first < back.first && back.first < theirs.last,
        )
        .map(({ back, theirs }) => ({ ...back, to: theirs.first }));

/** A line break that comes back, though no text had it. */
export const BREAK: UndoneChar = {
    is: false,
    isTaken: false,
    stays: true,
    text: '\n',
    was: true,
};

/**
 * Where a line break goes that comes back, by the place of the character after
 * it: between lines that do and a statement that others wrote since.
 */
export const linesApart = (chars: readonly UndoneChar[]): number[] =>
    linesBeside(chars).flatMap(({ back: { first, last }, theirs }) => {
        const [next, place] =
            theirs.first < first ? [first, first] : [last, last + 1];
        return chars[next].text === '\n' ? [] : [place];
    });

/** Has a line break go where the lines that it is for do not come back. */
export function dropBreaks(
    chars: readonly UndoneChar[],
    stays: boolean[],
): void {
    chars.forEach((char, i) => {
        if (char === BREAK) {
            stays[i] = [i - 1, i + 1].some(
                (k) => chars[k] && isBack(chars[k]) && stays[k],
            );
        }
    });
}
