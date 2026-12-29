import { isTakenBack, type Written } from './backlog';
import {
    type Change,
    has,
    isAlike,
    rediff,
    type State,
    textOf,
} from './changes';
import { readPatch } from './patches';
import { checked } from './marks';
import { placesOf } from './places';
import { goesOn } from './placing';
import { waysOf } from './recalling';
import { entryIn, give, isInBrackets, isSeparator } from './telling';
import { isCommentMark, type Stretch, withBack } from './toldBack';

/**
 * `now`, which an edit to `before` left, with every change that its author took
 * from someone and that is there again given back: one that they undid, or that
 * they wrote beside and are done with. One that they typed again is theirs.
 */
export function givenBack(before: State, now: State, made: Written): State {
    const own = before.changes
        .filter(({ owner }) => owner === made.author)
        .flatMap((change) => waysOf(before.playing, change));
    const live = textOf(now);
    // Whoever types in it holds it until what they typed parses, and whoever
    // deletes some of what it takes to parse holds what is left.
    const isBroken =
        !isTakenBack(made) &&
        readPatch(live).broken.some(
            ({ end, start }) => start <= made.start && made.start <= end,
        );
    const gone = [...before.changes, ...cutFrom(before, made)];
    const isUncommented = ({ from, text, to }: Change) =>
        text === '' &&
        made.text !== '' &&
        isCommentMark(before.playing.slice(from, to));
    const canBeBack = (was: Change) =>
        !isBroken &&
        live.includes(was.text) &&
        (isTakenBack(made) ||
            ((!isSeparator(was.text) || isUncommented(was)) &&
                !own.some((each) => isAlike(entryOf(each), entryOf(was)))));
    const back = [...wholeLast(before.taken), ...before.changes]
        .filter(
            (was) =>
                was.owner !== made.author &&
                !has(now.changes, was) &&
                canBeBack(was),
        )
        .reduceRight((next, was) => {
            const told = withBack(next, was, made, before.changes, gone);
            return told !== next && !isTakenBack(made) && isWrittenOn(told, was)
                ? next
                : told;
        }, now);
    return isBroken ? back : withDeletions(before, back, made);
}

/** A change as what it is without the commas and the space around its code. */
const entryOf = (change: Change): Change => ({
    ...change,
    text: entryIn(change.text),
});

/** Whether what someone wrote right beside `was` is in the statement it starts. */
function isWrittenOn(state: State, was: Change): boolean {
    const { changes } = state;
    const k = changes.findIndex((each) => isAlike(each, was));
    return [k - 1, k + 1].some((i) => {
        const beside = changes.at(i);
        return (
            i >= 0 &&
            beside !== undefined &&
            (beside.to === was.from || was.to === beside.from) &&
            beside.owner !== was.owner &&
            goesOn(state, i, k)
        );
    });
}

/**
 * Changes that were taken, each after what is only the start or the end of it.
 * The later ones are given back first.
 */
const wholeLast = (taken: readonly Change[]): readonly Change[] =>
    taken.reduce<readonly Change[]>((all, was) => {
        const last = all.at(-1);
        const isPart =
            last?.owner === was.owner &&
            last.from === was.from &&
            last.to === was.to &&
            (last.text.startsWith(was.text) || last.text.endsWith(was.text));
        return all.toSpliced(isPart ? -1 : all.length, 0, was);
    }, []);

/** Whether what plays in a stretch is whole entries of a list. */
function isEntries(playing: string, { from, to }: Stretch): boolean {
    const text = playing.slice(from, to);
    return (
        (/^\s*,/.test(text) || /[,[{(]\s*$/.test(playing.slice(0, from))) &&
        (/,\s*$/.test(text) || /^\s*[,\]})]/.test(playing.slice(to)))
    );
}

/**
 * `now` with each deletion of someone else's that an edit left as it was theirs
 * again, as is one of list entries that it only goes on around: what those
 * delete was not there for the edit's author to delete. Entries go with the list
 * that they are in.
 */
const withDeletions = (before: State, now: State, { author }: Written): State =>
    now.changes.reduceRight((next, change, k) => {
        const { from, to } = change;
        if (
            change.owner !== author ||
            change.text !== '' ||
            has(before.changes, change)
        ) {
            return next;
        }
        const theirs = before.changes.filter(
            (each) =>
                each.owner !== author &&
                each.text === '' &&
                each.from < each.to &&
                from <= each.from &&
                each.to <= to &&
                (isAlike(each, change) ||
                    (isEntries(before.playing, each) &&
                        !isInBrackets(before.playing, each, change))),
        );
        if (theirs.length === 0) {
            return next;
        }
        if (theirs.some((each) => isAlike(each, change))) {
            return give(next, k, theirs[0].owner);
        }
        const cuts = [
            from,
            ...theirs.flatMap((each) => [each.from, each.to]),
            to,
        ];
        const parts = cuts.slice(1).flatMap((end, i) => {
            const owner = i % 2 === 0 ? author : theirs[(i - 1) / 2].owner;
            return cuts[i] < end
                ? [{ from: cuts[i], owner, text: '', to: end }]
                : [];
        });
        const told = rediff(
            next,
            [k, k + 1],
            [from, to],
            parts.map((each) => ({ ...each, owner: author })),
        );
        const apart = parts.reduce(
            (state, { owner }, i) => give(state, k + i, owner),
            told,
        );
        const isRead = [...new Set(parts.map(({ owner }) => owner))].every(
            (owner) => faultsOf(apart, owner) <= faultsOf(next, owner),
        );
        return told !== next && isRead ? apart : next;
    }, now);

/** How much is wrong with the update of `author`. */
const faultsOf = (state: State, author: string): number =>
    checked(
        state,
        new Set(state.changes.filter(({ owner }) => owner === author)),
    ).faults.length;

/** What plays of the code that an edit replaces. */
function cutFrom(state: State, { end, start }: Written): Stretch[] {
    const places = placesOf(state.changes);
    return [...places, null]
        .map((next, k) => {
            const prior = places[k - 1];
            const shift = (prior?.end ?? 0) - (prior?.change.to ?? 0);
            return {
                from: Math.max(start, prior?.end ?? 0) - shift,
                to: Math.min(end, next?.start ?? end) - shift,
            };
        })
        .filter(({ from, to }) => from < to);
}
