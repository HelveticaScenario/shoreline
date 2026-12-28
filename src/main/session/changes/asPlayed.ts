import type { Written } from './backlog';
import { type Change, edit, growth, rediff, textOf } from './changes';
import type { Tracked } from './items';
import { playedOf, readPatch } from './patches';
import { placesOf } from './places';

/**
 * `state` without the changes to the statement that `made` is in where that is
 * there as it plays: it is nobody's edit then, whoever moved, deleted and typed
 * what in it.
 */
export function asPlayed(state: Tracked, made: Written): Tracked {
    const text = textOf(state);
    const at = made.start;
    const now = readPatch(text).tree.slots.find(
        ({ span }) => span.start <= at && at <= span.end,
    );
    const was = now && playedOf(state).get(now);
    if (!was || now.sourceText !== was.sourceText) {
        return state;
    }
    const { end, start } = now.span;
    const isIn = ({ from, to }: Change) =>
        was.span.start <= from && to <= was.span.end;
    const own = placesOf(state.changes).filter(({ change }) => isIn(change));
    const before = state.changes.filter(({ to }) => to < was.span.start);
    if (
        own.length === 0 ||
        was.span.start + growth(before) !== start ||
        own.some((place) => place.start < start || end < place.end)
    ) {
        return state;
    }
    const joins = (change: Change) =>
        own.some((each) => each.change === change);
    const [from, to] = [own[0].start, own.at(-1)!.end];
    // As one edit of the whole, which then changes nothing.
    const one = edit(
        state,
        { end: to, start: from, text: text.slice(from, to) },
        made.author,
        { ceiling: (x) => x, floor: (x) => x, joins, precedes: () => false },
        (plain) => plain,
    );
    const { k } = own[0];
    const change = one.changes[k];
    const isNone =
        one.changes.length === state.changes.length - own.length + 1 &&
        change.owner === made.author;
    const told = isNone
        ? rediff(one, [k, k + 1], [change.from, change.to], [])
        : one;
    const isBack = !told.changes.some(isIn) && textOf(told) === text;
    return isBack ? { ...told, followed: state.followed } : state;
}
