import { apart, COMMA } from './apart';
import { BREAK, linesApart, linesOut } from './backLines';
import { doubledBraces } from './doubledBraces';
import { type Move, moved, movesIn } from './inPlace';
import { goesOn, goesOnFrom } from './strays';
import { isBack, isNew, isPassing, type UndoneChar } from './undoneText';

export interface Retold {
    readonly chars: readonly UndoneChar[];
    /** Where each of them is among all of the characters, if it is one of them. */
    readonly at: readonly (number | null)[];
    /** What of all the characters is in another place in these. */
    readonly moves: readonly Move[];
}

/**
 * What undoing a step finds, less what makes no difference to it: what others
 * took out and wrote again right beside it is as if it had been there all along,
 * and so are options whose braces they wrote again. What the step moved is where
 * it moved it, if others changed it there. What comes back is beside what took
 * its place, and two options that nothing keeps apart have a comma between them,
 * which is gone. Lines that come back are beside a statement that others wrote
 * there, with a line break between.
 */
export function retold(all: readonly UndoneChar[]): Retold {
    const doubled = doubledBraces(all);
    const at = [...all.keys()].filter(
        (i) => !doubled.has(i) && !all[i].isOlder,
    );
    const { chars: told, from } = remade(all, at);
    const left = lessMoves(writtenOver(told));
    const moves = [...movesIn(left), ...linesOut(left)];
    const chars = moved(left, moves);
    const [commas, breaks] = [apart(chars), linesApart(chars)];
    /** Some of what is at each place, with what is not of `all` in between. */
    const withMarks = <T>(own: readonly T[], comma: T, lineBreak: T): T[] =>
        own.flatMap((each, i) => [
            ...(commas.includes(i) ? [comma] : []),
            ...(breaks.includes(i) ? [lineBreak] : []),
            each,
        ]);
    return {
        at: withMarks<number | null>(moved(from, moves), null, null),
        chars: withMarks(chars, COMMA, BREAK),
        moves: moves.map(({ first, last, to }) => ({
            first: from[first],
            last: from[last],
            to: from[to],
        })),
    };
}

/**
 * What others wrote since the step began, that it wrote over and they wrote over
 * again, is as what was there before: it does not come back beside that.
 */
function writtenOver(chars: readonly UndoneChar[]): UndoneChar[] {
    const told = [...chars];
    // What others wrote only for a while is not between any two others.
    const places = [...chars.keys()].filter((i) => !isPassing(chars[i]));
    const seen = places.map((i) => chars[i]);
    for (const run of runsOf(seen, (c) => isNew(c) || c.isTaken)) {
        const isOver =
            run.some((i) => seen[i].isTaken) &&
            run.some((i) => isTheirs(seen[i]));
        const over = isOver ? run : olderIn(seen, run);
        over.filter((i) => isNew(seen[i]) && !seen[i].is)
            .filter((i) => !isPartOfGone(chars, places[i]))
            .forEach((i) => (told[places[i]] = { ...seen[i], was: true }));
    }
    return told;
}

/** Whether what is at a place is of an option or a call that the step wrote and took out. */
function isPartOfGone(chars: readonly UndoneChar[], place: number): boolean {
    const code = chars
        .slice(0, place)
        .findLast((c) => /\S/.test(c.text) && !isNew(c) && !c.isTaken);
    return code !== undefined && isPassing(code) && /[:=([{]/.test(code.text);
}

/**
 * What a step wrote over before the last value that it wrote over, where it and
 * others changed one value in turns.
 */
function olderIn(
    chars: readonly UndoneChar[],
    run: readonly number[],
): readonly number[] {
    const isValue = ({ text }: UndoneChar) => /[\w$.'"`-]/.test(text);
    const isGoing = (char: UndoneChar | undefined) =>
        char !== undefined &&
        char.is &&
        !char.stays &&
        !char.was &&
        isValue(char);
    if (!run.every((i) => isValue(chars[i]))) {
        return [];
    }
    if (isGoing(chars[run.at(-1)! + 1])) {
        const last = run.findLastIndex((i) => chars[i].isTaken);
        return run.slice(0, Math.max(last, 0));
    }
    const first = run.findIndex((i) => chars[i].isTaken);
    return first !== -1 && isGoing(chars[run[0] - 1])
        ? run.slice(first + 1)
        : [];
}

/** Whether others took out a character that was there before the step. */
const isLost = ({ is, stays, was }: UndoneChar) => was && !is && !stays;

const TAKEN_OUT: readonly {
    /** What others took out: what the step wrote, what was there, or their own. */
    readonly isGone: (char: UndoneChar) => boolean;
    /** What the same code is that they wrote since. */
    readonly again: (char: UndoneChar) => Partial<UndoneChar>;
    /** Whether they can have taken some of that out again. */
    readonly isPart?: boolean;
    /** Whether it is both of what the step wrote and of what was there. */
    readonly isBoth?: boolean;
    /** Whether it can have one bracket of a pair. */
    readonly isOdd?: boolean;
}[] = [
    {
        again: ({ isTaken }) => (isTaken ? { stays: false } : { was: true }),
        isBoth: true,
        isGone: (char) => char.isTaken || isLost(char),
    },
    { again: () => ({ stays: false }), isGone: ({ isTaken }) => isTaken },
    {
        again: () => ({ stays: false }),
        isGone: ({ isTaken }) => isTaken,
        isPart: true,
    },
    { again: () => ({ was: true }), isGone: isLost, isOdd: true },
    { again: () => ({}), isGone: isPassing },
];

/** Whether others wrote a character since, which is still there. */
const isTheirs = (char: UndoneChar) => char.is && isNew(char);

/**
 * The characters of all that are `among` some places, less what others took out
 * and wrote again right beside it, which is as that was, and where each is from.
 */
export function remade(
    all: readonly UndoneChar[],
    among: readonly number[] = [...all.keys()],
): { readonly chars: UndoneChar[]; readonly from: number[] } {
    const told = among.map((i) => all[i]);
    const gone = new Set<number>();
    for (const { again, isBoth, isGone, isOdd, isPart = false } of TAKEN_OUT) {
        // What others wrote only for a while is not between any two others.
        const places = [...told.keys()].filter(
            (i) =>
                !gone.has(i) &&
                (isPart || isGone(told[i]) || !isPassing(told[i])),
        );
        const seen = places.map((i) => told[i]);
        let from = 0;
        const same = runsOf(seen, isGone).flatMap((run) => {
            const taken = run.filter((i) => seen[i].isTaken).length;
            if (isBoth && (taken === 0 || taken === run.length)) {
                return [];
            }
            const isAgain = (start: number) => {
                const news = seen.slice(start, start + run.length);
                return (
                    news.length === run.length &&
                    news.some(isTheirs) &&
                    news.every(
                        (char, k) =>
                            (isTheirs(char) || (isPart && isPassing(char))) &&
                            char.text === seen[run[k]].text,
                    )
                );
            };
            const at = [run[0] - run.length, run.at(-1)! + 1].find(
                (start) => start >= from && isAgain(start),
            );
            if (at === undefined) {
                return [];
            }
            from = at + run.length;
            return [
                {
                    run: run.map((i) => places[i]),
                    to: run.map((_, k) => places[at + k]),
                },
            ];
        });
        // One bracket of a pair that the step wrote is not the pair.
        const textOf = ({ run }: (typeof same)[number]) =>
            run.map((i) => told[i].text).join('');
        for (const { run, to } of isOdd ? same : pairedOf(same, textOf)) {
            run.forEach((i, k) => {
                gone.add(i);
                if (isTheirs(told[to[k]])) {
                    told[to[k]] = { ...told[to[k]], ...again(told[i]) };
                }
            });
        }
    }
    const isLeft = (_: unknown, i: number) => !gone.has(i);
    return { chars: told.filter(isLeft), from: among.filter(isLeft) };
}

const OPENS: Readonly<Record<string, string>> = {
    ')': '(',
    ']': '[',
    '}': '{',
};

/** Those of some code, in order, that have both of each pair of brackets. */
function pairedOf<T>(all: readonly T[], textOf: (code: T) => string): T[] {
    const odd = new Set<T>();
    const open: { bracket: string; code: T }[] = [];
    for (const code of all) {
        for (const bracket of textOf(code).match(/[()[\]{}]/g) ?? []) {
            const opens = OPENS[bracket];
            if (opens === undefined) {
                open.push({ bracket, code });
                continue;
            }
            const at = open.findLastIndex((each) => each.bracket === opens);
            // Those between the two have no end.
            const [, ...inside] = at === -1 ? [] : open.splice(at);
            inside.forEach((each) => odd.add(each.code));
            if (at === -1) {
                odd.add(code);
            }
        }
    }
    open.forEach(({ code }) => odd.add(code));
    const left = all.filter((code) => !odd.has(code));
    return odd.size === 0 ? left : pairedOf(left, textOf);
}

function lessMoves(chars: UndoneChar[]): UndoneChar[] {
    const isWritten = ({ is, isTaken, stays, was }: UndoneChar) =>
        isTaken || (is && !was && !stays);
    const textOf = (at: readonly number[]) =>
        at.map((i) => chars[i].text).join('');
    const codeOf = (at: readonly number[]) =>
        textOf(at).replace(/^[\s,]+|[\s,]+$/g, '');
    const places = [...chars.keys()].filter((i) => !isPassing(chars[i]));
    const seen = places.map((i) => chars[i]);
    const runsIn = (has: (char: UndoneChar) => boolean) =>
        runsOf(seen, has).map((run) => run.map((i) => places[i]));
    const backs = runsIn(isBack);
    if (backs.length === 0) {
        return chars;
    }
    const told = [...chars];
    for (const run of runsIn((c) => isWritten(c) || isTheirs(c))) {
        const own = run.filter((i) => isWritten(chars[i]));
        const code = codeOf(own);
        const back = backs.find((each) => codeOf(each) === code);
        if (!/\w/.test(code) || !back) {
            continue;
        }
        const ends = own.filter((i) => /[^\s,]/.test(chars[i].text));
        const [first, last] = [ends[0], ends.at(-1)!];
        const isChanged =
            run.some(
                (i) =>
                    first <= i &&
                    i <= last &&
                    (isTheirs(chars[i]) || chars[i].isTaken),
            ) ||
            goesOn(textOf(run.filter((i) => i < first))) ||
            goesOnFrom(textOf(run.filter((i) => i > last)));
        if (isChanged) {
            own.forEach((i) => (told[i] = { ...chars[i], stays: chars[i].is }));
            back.forEach((i) => (told[i] = { ...chars[i], stays: false }));
        }
    }
    return told;
}

/** The places of the characters that `has` holds for, in each stretch of them. */
function runsOf(
    chars: readonly UndoneChar[],
    has: (char: UndoneChar) => boolean,
): number[][] {
    const runs: number[][] = [];
    chars.forEach((char, i) => {
        if (!has(char)) {
            return;
        }
        if (runs.at(-1)?.at(-1) === i - 1) {
            runs.at(-1)!.push(i);
        } else {
            runs.push([i]);
        }
    });
    return runs;
}
