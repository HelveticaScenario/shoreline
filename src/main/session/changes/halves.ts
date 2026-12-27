import { oncePer, type PatchSlotNode, type SourceSpan } from '@shoreline/lang';
import { type Change, textOf } from './changes';
import { followedIn } from './following';
import { type Gone, goneFrom, type Tracked } from './items';
import { playedOf, readPatch } from './patches';
import { codeStart, type Place, placesOf, wholeAt } from './places';

/** The change that takes some code away, and the one that it is new in. */
export type Move = readonly [gone: Change, made: Change];

/** An item that is gone in one change and new in another one. */
export interface Moved {
    readonly gone: Gone;
    readonly at: SourceSpan;
    /** Where the change is that has it now, and others that it is in. */
    readonly made: Place;
    readonly others: readonly Place[];
}

/** What someone moved or renamed, whoever has either half since. */
export const movedIn = oncePer((state: Tracked): readonly Moved[] => {
    const text = textOf(state);
    const places = placesOf(state.changes);
    const followed = followedIn(state.followed);
    return goneFrom(state).flatMap((gone) => {
        const { isInside, item } = gone;
        const at = isInside ? null : followed(gone)?.at;
        if (!at) {
            return [];
        }
        const first = codeStart(text, at);
        const made = places.find(
            ({ end, start }) => start <= first && first < end,
        );
        if (!made || made.change === gone.change) {
            return [];
        }
        const whole = wholeAt(text, item.kind, at);
        const others = places.filter(
            (each) =>
                each !== made &&
                each.change !== gone.change &&
                each.change.owner === made.change.owner &&
                each.start < whole.end &&
                whole.start < each.end,
        );
        return [{ at: whole, gone, made, others }];
    });
});

/** The halves of what moved: what takes it away, and what it is new in. */
export const movesOf = (state: Tracked): Move[] =>
    movedIn(state).flatMap(({ gone: { change }, made, others }) =>
        [made, ...others].map((each) => [change, each.change] as const),
    );

/** What takes away code that `author` deleted from where someone moved it. */
export function lostTo(state: Tracked, author: string): Change[] {
    const followed = followedIn(state.followed);
    return goneFrom(state)
        .filter((gone) => !gone.isInside && followed(gone)?.by === author)
        .map(({ change }) => change);
}

/** The statement that plays of each in the text that is one, by any name. */
export const wasOf = oncePer(
    (state: Tracked): ReadonlyMap<PatchSlotNode, PatchSlotNode> => {
        const { slots } = readPatch(textOf(state)).tree;
        const moved = movedIn(state).flatMap(({ at, gone: { item } }) => {
            const now = slots.find(({ span }) => span.start === at.start);
            return item.kind === 'statement' && now
                ? [[now, item.slot] as const]
                : [];
        });
        return new Map([...moved, ...playedOf(state)]);
    },
);

/**
 * `plays`, with both halves of each move that they have one of. With one, an
 * update would have the code twice or not at all.
 */
export function withHalves(
    moves: readonly Move[],
    plays: Iterable<Change>,
): ReadonlySet<Change> {
    const all = new Set(plays);
    let move: Move | undefined;
    do {
        move = moves.find(([gone, made]) => all.has(gone) !== all.has(made));
        move?.forEach((change) => all.add(change));
    } while (move);
    return all;
}
