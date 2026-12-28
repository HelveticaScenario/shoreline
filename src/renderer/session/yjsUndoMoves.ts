import * as Y from 'yjs';
import { charsOf, type Code } from './yjsUndoChars';
import {
    BEFORE,
    type Before,
    eachOf,
    keyOf,
    type Moment,
    type StackItem,
} from './yjsUndoMemory';
import type { TextChar } from './yjsUndoNearby';

/** How many steps back the other half of a move is looked for. */
const STEPS = 20;

/** A value can be written in two places, and is then none that moved. */
const isMoving = (code: string) => /[([{:]/.test(code);

/** Some code without the marks that keep it apart. */
const bareOf = (code: string) => code.replaceAll(/^[\s,]+|[\s,]+$/g, '');

const codeIn = (chars: readonly TextChar[], has: (char: TextChar) => boolean) =>
    bareOf(
        chars
            .filter(has)
            .map(({ text }) => text)
            .join(''),
    );

const isWritten = ({ isOwn }: TextChar) => isOwn;

/** The code that a step took out and did not write. */
function goneIn({ items }: Code, { deletions, insertions }: StackItem): string {
    let gone = '';
    for (const { item } of items) {
        if (!item.deleted) {
            continue;
        }
        eachOf(item, (id, char) => {
            if (Y.isDeleted(deletions, id) && !Y.isDeleted(insertions, id)) {
                gone += char;
            }
        });
    }
    return bareOf(gone);
}

/**
 * Whether a step can have written some code, by what is left of what it wrote.
 * It is much less work to tell than what that was.
 */
function canHave(
    { items, olderOf }: Code,
    { insertions }: StackItem,
    code: string,
): boolean {
    const isAdded = (id: Y.ID | undefined): boolean =>
        id !== undefined &&
        (Y.isDeleted(insertions, id) || isAdded(olderOf(id)));
    let left = '';
    let count = 0;
    for (const { item } of items) {
        // Steps are all of one client, and so is what they bring back.
        if (!insertions.clients.has(item.id.client)) {
            continue;
        }
        eachOf(item, (id, char) => {
            if (isAdded(id)) {
                count++;
                left += item.deleted ? '' : char;
            }
        });
    }
    let at = 0;
    const isIn = Array.from(bareOf(left)).every((char) => {
        at = code.indexOf(char, at) + 1;
        return at > 0;
    });
    return /\w/.test(left) && count >= code.length && isIn;
}

/** The characters from the first to the last that a step wrote. */
function writtenIn(chars: readonly TextChar[]): readonly TextChar[] {
    const isCode = (char: TextChar) =>
        isWritten(char) && /[^\s,]/.test(char.text);
    return chars.slice(
        chars.findIndex(isCode),
        chars.findLastIndex(isCode) + 1,
    );
}

/** What some characters read as when `step` was made. */
function codeBefore(
    { olderOf }: Code,
    chars: readonly TextChar[],
    step: StackItem,
): string {
    const { moment, written }: Before = step.meta.get(BEFORE);
    const gone = new Set<string>();
    for (let at: Moment | undefined = moment; at; at = at.next) {
        at.gone.forEach((_, key) => gone.add(key));
    }
    const wasWritten = (id: Y.ID): boolean => {
        const older = olderOf(id);
        return older
            ? wasWritten(older)
            : id.clock < (written.get(id.client) ?? 0);
    };
    return codeIn(
        chars,
        ({ id, is }) => wasWritten(id) && (is || gone.has(keyOf(id))),
    );
}

/** Whether others have the code that a step wrote read as something else since. */
function isChanged(written: readonly TextChar[]): boolean {
    const [own, now] = [
        codeIn(written, ({ is, isOwn, isTaken }) => isTaken || (isOwn && is)),
        codeIn(written, ({ is }) => is),
    ];
    return own !== '' && now !== '' && own !== now;
}

/**
 * Whether a step wrote some code, and others have changed that since. If it was
 * taken out in a later step, `cut`, it was still as written by then.
 */
function hasChanged(
    code: Code,
    step: StackItem,
    gone: string,
    cut?: StackItem,
): boolean {
    if (!canHave(code, step, gone)) {
        return false;
    }
    const { chars } = charsOf(code, step, undefined, 'undo');
    const written = writtenIn(chars);
    return (
        codeIn(chars, isWritten) === gone &&
        isChanged(written) &&
        (!cut || codeBefore(code, written, cut) === gone)
    );
}

/**
 * The step before the last one that has the other half of a move, if others have
 * changed what moved where it is: one step took the code out, and one wrote it.
 */
export function movedWith(
    code: Code,
    steps: readonly StackItem[],
): StackItem | null {
    const last = steps.at(-1)!;
    const own = goneIn(code, last);
    const older = steps.slice(-STEPS - 1, -1).findLast((step) => {
        const gone = goneIn(code, step);
        return (
            (isMoving(gone) && hasChanged(code, last, gone)) ||
            (isMoving(own) && hasChanged(code, step, own, last))
        );
    });
    return older ?? null;
}
