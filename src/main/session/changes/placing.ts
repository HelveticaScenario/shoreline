import { type Change, growth, type State, textOf, updateOf } from './changes';
import { type Patch, readPatch } from './patches';
import { give, swap } from './telling';

export const isWord = (char: string | undefined) =>
    char !== undefined && /[\w$]/.test(char);

/**
 * Settles where code goes that `author` just wrote at `at`, right beside a
 * change of someone else's. It can go before or after what they deleted, or be
 * part of what they wrote, and the text everyone sees is the same. It goes
 * where the author's own update reads as that text does.
 */
export function placeBeside(state: State, author: string, at: number): State {
    let next = state;
    for (const isBefore of [true, false]) {
        const own = changeAt(next, author, at);
        const k = isBefore ? own - 1 : own;
        const theirs = isBefore ? k : k + 1;
        const [one, other] = [next.changes[k], next.changes[k + 1]];
        if (
            own !== -1 &&
            one &&
            other &&
            one.to === other.from &&
            next.changes[theirs].owner !== author
        ) {
            const taking = give(next, theirs, author);
            const back = state.playing.slice(one.from, other.to);
            const beyond = next.changes[isBefore ? k - 1 : k + 2];
            // Blank space alone does not put back part of a longer deletion.
            const isPart =
                back.trim() === '' &&
                beyond?.owner === next.changes[theirs].owner &&
                (isBefore ? beyond.to === one.from : beyond.from === other.to);
            const isPutBack = one.text + other.text === back && !isPart;
            next = isPutBack
                ? taking
                : ([next, swap(next, k), taking].find((each) =>
                      isClear(each, k, author),
                  ) ?? next);
        }
    }
    return next;
}

/** The change by `author` with code at `at` in the text everyone sees. */
function changeAt({ changes }: State, author: string, at: number): number {
    let shift = 0;
    return changes.findIndex((change) => {
        const start = change.from + shift;
        shift += growth([change]);
        return (
            change.owner === author &&
            change.text !== '' &&
            start <= at &&
            at <= start + change.text.length
        );
    });
}

/** Whether the author's update reads as the text does, at `k` and beside it. */
function isClear(state: State, k: number, author: string): boolean {
    const isOwn = ({ owner }: Change) => owner === author;
    const own = readPatch(updateOf(state, isOwn));
    if (own.broken.length > 0 || isOneWord(state, k)) {
        return false;
    }
    const live = readPatch(textOf(state));
    const played = readPatch(state.playing).tree;
    const isLost = played.slots.some(
        ({ id }) => !own.tree.byId.has(id) && live.tree.byId.has(id),
    );
    return (
        !isLost &&
        [k, k + 1].every((i) => {
            const change = state.changes.at(i);
            if (change && isOwn(change) && /^\s+$/.test(change.text)) {
                return !isInside(own, state, i, isOwn);
            }
            return (
                !change ||
                !isOwn(change) ||
                statementAt(own, state, i, isOwn) ===
                    statementAt(live, state, i, () => true)
            );
        })
    );
}

/** Whether an addition reads as one word with playing code deleted beside it. */
function isOneWord({ changes, playing }: State, k: number): boolean {
    const [one, other] = [changes[k], changes[k + 1]];
    if (one.owner === other?.owner) {
        return false;
    }
    return one.text === ''
        ? isWord(playing[one.to - 1]) && isWord(other.text[0])
        : other.text === '' &&
              isWord(one.text.at(-1)) &&
              isWord(playing[other.from]);
}

/** Whether change `k` is in the middle of a statement, with `picked` made. */
function isInside(
    { tree }: Patch,
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
): boolean {
    const { from, text } = changes[k];
    const start = from + growth(changes.slice(0, k).filter(picked));
    return tree.slots.some(
        ({ span }) => span.start < start && start + text.length < span.end,
    );
}

/** The statement that the code of change `k` is in, with `picked` made. */
function statementAt(
    { tree }: Patch,
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
): string | null {
    const { from, text } = changes[k];
    const start = from + growth(changes.slice(0, k).filter(picked));
    const at = start + (text.length - text.trimStart().length);
    return (
        tree.slots.findLast(({ span }) => span.start <= at && at <= span.end)
            ?.id ?? null
    );
}
