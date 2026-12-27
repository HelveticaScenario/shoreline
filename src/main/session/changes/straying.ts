import {
    pairSlots,
    surePairOf,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, type State, textOf, updateOf } from './changes';
import { type Patch, readPatch } from './patches';
import { isSeparator } from './telling';

/** The statement or comment that a piece of code is in, unless it is broken. */
type Home = PatchSlotNode | SourceSpan | null;

/** Code of an update, with where it is there and in the texts that have it. */
interface Piece {
    readonly home: Home;
    readonly played: Home;
    readonly live: Home;
}

/** Tells the home of each place of a text, asked for in order. */
function homesIn(
    { tree }: Patch,
    homeOf = (slot: PatchSlotNode) => slot,
): (at: number) => Home {
    const after = <T>(all: readonly T[], endOf: (each: T) => number) => {
        let i = 0;
        return (at: number): T | undefined => {
            while (i < all.length && endOf(all[i]) <= at) {
                i++;
            }
            return all.at(i);
        };
    };
    const comment = after(tree.parsed.comments, ({ end }) => end);
    const slot = after(
        tree.slots,
        ({ sourceText, span }) => span.start + sourceText.trimEnd().length,
    );
    return (at) => {
        const around = comment(at);
        const next = slot(at);
        if (around && around.start <= at) {
            return around;
        }
        return next && !next.broken && next.span.start <= at
            ? homeOf(next)
            : null;
    };
}

/** The live text's homes, where a statement is the one that plays of it. */
function liveHomes(state: State): (slot: PatchSlotNode) => PatchSlotNode {
    const live = readPatch(textOf(state)).tree.slots;
    const played = readPatch(state.playing).tree.slots;
    const was = pairSlots(live, played);
    // A home is asked for at each place of a statement, and pairing is slow.
    const homes = new Map(
        live.map((slot) => [
            slot,
            was.get(slot) ?? surePairOf(played, live, slot) ?? slot,
        ]),
    );
    return (slot) => homes.get(slot)!;
}

/** The code of the update that `picked` make, in order. */
function piecesOf(state: State, picked: (change: Change) => boolean): Piece[] {
    const { changes, playing } = state;
    const homeIn = homesIn(readPatch(updateOf(state, picked)));
    const homeInLive = homesIn(readPatch(textOf(state)), liveHomes(state));
    const homeInPlayed = homesIn(readPatch(playing));
    const pieces: Piece[] = [];
    let at = 0;
    let liveAt = 0;
    const add = (
        text: string,
        isPicked: boolean,
        isLive: boolean,
        from: number | null,
    ) => {
        const length = isPicked ? text.length : 0;
        for (let i = 0; i < length; i++) {
            const last = pieces.at(-1);
            const piece = {
                home: homeIn(at + i),
                live: isLive ? homeInLive(liveAt + i) : null,
                played: from === null ? null : homeInPlayed(from + i),
            };
            const isSame =
                last?.home === piece.home &&
                last.live === piece.live &&
                last.played === piece.played;
            if (!isSeparator(text[i]) && !isSame) {
                pieces.push(piece);
            }
        }
        at += length;
        liveAt += isLive ? text.length : 0;
    };
    let last = 0;
    for (const change of changes) {
        const { from, text, to } = change;
        const isPicked = picked(change);
        add(playing.slice(last, from), true, true, last);
        add(playing.slice(from, to), !isPicked, false, from);
        add(text, isPicked, true, null);
        last = to;
    }
    add(playing.slice(last), true, true, last);
    return pieces;
}

const homesOf = ({ live, played }: Piece) =>
    [live, played].filter((home) => home !== null);

/** Whether code in one place was in one before, in what plays or in the text. */
function areTogether(pieces: readonly Piece[]): boolean {
    const known = pieces.filter((piece) => homesOf(piece).length > 0);
    const seen = new Set(known.slice(0, 1).flatMap(homesOf));
    let rest = known;
    let before: number;
    do {
        before = rest.length;
        rest = rest.filter((piece) => {
            const homes = homesOf(piece);
            const isSeen = homes.some((home) => seen.has(home));
            if (isSeen) {
                homes.forEach((home) => seen.add(home));
            }
            return !isSeen;
        });
    } while (rest.length > 0 && rest.length < before);
    return rest.length === 0;
}

/**
 * How many statements and comments of an update have code in them that is
 * together neither in what plays nor in the text everyone sees: someone else's
 * change, which the update leaves out, keeps it apart.
 */
export function straysIn(
    state: State,
    picked: (change: Change) => boolean,
): number {
    const places = Map.groupBy(piecesOf(state, picked), ({ home }) => home);
    return [...places].filter(
        ([home, pieces]) => home !== null && !areTogether(pieces),
    ).length;
}
