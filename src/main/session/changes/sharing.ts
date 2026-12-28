import { diffEdits, type SourceSpan } from '@shoreline/lang';
import { type Change, read, rebase, type State } from './changes';
import { placesOf } from './places';

/** What each character that no change accounts for costs, next to a change. */
const UNTOLD = 1000;

/** The most pairs of characters that are compared. */
const MOST = 4_000_000;

/**
 * `held` with the value `now`, which several performers changed, playing as `old`
 * did in `before`. Each of the others holds what they changed in it, and `author`,
 * who moved it, the rest.
 */
export function withShared(
    before: State,
    held: State,
    author: string,
    old: SourceSpan,
    now: SourceSpan,
): State {
    const was = before.playing.slice(old.start, old.end);
    const is = held.playing.slice(now.start, now.end);
    const theirs = [...before.taken, ...before.changes].flatMap((change) => {
        const { from, owner, to } = change;
        return owner !== author && old.start <= from && to <= old.end
            ? [{ ...change, from: from - old.start, to: to - old.start }]
            : [];
    });
    const playAs = (
        state: State,
        { end, start }: SourceSpan,
        text: string,
        owner: string,
    ) =>
        rebase(
            state,
            [now.start + start, now.start + end],
            text,
            owner,
            () => false,
        );
    const shares = sharesOf(was, is, theirs);
    const rest = diffEdits(is, withShares(was, shares)).reduceRight(
        (state, edit) => playAs(state, edit, edit.text, author),
        held,
    );
    return placesOf(shares).reduceRight((state, { change, ...place }) => {
        const { from, owner, to } = change;
        return playAs(state, place, was.slice(from, to), owner);
    }, rest);
}

const withShares = (was: string, shares: readonly Change[]): string =>
    read(was, shares, 0, was.length);

/**
 * Those of `changes`, each to a stretch of `was`, that together tell the most of
 * how it came to read as `is`, in order. The latest of those that are alike is
 * the one told.
 */
function sharesOf(
    was: string,
    is: string,
    changes: readonly Change[],
): readonly Change[] {
    let shares = closest(was, is, changes);
    for (;;) {
        const isWhole = wholeIn(was, is, shares);
        const whole = shares.filter(isWhole);
        if (whole.length === shares.length) {
            return shares;
        }
        shares = whole;
    }
}

/**
 * Whether a change is still all of what was edited there. Code that someone
 * else wrote right beside it is part of the same value, unless a comma or the
 * dot of a method is between them.
 */
function wholeIn(was: string, is: string, shares: readonly Change[]) {
    const rest = diffEdits(withShares(was, shares), is);
    const places = new Map(placesOf(shares).map((each) => [each.change, each]));
    const isApart = (before: string, after: string) =>
        /[,{]\s*$/.test(before) || /^\s*[,.}]/.test(after);
    return (share: Change) => {
        const { end, start } = places.get(share)!;
        return rest.every(
            (each) =>
                each.end < start ||
                end < each.start ||
                (each.end === start && isApart(each.text, share.text)) ||
                (end === each.start && isApart(share.text, each.text)),
        );
    };
}

/** The changes that leave the fewest characters of `is` and `was` untold. */
function closest(
    was: string,
    is: string,
    changes: readonly Change[],
): readonly Change[] {
    const width = is.length + 1;
    if (changes.length === 0 || (was.length + 1) * width > MOST) {
        return [];
    }
    const startingAt = Map.groupBy(changes.toReversed(), ({ from }) => from);
    // The least that it costs to get from each place in both to their ends.
    const costs = new Uint32Array((was.length + 1) * width);
    const costOf = (at: number, isAt: number) => costs[at * width + isAt];
    const made = new Map<number, Change>();
    for (let at = was.length; at >= 0; at--) {
        for (let isAt = is.length; isAt >= 0; isAt--) {
            const [isLast, isIsLast] = [at === was.length, isAt === is.length];
            if (isLast && isIsLast) {
                continue;
            }
            let cost = Math.min(
                isLast ? Infinity : costOf(at + 1, isAt) + UNTOLD,
                isIsLast ? Infinity : costOf(at, isAt + 1) + UNTOLD,
                !isLast && !isIsLast && was[at] === is[isAt]
                    ? costOf(at + 1, isAt + 1)
                    : Infinity,
            );
            for (const change of startingAt.get(at) ?? []) {
                const { text, to } = change;
                if ((at < to || text !== '') && is.startsWith(text, isAt)) {
                    const told = costOf(to, isAt + text.length) + 1;
                    if (told < cost) {
                        cost = told;
                        made.set(at * width + isAt, change);
                    }
                }
            }
            costs[at * width + isAt] = cost;
        }
    }
    const shares: Change[] = [];
    let [at, isAt] = [0, 0];
    while (at < was.length || isAt < is.length) {
        const change = made.get(at * width + isAt);
        const cost = costOf(at, isAt);
        if (change) {
            shares.push(change);
            [at, isAt] = [change.to, isAt + change.text.length];
        } else if (
            at < was.length &&
            was[at] === is[isAt] &&
            cost === costOf(at + 1, isAt + 1)
        ) {
            [at, isAt] = [at + 1, isAt + 1];
        } else if (at < was.length && cost === costOf(at + 1, isAt) + UNTOLD) {
            at++;
        } else {
            isAt++;
        }
    }
    return shares;
}
