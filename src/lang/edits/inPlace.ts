import { goesOn, goesOnFrom } from './strays';
import { isBack, isNew, type UndoneChar } from './undoneText';

/** Characters, by the first and the last place, that go in front of another. */
export interface Move {
    readonly first: number;
    readonly last: number;
    readonly to: number;
}

type Kind = 'back' | 'goes' | 'theirs' | 'other';

/** Neighbours of one kind, whatever is gone between them. */
interface Run extends Omit<Move, 'to'> {
    readonly kind: Kind;
    readonly text: string;
}

function kindOf(char: UndoneChar): Kind {
    if (isBack(char)) {
        return 'back';
    }
    const isTheirs = isNew(char) && char.is;
    return isTheirs ? 'theirs' : char.stays ? 'other' : 'goes';
}

function runsOf(chars: readonly UndoneChar[]): Run[] {
    const runs: Run[] = [];
    chars.forEach((char, i) => {
        if (!char.is && !char.stays) {
            return;
        }
        const { text } = char;
        const kind = kindOf(char);
        const last = runs.at(-1);
        if (last?.kind === kind) {
            runs[runs.length - 1] = {
                ...last,
                last: i,
                text: last.text + text,
            };
        } else {
            runs.push({ first: i, kind, last: i, text });
        }
    });
    return runs;
}

// An entry has a comma, and a note a space, and took the place of none.
const isValue = ({ text }: Run) =>
    goesOn(text) && goesOnFrom(text) && text === text.trim();

/**
 * What puts code that comes back right beside what the step wrote in place of
 * it, where others wrote between the two since.
 */
export function movesIn(chars: readonly UndoneChar[]): Move[] {
    const runs = runsOf(chars);
    const isAt = (from: number, ...kinds: Kind[]) =>
        kinds.every((kind, k) => runs[from + k]?.kind === kind);
    const moves: Move[] = [];
    for (let i = 1; i < runs.length - 1; i++) {
        const [before, theirs, after] = runs.slice(i - 1, i + 2);
        if (![before, after].every(isValue)) {
            continue;
        }
        if (
            isAt(i - 1, 'goes', 'theirs', 'back') &&
            !isAt(i - 2, 'back') &&
            !isAt(i + 2, 'goes')
        ) {
            moves.push({ ...after, to: theirs.first });
            i += 2;
        } else if (
            isAt(i - 1, 'back', 'theirs', 'goes') &&
            !isAt(i - 2, 'goes') &&
            !isAt(i + 2, 'back')
        ) {
            moves.push({ ...before, to: after.first });
            i += 2;
        }
    }
    return moves;
}

/**
 * The places of what the step wrote in place of code that the step before took
 * out, where others wrote right beside it since. That needs the older code once
 * this is gone.
 */
export function madeWithOlder(chars: readonly UndoneChar[]): number[] {
    if (!chars.some(({ isOlder }) => isOlder)) {
        return [];
    }
    const both = chars.map((char) =>
        char.isOlder ? { ...char, stays: true, was: true } : char,
    );
    // What is between two pieces of code that nobody changed.
    const changes: Run[][] = [[]];
    for (const run of runsOf(both)) {
        if (run.kind === 'other') {
            changes.push([]);
        } else {
            changes.at(-1)!.push(run);
        }
    }
    return changes
        .flatMap((runs) => {
            const own = runs.filter(({ kind }) => kind !== 'theirs');
            const [back, goes] = (['back', 'goes'] as const).map((kind) =>
                own.find((run) => run.kind === kind),
            );
            const isReplaced =
                own.length === 2 &&
                own.length < runs.length &&
                own.every(isValue);
            const gone = chars.slice(back?.first, back && back.last + 1);
            return isReplaced &&
                goes &&
                back &&
                gone.some((char) => char.isOlder) &&
                !gone.some((char) => char.isByOlder)
                ? own.flatMap(({ first, last }) =>
                      Array.from(
                          { length: last - first + 1 },
                          (_, k) => first + k,
                      ),
                  )
                : [];
        })
        .filter((i) => chars[i].isTaken || chars[i].is !== chars[i].stays);
}

/** Some of what is at each place of a text once `moves` are made. */
export function moved<T>(all: readonly T[], moves: readonly Move[]): T[] {
    const isMoved = (i: number) =>
        moves.some(({ first, last }) => first <= i && i <= last);
    return all.flatMap((each, i) => [
        ...moves
            .filter(({ to }) => to === i)
            .flatMap(({ first, last }) => all.slice(first, last + 1)),
        ...(isMoved(i) ? [] : [each]),
    ]);
}
