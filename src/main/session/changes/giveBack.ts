/**
 * The way to a new state that gives others back code of theirs. What it guarantees
 * is proved in `proof/session.dfy`, about functions of the same names: change the
 * two together, and run `pnpm prove`.
 */
import {
    type Change,
    codeOf,
    fits,
    has,
    isSame,
    NOBODY,
    read,
    type State,
    textOf,
    updateOf,
} from './changes';
import { areOptions, lettersOf } from './scans';

/**
 * Whether the author's update, with the edits of those given any back, reads the
 * same, or the author holds nothing.
 */
export function isAuthorsSame(
    state: State,
    next: State,
    author: string,
    held: readonly Change[],
): boolean {
    if (![...state.changes, ...next.changes].some((c) => c.owner === author)) {
        return true;
    }
    const who = new Set([
        author,
        ...held
            .filter((change) => !has(state.changes, change))
            .map(({ owner }) => owner),
    ]);
    const [before, after] = [state, next].map((each) =>
        lettersOf(updateOf(each, ({ owner }) => who.has(owner))),
    );
    return before === after;
}

/** The entry that `change` is in what plays, once it is made. */
function entryWith(playing: string, change: Change): string {
    const from = Math.max(
        ...[',', '{'].map((c) => playing.slice(0, change.from).lastIndexOf(c)),
    );
    const rest = playing.slice(change.to).search(/[,}]/);
    const to = rest < 0 ? playing.length : change.to + rest;
    return read(playing, [change], from + 1, to);
}

/**
 * Whether `change` writes the same code as `other` in place of the same, or makes an
 * option that is in it, in place of no more than a value.
 */
function isAgain(playing: string, change: Change, other: Change): boolean {
    const { from, owner, text, to } = change;
    const code = codeOf(text);
    if (owner === NOBODY || owner !== other.owner || code === '') {
        return false;
    }
    const isAlikePlaced =
        from === to
            ? other.from === other.to
            : from === other.from && to === other.to;
    if (isAlikePlaced && code === codeOf(other.text)) {
        return true;
    }
    const entry = entryWith(playing, change);
    return (
        !/[,:{}]/.test(playing.slice(from, to)) &&
        areOptions(entry) &&
        codeOf(entry) !== '' &&
        other.text.split(/[,{}]/).some((each) => codeOf(each) === codeOf(entry))
    );
}

/**
 * Others are given back code that they wrote and `author` holds. Null unless
 * the text is the same, others keep what they hold, and all that anyone gains is
 * an edit that is remembered as theirs, which it is from then on no more.
 */
export function giveBack(
    state: State,
    author: string,
    told: readonly Change[],
): State | null {
    const { changes, playing } = state;
    const isTheirs = ({ owner }: Change) => owner !== author;
    const theirs = changes.filter(isTheirs);
    const holds = told.filter(isTheirs);
    if (!fits(told, 0, playing.length)) {
        return null;
    }
    let { taken } = state;
    let k = 0;
    for (const change of holds) {
        if (k < theirs.length && isSame(theirs[k], change)) {
            k++;
            continue;
        }
        const i = taken.findIndex((other) => isAgain(playing, change, other));
        if (i < 0) {
            return null;
        }
        taken = taken.toSpliced(i, 1);
    }
    const next = { changes: told, playing, taken };
    return k === theirs.length &&
        textOf(next) === textOf(state) &&
        isAuthorsSame(state, next, author, holds)
        ? next
        : null;
}
