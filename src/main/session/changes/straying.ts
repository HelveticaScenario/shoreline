import {
    offsetAfter,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, textOf } from './changes';
import { wasOf } from './halves';
import type { Tracked } from './items';
import { mend } from './marks';
import { type Patch, readPatch } from './patches';
import { isSeparator } from './telling';

/** The statement or comment that a piece of code is in, unless it is broken. */
type Home = PatchSlotNode | SourceSpan | null;

const isComment = (home: Home) => home !== null && !('span' in home);

/** Code of an update, with where it is there and in the texts that have it. */
interface Piece {
    readonly home: Home;
    /** Whether it is a comment, or part of one that was written with its words. */
    readonly isRemark: boolean;
    readonly played: Home;
    readonly live: Home;
    /** Whether it is new and in a comment, and in none in what everyone sees. */
    readonly isMuted: boolean;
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

/** The code of the update that `picked` make, in order. */
function piecesOf(state: Tracked, picked: ReadonlySet<Change>): Piece[] {
    const { changes, playing } = state;
    const { edits, source } = mend(state, picked);
    const homeOf = homesIn(readPatch(source));
    // A comma that the update does not have is nowhere in it.
    const homeIn = (at: number): Home => {
        const place = offsetAfter(edits, at);
        return place === null ? null : homeOf(place);
    };
    const homeInLive = homesIn(
        readPatch(textOf(state)),
        (slot) => wasOf(state).get(slot) ?? slot,
    );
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
        const hasRemark = from === null && /\/[/*]\s*\w/.test(text);
        for (let i = 0; i < length; i++) {
            const last = pieces.at(-1);
            const home = homeIn(at + i);
            const live = isLive ? homeInLive(liveAt + i) : null;
            const piece = {
                home,
                isMuted:
                    from === null &&
                    isComment(home) &&
                    live !== null &&
                    !isComment(live),
                isRemark: hasRemark && isComment(home) && isComment(live),
                live,
                played: from === null ? null : homeInPlayed(from + i),
            };
            const isSame =
                last?.home === piece.home &&
                last.isMuted === piece.isMuted &&
                last.isRemark === piece.isRemark &&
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
        const isPicked = picked.has(change);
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
export function straysIn(state: Tracked, picked: ReadonlySet<Change>): number {
    const places = Map.groupBy(piecesOf(state, picked), ({ home }) => home);
    return [...places].filter(
        ([home, pieces]) =>
            home !== null &&
            (pieces.some(({ isMuted }) => isMuted) ||
                !areTogether(pieces.filter(({ isRemark }) => !isRemark))),
    ).length;
}
