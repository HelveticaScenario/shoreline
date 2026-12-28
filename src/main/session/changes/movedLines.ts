import type { Made, Written } from './backlog';
import { NOBODY, type State, type TextEdit, textOf } from './changes';
import type { Now } from './goingBack';
import { heldBeside } from './goingOn';

/** Edits made in turn, and what they leave. */
interface Moved {
    readonly edits: readonly Made[];
    readonly now: Now;
}

/**
 * `edits` that move lines, told as cut and pasted if that is how they leave
 * others what is theirs, or null if they move none. `next` makes an edit.
 */
export function lineMove(
    now: Now,
    edits: readonly Written[],
    next: (now: Now, made: Made) => Now,
): Moved | null {
    const cut = movedLines(textOf(now.state), edits);
    if (!cut) {
        return null;
    }
    const [plain, pasted] = [edits, cut].map((told) =>
        told.reduce<Moved>(
            (moved, each) => {
                const { end, start } = each;
                const gone = textOf(moved.now.state).slice(start, end);
                const made = { ...edits[0], ...each, gone };
                return {
                    edits: [...moved.edits, made],
                    now: next(moved.now, made),
                };
            },
            { edits: [], now },
        ),
    );
    return isCut(now.state, plain, pasted) ? pasted : plain;
}

/**
 * `edits` that move lines past another one, as the moved lines cut and pasted,
 * or null if they are not that. The editor writes the other line on their far
 * side and deletes it where it was, which is no edit of what is in it.
 */
function movedLines(
    text: string,
    edits: readonly TextEdit[],
): readonly TextEdit[] | null {
    const [one, other] = edits;
    if (edits.length !== 2) {
        return null;
    }
    const isDown = one.text !== '';
    const by = one.text.length - (one.end - one.start);
    const then = { ...other, end: other.end - by, start: other.start - by };
    const [added, gone] = isDown ? [one, then] : [then, one];
    const was = text.slice(gone.start, gone.end);
    const [first, last] = isDown ? [was, added.text] : [added.text, was];
    const isMove =
        added.start === added.end &&
        gone.text === '' &&
        `${first}\n` === `\n${last}`;
    if (!isMove) {
        return null;
    }
    const code = isDown
        ? text.slice(added.start, gone.start)
        : text.slice(gone.end, added.start);
    const { length } = code;
    const [start, to] = isDown
        ? [added.start, gone.end - length]
        : [gone.end, gone.start];
    if (Math.min(start, to) > 0) {
        // Lines go with the line break before them.
        return [
            { end: start + length, start: start - 1, text: '' },
            { end: to - 1, start: to - 1, text: `\n${code}` },
        ];
    }
    // At the very top they go with the one after them, if they all have one.
    return text[Math.max(gone.end, added.start)] === '\n'
        ? [
              { end: start + length + 1, start, text: '' },
              { end: to, start: to, text: `${code}\n` },
          ]
        : null;
}

/**
 * Whether moved lines are told as cut and pasted, and not as the editor wrote
 * them: nobody loses an edit by it, and it takes back as much of what was moved
 * before.
 */
function isCut(before: State, plain: Moved, pasted: Moved): boolean {
    const [{ author }] = plain.edits;
    const heldBy = (state: State, but: string) => heldBeside(state, but);
    const [asWritten, asCut] = [plain, pasted].map(({ now }) => now.state);
    const least = heldBy(asWritten, NOBODY);
    return least < heldBy(before, NOBODY)
        ? heldBy(asCut, NOBODY) <= least
        : heldBy(before, author) <= heldBy(asCut, author);
}
