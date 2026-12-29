import type { FacetParamResolver, SourceSpan } from '@shoreline/lang';
import { scopeOf, VALUES } from './adding';
import type { Written } from './backlog';
import {
    type Change,
    controlEdit,
    has,
    isMark,
    NOBODY,
    type State,
    type TextEdit,
    textOf,
} from './changes';
import { controlEditIn } from './controlEditing';
import { mend } from './marks';
import { readPatch } from './patches';
import { type Place, placesOf } from './places';
import { only } from './placing';
import { settle } from './settle';

/**
 * The state after a control wrote its value. One that plays already is no edit of
 * whoever moved the control: every update has it once, and is otherwise as it was.
 * So it is told in the first of these ways that leaves the least amiss in the
 * updates: as one edit with all that the only performer to change its object did
 * there, where it waits to be written, as one edit with all that the only performer
 * to change its statement did there, where someone deleted it, or in or beside what
 * someone holds.
 */
export function heardIn(
    state: State,
    made: Written,
    paramResolver: FacetParamResolver | undefined,
): State {
    const { author, end, start, text } = made;
    const live = textOf(state);
    const after = live.slice(0, start) + text + live.slice(end);
    const write = (each: string) =>
        controlEditIn(state, { ...made, author: each }, paramResolver);
    const inPlace = (isOne: (change: Change) => boolean) =>
        placesOf(state.changes)
            .filter(({ change }) => isOne(change))
            .map((place) => () => backIn(state, after, place, paramResolver));
    const waiting = inPlace(({ owner }) => owner === NOBODY);
    const were = valuesIn(live, made).map(({ value }) => value);
    const written = valuesIn(after, {
        end: start + text.length,
        start,
    }).filter(({ value }) => !were.includes(value));
    const missesIn = missesOf(state, after, written);
    if (!missesIn) {
        return (
            waiting.reduce<State | null>((told, way) => told ?? way(), null) ??
            write(author)
        );
    }
    const { start: at } = written.at(-1)!;
    const asOne = (scope: SourceSpan) =>
        asOneIn(state, made, scope, paramResolver);
    const holders = holdersOf(state.changes);
    const isGoneBy = ({ from, to }: Change) =>
        valuesIn(state.playing.slice(from, to)).some((gone) =>
            written.some(({ value }) => value === gone.value),
        );
    const ways = [
        () => asOne(scopeOf(after, at, ':')),
        ...waiting,
        () => asOne(scopeOf(after, at, '.')),
        ...inPlace((change) => change.owner !== NOBODY && isGoneBy(change)),
        ...[author, ...holders].map((each) => () => write(each)),
    ];
    let best = { misses: Infinity, told: state };
    for (const way of ways) {
        const told = best.misses > 0 ? way() : null;
        const misses = told ? missesIn(told) : Infinity;
        if (told && misses < best.misses) {
            best = { misses, told };
        }
    }
    return best.told;
}

/**
 * `state` without what it remembers of values that waited to be written. Once they
 * are, code typed in their place is an edit, not one of those come back.
 */
export const unremembered = <S extends State>(state: S): S => ({
    ...state,
    taken: state.taken.filter(({ owner }) => owner !== NOBODY),
});

/** An option or a line that some code sets, with its value: `gain:3`. */
interface Value extends SourceSpan {
    readonly value: string;
}

/** What some code sets, or what it does in `part`. */
const valuesIn = (code: string, part?: SourceSpan): Value[] =>
    Array.from(code.matchAll(VALUES), ({ 0: each, index }) => ({
        end: index + each.length,
        start: index,
        value: each.replaceAll(/\s/g, ''),
    })).filter(
        ({ end, start }) => !part || (start < part.end && part.start < end),
    );

const holdersOf = (changes: readonly Change[]): string[] =>
    [...new Set(changes.map(({ owner }) => owner))].filter(
        (owner) => owner !== NOBODY,
    );

/**
 * What counts how much is wrong with a way to tell that a control wrote `written`,
 * which leaves the text `after`: each update that no longer parses, and each value
 * that one has more or less often than what plays does, or than it had before if
 * that or `after` is without it. Null if any of `written` does not play.
 */
function missesOf(
    state: State,
    after: string,
    written: readonly Value[],
): ((told: State) => number) | null {
    const played = countsIn(state.playing);
    if (
        written.length === 0 ||
        !written.every(({ value }) => played.has(value))
    ) {
        return null;
    }
    const live = countsIn(after);
    const missesFor = (told: State, owner: string): number => {
        const [was, is] = [state, told].map((each) => updateIn(each, owner));
        const [had, sets] = [was, is].map(countsIn);
        const all = [...had, ...sets, ...live].map(([each]) => each);
        const wrong = [...new Set(all)].filter((each) => {
            const isIn = live.has(each) && played.has(each);
            return sets.get(each) !== (isIn ? played : had).get(each);
        });
        const [before, now] = [was, is].map((each) => readPatch(each).broken);
        return wrong.length + Math.max(0, now.length - before.length);
    };
    return (told) =>
        [NOBODY, ...holdersOf([...state.changes, ...told.changes])]
            .map((owner) => missesFor(told, owner))
            .reduce((all, each) => all + each, 0);
}

const updateIn = (state: State, author: string): string =>
    mend(state, new Set(state.changes.filter(({ owner }) => owner === author)))
        .source;

/** How often some code sets each value. */
const countsIn = (code: string): Map<string, number> =>
    new Map(
        [...Map.groupBy(valuesIn(code), ({ value }) => value)].map(
            ([value, all]) => [value, all.length],
        ),
    );

/** The code that `told` leaves nobody's and `state` did not. */
const unheldIn = (state: State, told: State): Change[] =>
    told.changes.filter(
        (change) =>
            change.owner === NOBODY &&
            !has(state.changes, change) &&
            !isMark(state.playing, change),
    );

/**
 * What leaves the text `after`, written where a change left that out, with only
 * space taken out beside it. Null if the change is still there then.
 */
function backIn(
    state: State,
    after: string,
    { change, end, start }: Place,
    paramResolver: FacetParamResolver | undefined,
): State | null {
    const live = textOf(state);
    const head = sameLength(live.slice(0, start), after);
    const tail = Math.min(
        sameLength(reversed(live.slice(end)), reversed(after)),
        after.length - head,
    );
    const last = live.length - tail;
    const space = live.slice(head, start) + live.slice(end, last);
    if (space.trim() !== '') {
        return null;
    }
    const { owner } = change;
    const edits = [
        { end: last, start: end, text: '' },
        { end, start, text: after.slice(head, after.length - tail) },
        { end: start, start: head, text: '' },
    ];
    const written = edits.reduce(
        (next, each) =>
            each.start === each.end && each.text === ''
                ? next
                : controlEdit(next, each, owner, only(change), same),
        state,
    );
    const told = settle(written, owner, paramResolver);
    const isBack =
        !has(told.changes, change) && unheldIn(state, told).length === 0;
    return isBack ? told : null;
}

/** How much of the start of two texts is the same. */
function sameLength(one: string, other: string): number {
    let length = 0;
    while (length < one.length && one[length] === other[length]) {
        length++;
    }
    return length;
}

const reversed = (text: string): string => text.split('').reverse().join('');

const same = (state: State): State => state;

/**
 * `made` as one edit with all the changes in `scope`, a stretch of the text that
 * it leaves. Null unless one performer holds those.
 */
function asOneIn(
    state: State,
    made: TextEdit,
    scope: SourceSpan,
    paramResolver: FacetParamResolver | undefined,
): State | null {
    const { end, start, text } = made;
    const live = textOf(state);
    const last = scope.end - text.length + (end - start);
    const places: Place[] = placesOf(state.changes).filter(
        (place) => scope.start <= place.end && place.start <= last,
    );
    const run = places.map(({ change }) => change);
    const [holder, ...others] = holdersOf(run);
    if (holder === undefined || others.length > 0) {
        return null;
    }
    const from = Math.min(start, ...places.map((place) => place.start));
    const to = Math.max(end, ...places.map((place) => place.end));
    const whole = {
        end: to,
        start: from,
        text: live.slice(from, start) + text + live.slice(end, to),
    };
    return settle(
        controlEdit(state, whole, holder, only(...run), same),
        holder,
        paramResolver,
    );
}
