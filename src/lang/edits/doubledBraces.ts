import type { ListKind } from '../codePieces';
import { nameOf } from './apart';
import {
    listParts,
    optionsOf,
    type Part,
    type PartList,
    spanOf,
} from './listParts';
import { isBack, isNew, type UndoneChar, versionOf } from './undoneText';

/**
 * The places of braces that are there twice around the same options, where some
 * that were deleted come back: those that are there already, or were put there
 * by what is undone.
 */
export function doubledBraces(
    chars: readonly UndoneChar[],
): ReadonlySet<number> {
    const { at, text } = versionOf(chars, (char) => char.is || isBack(char));
    const { parts, pieces } = listParts(text);
    const charAt = (k: number) => chars[at[pieces[k].start]];
    const isGoing = (k: number) => !charAt(k).stays;
    const isOld = (k: number) => isBack(charAt(k));
    const doubled = new Set<number>();
    /** Leaves out a brace, and the space on its inside. */
    const drop = (k: number) => {
        const { end, opens, start } = pieces[k];
        const isInside = (i: number) =>
            text[i] === ' ' && isBack(chars[at[i]]) === isBack(charAt(k));
        let [from, to] = [start, end];
        if (opens === undefined) {
            while (isInside(from - 1)) {
                from--;
            }
        } else {
            while (isInside(to)) {
                to++;
            }
        }
        at.slice(from, to).forEach((i) => doubled.add(i));
    };
    /** Leaves out the comma before a brace, if nothing is left before that. */
    const dropComma = (k: number) => {
        const { start, text: comma } = pieces[k - 1];
        const prior = pieces.findLast((_, i) => i < k - 1 && !isGoing(i));
        if (comma === ',' && prior?.opens !== undefined) {
            at.slice(start, pieces[k].start).forEach((i) => doubled.add(i));
        }
    };
    const visitOptions = ({ first, last, parts: entries }: PartList) => {
        for (const entry of entries) {
            const inner = entry.lists.find(
                (list) => list.first === entry.first,
            );
            if (inner?.kind !== '{') {
                continue;
            }
            const isNone = (from: number, to: number, isBeside: boolean) =>
                pieces
                    .slice(from, to)
                    .every(
                        ({ text: code }, i) =>
                            code === ',' ||
                            isGoing(from + i) ||
                            (isBeside && isOld(from + i)),
                    );
            // What was beside braces that come back is in none of them.
            const isStart = isNone(first + 1, inner.first, isOld(inner.first));
            const isEnd = isNone(inner.last + 1, last, isOld(inner.last));
            // Each pair that can go with every entry still in the other one.
            const pairs = [
                { isFree: true, pair: [inner.first, inner.last] },
                { isFree: isStart, pair: [first, inner.last] },
                { isFree: isEnd, pair: [inner.first, last] },
                { isFree: isStart && isEnd, pair: [first, last] },
            ].filter(({ isFree, pair }) => {
                const all = [first, inner.first, inner.last, last];
                const rest = all.filter((k) => !pair.includes(k));
                const [[isPairOld, ...olds], news] = [pair, rest].map((each) =>
                    each.map(isOld),
                );
                return (
                    isFree &&
                    olds.every((is) => is === isPairOld) &&
                    news.every((is) => is !== isPairOld)
                );
            });
            const found =
                pairs.find(({ pair }) => pair.every(isGoing)) ?? pairs.at(0);
            found?.pair.forEach(drop);
            if (found?.pair[0] === first) {
                dropComma(first);
            }
        }
    };
    /**
     * Makes one of two options that a call has, where others wrote only one. What
     * they gave a value anew has that one.
     */
    const join = (one: PartList, next: PartList) => {
        const [ends, nexts] = [one, next].map(({ first, last }) =>
            [first, last].map(charAt),
        );
        const isTheirs = (each: UndoneChar) => each.is && isNew(each);
        if (
            (ends.every(isBack) && nexts.every(isTheirs)) ||
            (ends.every(isTheirs) && nexts.every(isBack))
        ) {
            const [old, theirs] = ends.every(isBack)
                ? [one, next]
                : [next, one];
            const names = new Set(
                theirs.parts.map((part) => nameOf(text, pieces, part)),
            );
            const isAnew = (part: Part) =>
                nameOf(text, pieces, part) !== undefined &&
                names.has(nameOf(text, pieces, part));
            const leaveOut = (from: number, to: number) =>
                at.slice(from, to).forEach((i) => doubled.add(i));
            if (old.parts.every(isAnew)) {
                const [first, last] = [one, next].map((each) =>
                    spanOf(pieces, each),
                );
                if (old === one) {
                    leaveOut(first.start, last.start);
                } else {
                    leaveOut(first.end, last.end);
                }
                return;
            }
            drop(one.last);
            drop(next.first);
            const spans = old.parts.map((part) => spanOf(pieces, part));
            old.parts.forEach((part, i) => {
                const after = spans.at(i + 1);
                if (isAnew(part)) {
                    leaveOut(
                        after ? spans[i].start : spans[i - 1].end,
                        after?.start ?? spans[i].end,
                    );
                }
            });
        }
    };
    const visit = (all: readonly Part[], kind: ListKind) => {
        let last: PartList | null = null;
        for (const part of all) {
            const options = optionsOf(part, kind);
            if (options) {
                visitOptions(options);
            }
            if (options && last) {
                join(last, options);
            }
            last = options;
            part.lists.forEach((list) => visit(list.parts, list.kind));
        }
    };
    visit(parts, '');
    return doubled;
}
