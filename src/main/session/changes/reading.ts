import {
    offsetAfter,
    pairSlots,
    type PatchSlotNode,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import { type Change, growth, type State, textOf, updateOf } from './changes';
import { bracesAround, mend } from './marks';
import { type Patch, readPatch } from './patches';
import { placesOf } from './places';
import { isWord } from './telling';

/** Whether the author's update reads as the text does, at `k` and beside it. */
export function isClear(state: State, k: number, author: string): boolean {
    const isTheirs = ({ owner }: Change) => owner !== author;
    const plays = new Set(state.changes.filter((each) => !isTheirs(each)));
    bracesAround(state, plays).forEach((change) => plays.add(change));
    const isOwn = (change: Change) => plays.has(change);
    const { edits, source } = mend(state, plays);
    const own = readPatch(source);
    const seam =
        state.changes[k].to +
        growth(state.changes.slice(0, k + 1).filter(isOwn));
    const hasComma = edits.some(
        ({ end, start, text }) =>
            start === end && start === seam && text.includes(','),
    );
    const live = readPatch(textOf(state));
    const isOneEntry =
        hasComma && isInEntry(live.source, placesOf(state.changes)[k].end);
    if (
        own.broken.length > 0 ||
        isOneEntry ||
        [k, k + 1].some((i) => isMuted(own, state, i, isOwn, edits)) ||
        (!hasComma && isOneWord(state, k))
    ) {
        return false;
    }
    const played = readPatch(state.playing).tree.slots;
    const inOwn = pairSlots(played, own.tree.slots);
    const inLive = pairSlots(played, live.tree.slots);
    const inOthers = pairSlots(
        played,
        readPatch(updateOf(state, isTheirs)).tree.slots,
    );
    // A statement that others deleted is not there for the author to delete.
    const isLost = played.some(
        (slot) => !inOwn.has(slot) && (inLive.has(slot) || !inOthers.has(slot)),
    );
    const pairs = pairSlots(own.tree.slots, live.tree.slots);
    const codeOf = ({ sourceText }: PatchSlotNode) => sourceText.trimEnd();
    return (
        !isLost &&
        [k, k + 1].every((i) => {
            const change = state.changes.at(i);
            if (change && isOwn(change) && /^\s+$/.test(change.text)) {
                return !isInside(own, state, i, isOwn, edits);
            }
            if (!change || !isOwn(change) || change.text === '') {
                return true;
            }
            const isCommented =
                commentAt(own, state, i, isOwn, edits) !== undefined;
            if (
                isCommented !==
                (commentAt(live, state, i, () => true) !== undefined)
            ) {
                return false;
            }
            const is = codeSpan(state, i, isOwn, edits);
            const seen = codeSpan(state, i, () => true);
            // A comment reads the same behind other code as on its own line.
            const isComment =
                startsComment(own, is.start) && startsComment(live, seen.start);
            const sides = isComment
                ? (['end'] as const)
                : (['start', 'end'] as const);
            return sides.every((side) => {
                const mine = statementAt(own, is[side]);
                const shared = statementAt(live, seen[side]);
                if (!mine || !shared) {
                    return mine === shared;
                }
                // One that has never played, or that they wrote all of, is as
                // whole in both.
                const end = shared.span.start + codeOf(shared).length;
                const isWhole =
                    !inOwn.has(mine) ||
                    (seen.start <= shared.span.start && end <= seen.end);
                return (
                    pairs.get(mine) === shared &&
                    (!isWhole || codeOf(mine) === codeOf(shared))
                );
            });
        })
    );
}

/**
 * Whether change `k`, which `picked` leave out, takes out code that is in a
 * comment without it, which starts in the change right before it, and is in none
 * in what plays.
 */
function isMuted(
    own: Patch,
    { changes, playing }: State,
    k: number,
    picked: (change: Change) => boolean,
    edits: readonly SourceEdit[],
): boolean {
    const change = changes.at(k);
    const prior = k > 0 ? changes[k - 1] : undefined;
    if (!change || change.text !== '' || picked(change)) {
        return false;
    }
    const { from, to } = change;
    const first = from + playing.slice(from, to).search(/\S|$/);
    const before = growth(changes.slice(0, k).filter(picked));
    const written = prior?.to === from && picked(prior) ? prior.text.length : 0;
    const [start, at] = [from - written, first].map(
        (each) => offsetAfter(edits, each + before) ?? each + before,
    );
    return (
        own.tree.parsed.comments.some(
            (each) => start <= each.start && each.start < at && at < each.end,
        ) &&
        !readPatch(playing).tree.parsed.comments.some(
            (each) => each.start < first && first < each.end,
        )
    );
}

/** Whether there is code of the same entry on both sides of a place. */
const isInEntry = (source: string, at: number): boolean =>
    /[^\s,([{]\s*$/.test(source.slice(0, at)) &&
    /^\s*(?!\/[/*])[^\s,)\]}]/.test(source.slice(at));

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

/**
 * Whether change `k` is in the middle of a statement, with `picked` made, and
 * then `edits`.
 */
function isInside(
    { tree }: Patch,
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
    edits: readonly SourceEdit[],
): boolean {
    const { from, text } = changes[k];
    const at = from + growth(changes.slice(0, k).filter(picked));
    const start = offsetAfter(edits, at) ?? at;
    return tree.slots.some(
        ({ span }) => span.start < start && start + text.length < span.end,
    );
}

/** Where the code of change `k` is, with `picked` made, and then `edits`. */
export function codeSpan(
    { changes }: State,
    k: number,
    picked: (change: Change) => boolean,
    edits: readonly SourceEdit[] = [],
): SourceSpan {
    const { from, text } = changes[k];
    const start = from + growth(changes.slice(0, k).filter(picked));
    const [first, last] = [
        start + (text.length - text.trimStart().length),
        start + text.trimEnd().length,
    ].map((at) => offsetAfter(edits, at) ?? at);
    return { end: last, start: first };
}

/** The statement that a place in a patch is in. */
export const statementAt = (
    { tree }: Patch,
    at: number,
): PatchSlotNode | undefined =>
    tree.slots.findLast(({ span }) => span.start <= at && at <= span.end);

/** The comment that the code of change `k` goes on, with `picked` made. */
export function commentAt(
    { tree }: Patch,
    state: State,
    k: number,
    picked: (change: Change) => boolean,
    edits: readonly SourceEdit[] = [],
): SourceSpan | undefined {
    const at = codeSpan(state, k, picked, edits).start;
    return tree.parsed.comments.find(
        ({ end, start, type }) =>
            start < at && (type === 'Line' ? at <= end : at < end),
    );
}

const startsComment = ({ tree }: Patch, at: number): boolean =>
    tree.parsed.comments.some(
        ({ start, type }) => type === 'Line' && start === at,
    );
