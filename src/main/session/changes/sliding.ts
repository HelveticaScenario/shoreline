import type { Written } from './backlog';
import { type Change, rediff, type State } from './changes';
import { placesOf } from './places';
import { isSeparator } from './telling';

/** What others added further on or back: `.lpf(1)` before a `.` is `lpf(1).` after it. */
export function slidApart(state: State, made: Written): State {
    const { changes } = state;
    const places = placesOf(changes);
    // Their own is in the way where it is on one side of what others deleted.
    const isAround = places.some(
        ({ change: { owner }, end, start }) =>
            owner !== made.author && made.start < start && end < made.end,
    );
    let next = state;
    for (let i = 0, j = 0; i < changes.length; i = j) {
        const { from, owner, to } = changes[i];
        const isNext = (change: Change | undefined) =>
            from === to && change?.to === from && change.owner === owner;
        j = i + 1;
        while (isNext(changes[j])) {
            j++;
        }
        const run = changes.slice(i, j);
        const isInWay = owner !== made.author || isAround;
        const { start } = places[i];
        if (
            from < to &&
            run[0].text === '' &&
            isInWay &&
            made.start < start &&
            start < made.end
        ) {
            next =
                [made.start - start, made.end - start]
                    .map((by) => slidWith(next, i, by))
                    .find((each) => each !== next) ?? next;
        }
        if (from < to || !isInWay) {
            continue;
        }
        for (let k = i; k < j; k++) {
            const { change, end: last, start: first } = places[k];
            const at = made.start - first;
            if (made.start === made.end && 0 < at && at < last - first) {
                // An edit at the start or end of the line they added is beside it.
                const by = isLineEnd(change.text.slice(0, at))
                    ? at
                    : isLineEnd(change.text.slice(at))
                      ? made.start - last
                      : 0;
                next = by === 0 ? next : slidWith(next, k, by);
            }
            if (first < made.start && made.start < last && last <= made.end) {
                next = clearedOf(next, [i, k + 1], made.start - last);
            }
            if (made.start <= first && first < made.end && made.end < last) {
                next = clearedOf(next, [k, j], made.end - first);
            }
        }
    }
    return next;
}

/** Whether some code is only space, with a line break in it. */
const isLineEnd = (part: string) => part.includes('\n') && part.trim() === '';

/**
 * Code added in changes `i` up to `j`, told as `by` further on, or without the
 * separators that it has in common with what was deleted there.
 */
function clearedOf(
    state: State,
    [i, j]: readonly [number, number],
    by: number,
): State {
    const { changes, playing } = state;
    const run = changes.slice(i, j);
    const { from } = run[0];
    const [first, last] = [from + Math.min(by, 0), from + Math.max(by, 0)];
    const passed = playing.slice(Math.max(first, 0), last);
    const slidOn = () =>
        isSeparator(passed)
            ? rediff(state, [i, j], [first, last], slid(run, by, passed))
            : state;
    const ways = [
        slidOn,
        () => trimmed(state, by < 0 ? j - 1 : i, by),
        () => slidWith(state, by < 0 ? j - 1 : i, by),
    ];
    return ways.map((way) => way()).find((each) => each !== state) ?? state;
}

/** Change `k` told as `by` further on, with those in its way if need be. */
export function slidWith(state: State, k: number, by: number): State {
    const { changes, playing } = state;
    const { from, text, to } = changes[k];
    const [first, last] = [from + Math.min(by, 0), from + Math.max(by, 0)];
    const passed = playing.slice(Math.max(first, 0), last);
    let told = state;
    if (text === '') {
        told = deletedOff(state, k, by);
    } else if (from === to && isSeparator(passed)) {
        told = rediff(
            state,
            [k, k + 1],
            [first, last],
            slid([changes[k]], by, passed),
        );
    }
    const n = by < 0 ? k - 1 : k + 1;
    const beside = n < 0 ? undefined : changes[n];
    const isInWay = by < 0 ? beside?.to === from : beside?.from === to;
    if (told !== state || !isInWay) {
        return told;
    }
    const slidOn = slidWith(state, n, by);
    const cleared = slidOn === state ? trimmed(state, n, by) : slidOn;
    return cleared === state ? state : slidWith(cleared, k, by);
}

/**
 * The code added in change `k` and what the same performer deleted beside it,
 * without the last (`by` below 0) or first characters that both have.
 */
function trimmed(state: State, k: number, by: number): State {
    const { changes } = state;
    const added = changes[k];
    const same = by < 0 ? added.text.slice(by) : added.text.slice(0, by);
    const n = [k + 1, k - 1].find((at) => {
        const beside = changes.at(at);
        return (
            at >= 0 &&
            beside?.owner === added.owner &&
            beside.text === '' &&
            (beside.from === added.to || beside.to === added.from)
        );
    });
    if (n === undefined || same === '' || !isSeparator(same)) {
        return state;
    }
    const gone = changes[n];
    const told =
        by < 0
            ? [
                  {
                      ...added,
                      from: gone.from,
                      text: added.text.slice(0, by),
                      to: gone.from,
                  },
                  { ...gone, to: gone.to + by },
              ]
            : [
                  { ...gone, from: gone.from + by },
                  {
                      ...added,
                      from: gone.to,
                      text: added.text.slice(by),
                      to: gone.to,
                  },
              ];
    const first = Math.min(k, n);
    return rediff(state, [first, first + 2], [gone.from, gone.to], told);
}

/** Deletion `i` told as `by` further on, if that deletes the same. */
export function deletedOff(state: State, i: number, by: number): State {
    const { from, to, ...rest } = state.changes[i];
    const [first, last] = [from + Math.min(by, 0), to + Math.max(by, 0)];
    const passed =
        by < 0
            ? state.playing.slice(first, from)
            : state.playing.slice(to, last);
    return isSeparator(passed)
        ? rediff(
              state,
              [i, i + 1],
              [first, last],
              [{ ...rest, from: from + by, to: to + by }],
          )
        : state;
}

/** Code added in one place, piece by piece, told as `by` further on. */
function slid(run: readonly Change[], by: number, passed: string): Change[] {
    // Pieces with a separator each keep one each.
    const isEach = run.every(({ text }) =>
        by > 0 ? text.startsWith(passed) : text.endsWith(passed),
    );
    return run
        .map(({ from, owner, text }, i) => {
            const isFirst = isEach || i === 0;
            const isLast = isEach || i === run.length - 1;
            return {
                from: from + by,
                owner,
                text:
                    by > 0
                        ? text.slice(isFirst ? by : 0) + (isLast ? passed : '')
                        : (isFirst ? passed : '') +
                          text.slice(0, isLast ? by : undefined),
                to: from + by,
            };
        })
        .filter(({ text }) => text !== '');
}
