import { applyEdits, type SourceEdit, undone } from '@shoreline/lang';
import * as Y from 'yjs';
import { replaceInText } from '../../shared/yText';
import { charsOf, type Code, codeOf } from './yjsUndoChars';
import {
    BEFORE,
    type Before,
    goOn,
    type Ids,
    keyOf,
    type StackItem,
    type Way,
} from './yjsUndoMemory';
import { movedWith } from './yjsUndoMoves';
import type { TextChar } from './yjsUndoNearby';

function idsOf(chars: readonly TextChar[]): Ids {
    const ids = Y.createDeleteSet();
    for (const [client, own] of Map.groupBy(chars, ({ id }) => id.client)) {
        ids.clients.set(
            client,
            own.map(({ id }) => ({ clock: id.clock, len: 1 })),
        );
    }
    return Y.mergeDeleteSets([ids]);
}

/** What a step does to a text. */
interface Taken {
    /** The edits to make after it, and the text it leaves for them. */
    readonly edits: readonly (readonly SourceEdit[])[];
    readonly next: string;
    /** Whether the edits only put back what it would take out. */
    readonly isNone: boolean;
    /** What it is to do with the step before it, as that would spoil code. */
    readonly waiting: StackItem | null;
}

/** Has `step`, taken next, leave what others made theirs since. */
function leaveTheirs(
    code: Code,
    step: StackItem,
    prior: StackItem | undefined,
    way: Way,
): Taken {
    const { source } = code;
    const { chars, end, start } = charsOf(code, step, prior, way);
    const { edits: all, stays, text: left, waits } = undone(chars);
    const next = source.slice(0, start) + left + source.slice(end);
    const waiting = waits.size > 0 ? waitingOf(step, chars, waits) : null;
    const edits = all
        .filter(({ length }) => length > 0)
        .map((each) =>
            each.map((edit) => ({
                ...edit,
                end: start + edit.end,
                start: start + edit.start,
            })),
        );
    step.insertions = idsOf(chars.filter(({ is }, i) => is && !stays[i]));
    step.deletions = idsOf(chars.filter(({ is }, i) => !is && stays[i]));
    const made = edits.reduce((was, each) => applyEdits(was, each).text, next);
    const isNone = edits.length > 0 && made === source;
    const lost = chars.filter(
        ({ is, stays: isBack }, i) =>
            isBack && !(isNone ? is : stays[i]) && !waits.has(i),
    );
    const kept = chars.filter(
        ({ is, isTaken, stays: isOthers }, i) =>
            !waits.has(i) &&
            (isTaken || (is && !isOthers && (isNone || stays[i]))),
    );
    if (lost.length + kept.length > 0) {
        // The steps before this one were made in a text with the one, not the other.
        goOn((step.meta.get(BEFORE) as Before).moment, {
            gone: new Map(lost.map(({ id, text: char }) => [keyOf(id), char])),
            left: new Set(kept.map(({ id }) => keyOf(id))),
            way,
        });
    }
    return { edits, isNone, next, waiting };
}

/**
 * What `step` did of some characters, as a step of its own, and what it took out
 * of what it wrote, which was between others.
 */
function waitingOf(
    step: StackItem,
    chars: readonly TextChar[],
    waits: ReadonlySet<number>,
): StackItem {
    const own = chars.filter(
        ({ is, isOwn, isTaken }, i) =>
            isOwn && (waits.has(i) || !(is || isTaken)),
    );
    const others = chars.filter(({ isOwn }, i) => !isOwn && waits.has(i));
    return {
        deletions: idsOf(others),
        insertions: idsOf(own),
        meta: new Map(step.meta),
    };
}

/** Has `last` go on to what `waiting` did. */
function goOnTo(last: StackItem, waiting: StackItem): void {
    const [one, other]: Before[] = [last, waiting].map(({ meta }) =>
        meta.get(BEFORE),
    );
    const { written } = other;
    const deletions = Y.mergeDeleteSets([last.deletions, waiting.deletions]);
    last.meta.set(BEFORE, {
        ...one,
        deletions,
        turns: [
            ...one.turns,
            { deletions: one.deletions, written },
            ...other.turns,
        ],
    } satisfies Before);
    last.deletions = deletions;
    last.insertions = Y.mergeDeleteSets([last.insertions, waiting.insertions]);
}

/**
 * Undoes or redoes the last step that changes the text. Where someone else has
 * changed it since, that leaves what is theirs, and the commas and braces that
 * it needs. What would spoil a statement goes along with the step before. All of
 * it is one step to redo or undo.
 */
export function takeStep(
    undoManager: Y.UndoManager,
    text: Y.Text,
    way: Way,
): void {
    const stack =
        way === 'undo' ? undoManager.undoStack : undoManager.redoStack;
    let code = codeOf(text);
    for (let step = stack.at(-1); step; step = stack.at(-1)) {
        const older = way === 'undo' ? movedWith(code, stack) : null;
        if (older) {
            // Undoing one half of a move that others changed would leave two.
            stack.pop();
            goOnTo(older, step);
            continue;
        }
        const taken = leaveTheirs(code, step, stack.at(-2), way);
        const { edits, isNone, next, waiting } = taken;
        // One that has nothing left would have the manager go on to the next.
        const rest = stack.splice(0, stack.length - 1);
        const isLast = rest.length === 0;
        if (waiting && isLast) {
            rest.push(waiting);
        } else if (waiting) {
            goOnTo(rest.at(-1)!, waiting);
        }
        if (isNone) {
            stack.pop();
        } else if (edits.length === 0) {
            undoManager[way]();
        } else {
            takeWith(undoManager, way, () => {
                if (text.toJSON() === next) {
                    edits.forEach((each) => makeEdits(text, each));
                }
            });
        }
        stack.unshift(...rest);
        if (isLast || text.toJSON() !== code.source) {
            return;
        }
        if (step.insertions.clients.size + step.deletions.clients.size > 0) {
            // The text is the same, but of other characters.
            code = codeOf(text);
        }
    }
}

/** Undoes or redoes the last step, with what `write` does as part of it. */
function takeWith(
    undoManager: Y.UndoManager,
    way: Way,
    write: () => void,
): void {
    const flag = way === 'undo' ? 'undoing' : 'redoing';
    try {
        undoManager.doc.transact(() => {
            // It goes on until the end of the transaction, for the manager.
            undoManager.currStackItem = undoManager[way]();
            undoManager[flag] = true;
            write();
        }, undoManager);
    } finally {
        undoManager.currStackItem = null;
        undoManager[flag] = false;
    }
}

function makeEdits(text: Y.Text, edits: readonly SourceEdit[]): void {
    for (const { end, start, text: added } of edits.toReversed()) {
        replaceInText(text, start, end - start, added, false);
    }
}
