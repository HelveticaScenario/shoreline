/**
 * Whose each edit to a shared patch is, and what each performer's update plays.
 *
 * What plays is text, and every edit since is a change to a stretch of it, held
 * by one performer. Nothing here reads the language, so all of it holds for any
 * text, whether or not it parses.
 *
 * `edit`, `controlEdit`, `commit`, `rebase`, `rediff` and `rediffTaken`, with
 * `reorder` and `giveBack` of `reorder.ts`, are the only ways to a new state, and
 * `isUnasked` and `marked` say what an update has besides its sender's changes.
 * What they guarantee is proved in `proof/session.dfy`, about functions of the
 * same names that do the same: change the two together, and run `pnpm prove`.
 */

/** Holds what plays differently from the text because a control moved. */
export const NOBODY = '';

/** The playing text from `from` up to `to` reads as `text`, by `owner`. */
export interface Change {
    readonly from: number;
    readonly to: number;
    readonly text: string;
    readonly owner: string;
}

export interface State {
    readonly playing: string;
    /** In order and apart, though several can start at one place. */
    readonly changes: readonly Change[];
    /**
     * As they were, those that someone else's edits took, the latest last,
     * until whoever held them does again.
     */
    readonly taken: readonly Change[];
}

/** `text` takes the place of the text everyone sees from `start` up to `end`. */
export interface TextEdit {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

/** Choices about an edit that no guarantee depends on. */
export interface Habits {
    /** Whether the edit, right beside a change, is made in it. */
    readonly joins: (change: Change) => boolean;
    /** Whether the edit goes before a deletion made where it is. */
    readonly precedes: (change: Change) => boolean;
    /** Where what the edit starts and ends in does so in the playing text. */
    readonly floor: (at: number) => number;
    readonly ceiling: (at: number) => number;
}

type Pick = (change: Change) => boolean;

/** Whether changes are in order, apart, and between `at` and `end`. */
export function fits(cs: readonly Change[], at: number, end: number): boolean {
    let last = at;
    for (const { from, to } of cs) {
        if (from < last || to < from) {
            return false;
        }
        last = to;
    }
    return last <= end;
}

/** The playing text from `at` up to `end` with changes made. */
export function read(
    playing: string,
    cs: readonly Change[],
    at: number,
    end: number,
): string {
    let text = '';
    let last = at;
    for (const change of cs) {
        text += playing.slice(last, change.from) + change.text;
        last = change.to;
    }
    return text + playing.slice(last, end);
}

/** How much longer changes make the text. */
export const growth = (cs: readonly Change[]): number =>
    cs.reduce((sum, { from, text, to }) => sum + text.length - (to - from), 0);

/** The text everyone sees. */
export const textOf = ({ changes, playing }: State): string =>
    read(playing, changes, 0, playing.length);

/** What plays with the changes `pick` picks made. */
export const updateOf = ({ changes, playing }: State, pick: Pick): string =>
    read(playing, changes.filter(pick), 0, playing.length);

/** A change, unless it reads as what plays. */
const unless = (playing: string, change: Change): Change[] =>
    change.text === playing.slice(change.from, change.to) ? [] : [change];

/** Where changes in a row stop, or `at` if there are none. */
const stop = (cs: readonly Change[], at: number): number => cs.at(-1)?.to ?? at;

/** The changes before an edit, those it is made in, and those after it. */
export interface Around {
    readonly left: readonly Change[];
    readonly mid: readonly Change[];
    readonly right: readonly Change[];
    /** What the edit changes, in the playing text and in what everyone sees. */
    readonly from: number;
    readonly to: number;
    readonly a: number;
    readonly b: number;
}

export function around(
    { changes: cs, playing }: State,
    { end, start }: TextEdit,
    habits: Habits,
): Around {
    let i = 0;
    let before = 0;
    for (; i < cs.length; i++) {
        const first = cs[i].from + before;
        const last = first + cs[i].text.length;
        const isPast =
            last < start ||
            (last === start &&
                !habits.joins(cs[i]) &&
                !(first === end && habits.precedes(cs[i])));
        if (!isPast) {
            break;
        }
        before += growth([cs[i]]);
    }
    let j = cs.length;
    let within = growth(cs.slice(i));
    for (; j > i; j--) {
        const change = cs[j - 1];
        const first = change.from + before + within - growth([change]);
        const isPast = first > end || (first === end && !habits.joins(change));
        if (!isPast) {
            break;
        }
        within -= growth([change]);
    }
    const left = cs.slice(0, i);
    const mid = cs.slice(i, j);
    const right = cs.slice(j);
    const least = stop(left, 0);
    const most = right.at(0)?.from ?? playing.length;
    const isIn = mid.length > 0;
    const from0 = isIn ? Math.min(start - before, mid[0].from) : start - before;
    const to0 = isIn
        ? Math.max(end - before - within, stop(mid, 0))
        : end - before;
    const from = Math.max(least, Math.min(from0, habits.floor(from0)));
    const to = Math.min(most, Math.max(to0, habits.ceiling(to0)));
    return {
        a: from + before,
        b: to + before + within,
        from,
        left,
        mid,
        right,
        to,
    };
}

/**
 * An edit by `author`. It becomes one change with every change it is made in,
 * and takes in the whole of what it starts and ends in, but never any of a
 * change it is not made in.
 */
export function plainEdit(
    state: State,
    made: TextEdit,
    author: string,
    habits: Habits,
): State {
    const { playing } = state;
    const live = textOf(state);
    const { a, b, from, left, right, to } = around(state, made, habits);
    const text =
        live.slice(a, made.start) + made.text + live.slice(made.end, b);
    return {
        ...state,
        changes: [
            ...left,
            ...unless(playing, { from, owner: author, text, to }),
            ...right,
        ],
    };
}

/** A text without the space, commas and braces around its code. */
export const codeOf = (text: string): string =>
    text.replace(/[ \t\r\n,{}]+/g, '');

/** Whether a change only adds, takes out or replaces such marks. */
export const isMark = (playing: string, { from, text, to }: Change): boolean =>
    codeOf(text) === '' && codeOf(playing.slice(from, to)) === '';

/**
 * Whether someone else's update can play a change without asking: what nobody
 * holds, as layout is, and marks.
 */
export const isUnasked = ({ playing }: State, change: Change): boolean =>
    change.owner === NOBODY || isMark(playing, change);

/**
 * `source`, if only its marks differ from what plays with the changes `pick`
 * picks made, and that otherwise.
 */
export function marked(state: State, pick: Pick, source: string): string {
    const plain = updateOf(state, pick);
    return codeOf(source) === codeOf(plain) ? source : plain;
}

/** Whether both make the same change, whoever holds them. */
export const isAlike = (one: Change, other: Change): boolean =>
    one.from === other.from && one.to === other.to && one.text === other.text;

export const isSame = (one: Change, other: Change): boolean =>
    isAlike(one, other) && one.owner === other.owner;

/** Whether `cs` have a change, by the same one. */
export const has = (cs: readonly Change[], change: Change): boolean =>
    cs.some((each) => isSame(each, change));

/** An edit, with all of what it is in or right beside. */
export function reachOf(
    { changes }: State,
    { end, start }: TextEdit,
): { start: number; end: number } {
    const reach = { end, start };
    let shift = 0;
    for (const change of changes) {
        const first = change.from + shift;
        const last = first + change.text.length;
        shift += growth([change]);
        if (first <= end && start <= last) {
            reach.start = Math.min(reach.start, first);
            reach.end = Math.max(reach.end, last);
        }
    }
    return reach;
}

/** The changes that are neither in nor right beside what an edit reaches. */
export function apart(state: State, made: TextEdit): readonly Change[] {
    const { end, start } = reachOf(state, made);
    let shift = 0;
    return state.changes.filter((change) => {
        const first = change.from + shift;
        shift += growth([change]);
        return first + change.text.length < start || end < first;
    });
}

/**
 * Whether `told` is another way to tell `plain`, which an edit to `state` by
 * `author` left. The text is the same, others keep every change that the edit
 * is not beside, and nobody holds one that was not theirs.
 */
export function isFair(
    state: State,
    made: TextEdit,
    author: string,
    plain: State,
    told: State,
): boolean {
    const isTheirs = ({ owner }: Change) => owner !== author;
    const theirs = told.changes.filter(isTheirs);
    const far = apart(state, made);
    // Two can be the same, such as blank lines on either side of a line.
    const kept = state.changes.filter(
        (change) => isTheirs(change) && has(far, change),
    );
    const still = theirs.filter((change) => has(kept, change));
    return (
        told.playing === state.playing &&
        fits(told.changes, 0, state.playing.length) &&
        textOf(told) === textOf(plain) &&
        still.length === kept.length &&
        still.every((change, i) => isSame(change, kept[i])) &&
        theirs.every(
            (change) => has(state.changes, change) || has(state.taken, change),
        )
    );
}

/** How many changes that others took are remembered. */
const REMEMBERED = 256;

/** An edit by `author`, told as `arrange` tells it if that is fair. */
export function edit(
    state: State,
    made: TextEdit,
    author: string,
    habits: Habits,
    arrange: (plain: State) => State,
): State {
    const plain = plainEdit(state, made, author, habits);
    const told = arrange(plain);
    const { changes } = isFair(state, made, author, plain, told) ? told : plain;
    return {
        changes,
        playing: state.playing,
        taken: [
            ...state.taken,
            ...state.changes.filter(({ owner }) => owner !== author),
        ]
            .filter((change) => !has(changes, change))
            .slice(-REMEMBERED),
    };
}

/** Whether everyone but `author` holds the same in both. */
export function keepsOthers(plain: State, told: State, author: string) {
    const [before, after] = [plain, told].map(({ changes }) =>
        changes.filter(({ owner }) => owner !== author),
    );
    return (
        before.length === after.length &&
        before.every((change, i) => isSame(change, after[i]))
    );
}

/**
 * A control that `author` moved writes its value. What it is written in stays
 * with whoever holds it. Where nobody does it is an edit of `author`'s, told as
 * `arrange` tells it if that is fair and changes nothing that others hold.
 */
export function controlEdit(
    state: State,
    made: TextEdit,
    author: string,
    habits: Habits,
    arrange: (plain: State) => State,
): State {
    const holder = around(state, made, habits).mid.findLast(
        ({ owner }) => owner !== NOBODY,
    );
    return holder
        ? edit(state, made, holder.owner, habits, (plain) => plain)
        : edit(state, made, author, habits, (plain) => {
              const told = arrange(plain);
              return keepsOthers(plain, told, author) ? told : plain;
          });
}

/**
 * Changes `i` up to `j`, all by one performer, told as `cs`, from `from` up to
 * `to`. Left as they are unless `cs` say the same and are by the same one, so
 * nobody sees or plays anything else for it.
 */
export function rediff(
    state: State,
    [i, j]: readonly [number, number],
    [from, to]: readonly [number, number],
    cs: readonly Change[],
): State {
    const { changes, playing } = state;
    const left = changes.slice(0, i);
    const mid = changes.slice(i, j);
    const right = changes.slice(j);
    const isRediffed =
        i < j &&
        j <= changes.length &&
        fits(left, 0, from) &&
        fits(mid, from, to) &&
        fits(right, to, playing.length) &&
        fits(cs, from, to) &&
        read(playing, cs, from, to) === read(playing, mid, from, to) &&
        [...mid, ...cs].every(({ owner }) => owner === mid[0].owner);
    return isRediffed
        ? { ...state, changes: [...left, ...cs, ...right] }
        : state;
}

/** What plays with only one change made, without marks. */
const codeWith = (playing: string, change: Change): string =>
    codeOf(read(playing, [change], 0, playing.length));

/** Whether both change what plays into the same but for marks, by the same one. */
function isAsGood(playing: string, one: Change, other: Change): boolean {
    const { length } = playing;
    const grown = ({ from, text, to }: Change) =>
        codeOf(text).length - codeOf(playing.slice(from, to)).length;
    return (
        one.owner === other.owner &&
        fits([one], 0, length) &&
        fits([other], 0, length) &&
        grown(one) === grown(other) &&
        codeWith(playing, one) === codeWith(playing, other)
    );
}

/**
 * What is remembered of others' edits, told as `cs`. Left as it is unless each
 * of them does what one that is remembered does, but for marks, or changes no
 * more than those.
 */
export function rediffTaken(state: State, cs: readonly Change[]): State {
    const { playing, taken } = state;
    const isTold = cs.every(
        (change) =>
            has(taken, change) ||
            (fits([change], 0, playing.length) &&
                codeWith(playing, change) === codeOf(playing)) ||
            taken.some((was) => isAsGood(playing, was, change)),
    );
    return isTold ? { ...state, taken: cs } : state;
}

/** The changes `pick` picks play. */
export function commit(state: State, pick: Pick): State {
    const rest: Change[] = [];
    let shift = 0;
    for (const change of state.changes) {
        if (pick(change)) {
            shift += growth([change]);
        } else {
            rest.push(moved(change, shift));
        }
    }
    const landed = state.changes.filter(pick);
    const playing = updateOf(state, pick);
    return {
        changes: rest,
        playing,
        taken: state.taken.flatMap((each) => placesOf(each, landed, playing)),
    };
}

/**
 * Where a change that was taken can be once `landed` play, which makes what
 * plays `playing`. Code that both insert in one place can be in either order.
 * The start or the end of what it adds can play there already.
 */
function placesOf(
    change: Change,
    landed: readonly Change[],
    playing: string,
): Change[] {
    const { from, text, to } = change;
    const before = landed.filter((each) => each.from < to);
    if (before.some((each) => each.to > from)) {
        return [];
    }
    const here = landed.filter(
        (each) => each.from === each.to && each.from === from && each.to === to,
    );
    return [[], ...here.map((_, k) => here.slice(0, k + 1))].flatMap(
        (passed) => {
            const place = moved(change, growth([...before, ...passed]));
            const first = overlap(playing.slice(0, place.from), text);
            const last = overlap(text, playing.slice(place.to));
            return [
                place,
                ...[text.slice(first), text.slice(0, text.length - last)]
                    .filter((each) => each !== text && each !== '')
                    .map((each) => ({ ...place, text: each })),
            ];
        },
    );
}

/** How much of the end of `text` is the start of `next`. */
export function overlap(text: string, next: string): number {
    let length = Math.min(text.length, next.length);
    while (!text.endsWith(next.slice(0, length))) {
        length--;
    }
    return length;
}

export const moved = (change: Change, shift: number): Change =>
    shift === 0
        ? change
        : { ...change, from: change.from + shift, to: change.to + shift };

/**
 * A control moves: what plays from `f` up to `t` is `x` from then on. Where the
 * text everyone sees reads otherwise, that is a change by whoever holds it, or
 * else by `owner`. Code inserted at `f` comes before the insertions there that
 * `follows` picks.
 */
export function rebase(
    { changes: cs, playing, taken }: State,
    [f, t]: readonly [number, number],
    x: string,
    owner: string,
    follows: Pick,
): State {
    const isAfter = (change: Change) =>
        f === t && change.from === f && follows(change);
    let i = 0;
    while (i < cs.length && cs[i].to <= f && !isAfter(cs[i])) {
        i++;
    }
    let j = i;
    while (j < cs.length && cs[j].from < t) {
        j++;
    }
    const mid = cs.slice(i, j);
    const from = Math.min(f, mid.at(0)?.from ?? f);
    const to = Math.max(t, stop(mid, t));
    const next = playing.slice(0, f) + x + playing.slice(t);
    const shift = x.length - (t - f);
    const change: Change = {
        from,
        owner: mid.at(-1)?.owner ?? owner,
        text: read(playing, mid, from, to),
        to: to + shift,
    };
    return {
        changes: [
            ...cs.slice(0, i),
            ...unless(next, change),
            ...cs.slice(j).map((each) => moved(each, shift)),
        ],
        playing: next,
        taken: taken.flatMap((each) =>
            each.to <= f ? [each] : each.from >= t ? [moved(each, shift)] : [],
        ),
    };
}
