import type { Written } from './backlog';
import {
    type Change,
    retell,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { placesOf } from './places';
import { isSeparator } from './telling';

/**
 * An edit, and the buffer it is to, told so that the edit is beside what others
 * added and not in it, wherever only separators are in the way. The text it
 * leaves is the same.
 */
export function clearOf(
    state: State,
    written: Written,
): { state: State; made: Written } {
    const apart = slidApart(state, written);
    return { made: slidOff(apart, written), state: apart };
}

/** What others added further on or back: `.lpf(1)` before a `.` is `lpf(1).` after it. */
function slidApart(state: State, made: Written): State {
    const { changes, playing } = state;
    const places = placesOf(changes);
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
        const { start } = places[i];
        const { end } = places[j - 1];
        const isIn = start < made.end && made.start < end;
        if (from < to || owner === made.author || !isIn) {
            continue;
        }
        for (const by of [made.end - start, made.start - end]) {
            const [first, last] = [
                Math.min(from, from + by),
                Math.max(from, from + by),
            ];
            const passed = playing.slice(first, last);
            if (isSeparator(passed)) {
                next = retell(
                    next,
                    [i, j],
                    [first, last],
                    slid(run, by, passed),
                );
            }
        }
    }
    return next;
}

/** Code added in one place, piece by piece, told as `by` further on. */
const slid = (run: readonly Change[], by: number, passed: string): Change[] =>
    run
        .map(({ from, owner, text }, i) => {
            const isFirst = i === 0;
            const isLast = i === run.length - 1;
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

/**
 * An edit that also takes the edge of what others added, told without it. Below
 * `bass`, with `\nlead` added, `bass\n` is deleted as `\nbass`.
 */
function slidOff(state: State, made: Written): Written {
    const live = textOf(state);
    const { end, start, text } = made;
    const theirs = placesOf(state.changes).filter(
        ({ change }) => change.owner !== made.author,
    );
    const isClear = (each: TextEdit) =>
        theirs.every(
            (place) => place.end <= each.start || each.end <= place.start,
        );
    if (isClear(made) || isSeparator(live.slice(start, end))) {
        return made;
    }
    for (const place of theirs) {
        const tail = live.slice(place.start, end);
        const head = live.slice(start, place.end);
        const [back, on] = [tail.length, head.length];
        const ways = [
            ...(isSeparator(tail) && text.endsWith(tail)
                ? [{ end: end - back, start, text: text.slice(0, -back) }]
                : []),
            ...(isSeparator(head) && text.startsWith(head)
                ? [{ end, start: start + on, text: text.slice(on) }]
                : []),
            ...(isSeparator(tail) &&
            live.slice(0, start).endsWith(tail) &&
            !text
                ? [{ end: end - back, start: start - back, text }]
                : []),
            ...(isSeparator(head) && live.startsWith(head, end) && !text
                ? [{ end: end + on, start: start + on, text }]
                : []),
        ];
        const way = ways.find((each) => each.start < each.end && isClear(each));
        if (way) {
            return { ...made, ...way };
        }
    }
    return made;
}
