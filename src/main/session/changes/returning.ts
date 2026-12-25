import type { Written } from './backlog';
import { type Change, has, retell, type State, textOf } from './changes';
import { placesOf } from './places';
import { give, isSeparator, withoutSeparators } from './telling';

/**
 * `now`, which an edit to `before` left, with every change that its author took
 * from someone and that is there again given back: one that they undid, or that
 * they wrote beside and are done with. One that they typed again is theirs.
 */
export function givenBack(before: State, now: State, made: Written): State {
    const own = new Set(
        before.changes
            .filter(({ owner }) => owner === made.author)
            .map(({ text }) => withoutSeparators(text)),
    );
    const live = textOf(now);
    const canBeBack = (text: string) =>
        live.includes(text) &&
        (made.kind === 'undo' ||
            (text.trim() !== '' && !own.has(withoutSeparators(text))));
    return [...before.taken, ...before.changes]
        .filter(({ owner, text }) => owner !== made.author && canBeBack(text))
        .reduceRight(
            (next, was) => withBack(next, was, made, before.changes),
            now,
        );
}

/** `state` with changes in a row, of which some are new, told as `was` if they do what it did. */
function withBack(
    state: State,
    was: Change,
    made: Written,
    old: readonly Change[],
): State {
    const { changes } = state;
    for (let i = changes.length - 1; i >= 0; i--) {
        let hasNew = false;
        for (let j = i; changes[j]?.owner === made.author; j++) {
            hasNew ||= !has(old, changes[j]);
            const told = hasNew ? toldAs(state, [i, j + 1], was, made) : state;
            if (told !== state) {
                return told;
            }
        }
    }
    return state;
}

/**
 * `state` with changes `i` up to `j` told as `was`, and what their author added
 * before and after it. Left as it is where any of them is both.
 */
function toldAs(
    state: State,
    [i, j]: readonly [number, number],
    was: Change,
    { author, kind, start, text }: Written,
): State {
    const { playing } = state;
    const live = textOf(state);
    const run = placesOf(state.changes).slice(i, j);
    const [one, other] = [run[0], run.at(-1)!];
    const from = Math.min(one.change.from, was.from);
    const to = Math.max(other.change.to, was.to);
    const first = one.start - (one.change.from - from);
    const last = other.end + (to - other.change.to);
    const seams = [
        first,
        ...run.flatMap((each) => [each.start, each.end]),
        last,
    ];
    const isSeam = (at: number) =>
        seams.some((seam) =>
            isSeparator(live.slice(Math.min(seam, at), Math.max(seam, at))),
        );
    const isTyped = (at: number, end: number) =>
        !isSeparator(
            live.slice(Math.max(at, start), Math.min(end, start + text.length)),
        );
    for (let at = first; at + was.text.length <= last; at++) {
        const end = at + was.text.length;
        if (!live.startsWith(was.text, at) || !isSeam(at) || !isSeam(end)) {
            continue;
        }
        const [before, after] = [
            { from, owner: author, text: live.slice(first, at), to: was.from },
            { from: was.to, owner: author, text: live.slice(end, last), to },
        ].map((each) =>
            each.text === playing.slice(each.from, each.to) ? [] : [each],
        );
        const added = [...before, ...after];
        const isBack =
            kind === 'undo' || (added.length > 0 && !isTyped(at, end));
        if (!isBack || added.some((each) => each.from < each.to)) {
            continue;
        }
        const told = retell(
            state,
            [i, j],
            [from, to],
            [...before, { ...was, owner: author }, ...after],
        );
        if (told !== state) {
            return give(told, i + before.length, was.owner);
        }
    }
    return state;
}
