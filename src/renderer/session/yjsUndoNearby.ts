import type { UndoneChar } from '@shoreline/lang';
import type * as Y from 'yjs';

/** A character of a text, or one that it had, with the ID that it has now. */
export interface TextChar extends UndoneChar {
    readonly id: Y.ID;
    /** Whether the step wrote it. */
    readonly isOwn: boolean;
}

/** The characters that are gone from right beside where they were written again. */
function writtenAgain(chars: readonly TextChar[]): ReadonlySet<number> {
    const again = new Set<number>();
    const isAt = (from: number, code: readonly TextChar[]) =>
        code.every(({ text }, i) => {
            const char = chars[from + i];
            return char?.is && char.text === text;
        });
    for (let i = 0; i < chars.length; i++) {
        const from = i;
        while (chars[i] && !chars[i].is) {
            i++;
        }
        const code = chars.slice(from, i);
        if (isAt(from - code.length, code) || isAt(i, code)) {
            code.forEach((_, k) => again.add(from + k));
        }
    }
    return again;
}

/**
 * The characters less the statements that are gone and that have two others
 * which are gone between them and what a step did: a text that was replaced
 * whole has all of what it was in one place.
 */
export function nearOwn(chars: readonly TextChar[]): TextChar[] {
    const isOwn = ({ is, isOwn: isWritten, isTaken, stays }: TextChar) =>
        isWritten || isTaken || is !== stays;
    const [first, last] = [chars.findIndex(isOwn), chars.findLastIndex(isOwn)];
    const isEnd = (i: number) =>
        chars[i].text === '\n' && /[^\s)\]}]/.test(chars[i + 1]?.text ?? '');
    const again = writtenAgain(chars);
    const far = new Set<number>();
    for (const step of [-1, 1]) {
        let gone: number[] = [];
        let count = 0;
        for (let i = step < 0 ? first - 1 : last + 1; chars[i]; i += step) {
            if (chars[i].is || again.has(i)) {
                gone = [];
                continue;
            }
            const isLineEnd = isEnd(i);
            if (step > 0 || !isLineEnd) {
                gone.push(i);
            }
            if (isLineEnd) {
                if (count >= 2) {
                    gone.forEach((at) => far.add(at));
                }
                count++;
                gone = step < 0 ? [i] : [];
            }
        }
    }
    return chars.filter((_, i) => !far.has(i));
}
