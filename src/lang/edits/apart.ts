import type { CodePiece } from '../codePieces';
import { listParts, type Part, type PartList, spanOf } from './listParts';
import { isBack, isNew, type UndoneChar, versionOf } from './undoneText';

/** A comma that was gone before the step, and is not known to have been there. */
export const COMMA: UndoneChar = {
    is: false,
    isTaken: false,
    stays: false,
    text: ',',
    was: false,
};

/**
 * Where a comma goes that is gone: an option comes back right beside one that
 * others wrote since, which has another name. The place is that of the
 * character after it.
 */
export function apart(chars: readonly UndoneChar[]): number[] {
    const { at, text } = versionOf(chars, ({ stays }) => stays);
    return at.filter((i, k) => {
        const [one, other] = [chars[at[k - 1]], chars[i]];
        if (
            !one ||
            !((isBack(one) && isNew(other)) || (isNew(one) && isBack(other)))
        ) {
            return false;
        }
        const names = namesAround(`${text.slice(0, k)},${text.slice(k)}`, k);
        return names !== null && names[0] !== names[1];
    });
}

/** The names of the options before and after the comma at an offset. */
function namesAround(source: string, at: number): [string, string] | null {
    const { parts, pieces } = listParts(source);
    const list = listAround(pieces, parts, at);
    if (list?.kind !== '{') {
        return null;
    }
    const [one, other] = [
        list.parts.findLast(({ last }) => pieces[last].end <= at),
        list.parts.find(({ first }) => at < pieces[first].start),
    ].map((part) => part && nameOf(source, pieces, part));
    return one && other ? [one, other] : null;
}

/** The innermost list that an offset is in. */
function listAround(
    pieces: readonly CodePiece[],
    parts: readonly Part[],
    at: number,
): PartList | undefined {
    const list = parts
        .flatMap(({ lists }) => lists)
        .find(
            ({ first, last }) =>
                pieces[first].start < at && at < pieces[last].start,
        );
    return list && (listAround(pieces, list.parts, at) ?? list);
}

/** The name of an entry of options, if it has one. */
export function nameOf(
    source: string,
    pieces: readonly CodePiece[],
    part: Part,
): string | undefined {
    const { end, start } = spanOf(pieces, part);
    return /^(['"]?)([\w$]+)\1\s*:/.exec(source.slice(start, end))?.[2];
}
