import { type Change, has, read, type State } from './changes';
import type { Inside, Stretch } from './tiling';

/** Where a change to one stretch, or beside it, is once that has moved. */
export function placeOf(
    was: Inside,
    now: Inside,
    change: Change,
): Change | null {
    const { from, text, to } = change;
    const codeAt = ({ source }: Inside, each: Stretch) =>
        source.slice(each.from, each.to);
    const isIn = (each: Stretch) =>
        from === to
            ? each.from <= from && to <= each.to
            : from < each.to && each.from < to;
    const [one, ...others] = was.stretches.filter(isIn);
    if (!one || (others.length > 0 && from < to)) {
        return null;
    }
    const place = now.stretches.find(
        (each) => codeAt(now, each) === codeAt(was, one),
    );
    if (!place) {
        return null;
    }
    const shift = place.from - one.from;
    if (one.from <= from && to <= one.to) {
        return { ...change, from: from + shift, to: to + shift };
    }
    // It takes out the comma or the space beside the stretch too.
    const [before, after] = [
        Math.max(0, one.from - from),
        Math.max(0, to - one.to),
    ];
    const gap = before + after;
    const isGap = (code: string) => /^[ \t\r\n,]*$/.test(code);
    const ways = [
        [place.from - before, place.to + after],
        [place.from - gap, place.to],
        [place.from, place.to + gap],
        [place.from, place.to],
    ];
    const way = ways.find(
        ([start, end]) =>
            now.from <= start &&
            end <= now.to &&
            isGap(now.source.slice(start, place.from)) &&
            isGap(now.source.slice(place.to, end)),
    );
    return way && from <= one.from && one.to <= to
        ? { ...change, from: way[0], text, to: way[1] }
        : null;
}

/**
 * `told`, with the edits in each option as those that others made of it are held or
 * remembered in `state`, where those read the same. They can be of several people.
 */
export function asRemembered(
    state: State,
    author: string,
    told: State,
    was: Inside,
    now: Inside,
): State {
    const theirs = [...state.changes, ...state.taken.toReversed()]
        .filter(({ owner }) => owner !== author)
        .map((change) => placeOf(was, now, change))
        .filter((change) => change !== null);
    const changes = now.stretches.reduce((cs, stretch) => {
        const { from, to } = stretch;
        const isIn = (each: Change) => from <= each.from && each.to <= to;
        const isWithin = (each: Change) =>
            isIn(each) &&
            (each.from < each.to || (from < each.from && each.to < to));
        const places = theirs.filter(isIn);
        for (const pick of places.length > 0 ? [isIn, isWithin] : []) {
            const own = cs.filter(pick);
            const text = read(now.source, own, from, to);
            const made =
                own.length > 0
                    ? madeOf(now.source, places, stretch, text)
                    : null;
            if (made) {
                const rest = cs.filter((each) => !own.includes(each));
                return [...rest, ...made].sort(
                    (one, other) => one.from - other.from || one.to - other.to,
                );
            }
        }
        return cs;
    }, told.changes);
    const isTold =
        changes.length === told.changes.length &&
        changes.every((change) => has(told.changes, change));
    return isTold ? told : { ...told, changes };
}

/** Those of `places` that make `text` of a stretch, taking the first that bring it closer. */
function madeOf(
    source: string,
    places: readonly Change[],
    { from, to }: Stretch,
    text: string,
): readonly Change[] | null {
    let made: readonly Change[] = [];
    let is = source.slice(from, to);
    while (is !== text) {
        const more = places
            .map((place) => withPlace(made, place))
            .filter((cs) => cs !== null)
            .map((cs) => ({ cs, is: read(source, cs, from, to) }));
        const next =
            more.find((each) => each.is === text) ??
            more.find((each) => offBy(each.is, text) < offBy(is, text));
        if (!next) {
            return null;
        }
        ({ cs: made, is } = next);
    }
    return made.length > 0 ? made : null;
}

/** `cs` with `place` between them, if it is beside each. */
function withPlace(
    cs: readonly Change[],
    place: Change,
): readonly Change[] | null {
    const i = cs.findLastIndex(({ to }) => to <= place.from) + 1;
    const after = cs.at(i);
    return i < cs.length && after && after.from < place.to
        ? null
        : cs.toSpliced(i, 0, place);
}

/** How much of two texts is between what they start and end with alike. */
function offBy(one: string, other: string): number {
    const least = Math.min(one.length, other.length);
    let start = 0;
    while (start < least && one[start] === other[start]) {
        start++;
    }
    let end = 0;
    while (end < least - start && one.at(-1 - end) === other.at(-1 - end)) {
        end++;
    }
    return one.length + other.length - 2 * (start + end);
}
