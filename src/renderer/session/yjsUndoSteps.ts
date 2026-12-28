import {
    applyEdits,
    type SourceEdit,
    type SourceSpan,
    statementStarts,
    undone,
} from '@shoreline/lang';
import * as Y from 'yjs';
import { replaceInText } from '../../shared/yText';
import {
    BEFORE,
    type Before,
    type Counts,
    eachOf,
    goOn,
    type Ids,
    keyOf,
    type Moment,
    olderIdsOf,
    type StackItem,
    type Way,
} from './yjsUndoMemory';
import { nearOwn, type TextChar } from './yjsUndoNearby';

interface Placed extends SourceSpan {
    readonly item: Y.Item;
}

/** The items that a text has or had, each with where that is in the text. */
function itemsOf(text: Y.Text): Placed[] {
    const items: Placed[] = [];
    let start = 0;
    for (let item = text._start; item; item = item.right) {
        const { countable, deleted, length, redone } = item;
        const end = start + (countable && !deleted ? length : 0);
        if (!redone && (countable || deleted)) {
            items.push({ end, item, start });
        }
        start = end;
    }
    return items;
}

/** A text with what it is of, and where its statements start. */
interface Code {
    readonly items: readonly Placed[];
    readonly olderOf: ReturnType<typeof olderIdsOf>;
    readonly source: string;
    readonly starts: readonly number[];
}

function codeOf(text: Y.Text): Code {
    const source = text.toJSON();
    return {
        items: itemsOf(text),
        olderOf: olderIdsOf(text),
        source,
        starts: statementStarts(source),
    };
}

/** The statements that a step did something in, and the ones beside them. */
interface Around extends SourceSpan {
    /**
     * The characters that they have, and all that are known of those that they
     * had, in order.
     */
    readonly chars: readonly TextChar[];
}

/** What undoing `step` finds in a text, with `prior` the step before it. */
function charsOf(
    { items, olderOf, source, starts }: Code,
    step: StackItem,
    prior: StackItem | undefined,
    way: Way,
): Around {
    const before: Before = step.meta.get(BEFORE);
    const gone = new Map<string, string>();
    const left = new Set<string>();
    for (let at: Moment | undefined = before.moment; at; at = at.next) {
        if (at.way === undefined || at.way === way) {
            at.gone.forEach((char, key) => gone.set(key, char));
            at.left?.forEach((key) => left.add(key));
        }
    }
    /** Whether the step wrote a character. */
    const isAdded = (id: Y.ID | undefined): boolean =>
        id !== undefined &&
        (Y.isDeleted(step.insertions, id) || isAdded(olderOf(id)));
    /** Whether a character was written by the time of `counts`. */
    const isIn = (counts: Counts, id: Y.ID): boolean => {
        const older = olderOf(id);
        return older
            ? isIn(counts, older)
            : id.clock < (counts.get(id.client) ?? 0);
    };
    const isLeft = (id: Y.ID | undefined): boolean =>
        id !== undefined && (left.has(keyOf(id)) || isLeft(olderOf(id)));
    const { turns, written } = before;
    /** How often the step had gone on once it deleted a character. */
    const takenAt = (id: Y.ID): number => {
        const next = turns.findIndex((turn) => Y.isDeleted(turn.deletions, id));
        return next === -1 ? turns.length : next;
    };
    const writtenAt = (id: Y.ID): number =>
        turns.filter((turn) => !isIn(turn.written, id)).length;
    /** The last text from one on, before any that was there, if some is gone. */
    const goneFrom = (near: Placed | undefined, by: -1 | 1) => {
        let far = near;
        let at = near ? items.indexOf(near) + by : -1;
        for (; items[at]; at += by) {
            const { deleted, id } = items[at].item;
            const wasThere = isIn(written, id);
            if (wasThere && !deleted) {
                break;
            }
            far = wasThere || far !== near ? items[at] : far;
        }
        return far;
    };
    const own = items.filter(({ item }) => {
        let isOwn = false;
        eachOf(item, (id) => {
            isOwn ||= Y.isDeleted(step.deletions, id) || isAdded(id);
        });
        return isOwn;
    });
    const [first, last] = [own.at(0)?.start ?? 0, own.at(-1)?.end ?? 0];
    // What others wrote again is on either side of what they took out.
    const start = Math.min(
        goneFrom(own.at(0), -1)?.start ?? 0,
        starts.filter((at) => at <= first).at(-2) ?? 0,
    );
    const end = Math.max(
        goneFrom(own.at(-1), 1)?.end ?? 0,
        starts.filter((at) => at > last).at(1) ?? source.length,
    );
    const chars: TextChar[] = [];
    for (const { end: to, item, start: from } of items) {
        const { deleted } = item;
        if (to < start || from > end) {
            continue;
        }
        let at = from;
        eachOf(item, (id, char) => {
            const place = deleted ? at : at++;
            if (!deleted && (place < start || place >= end)) {
                return;
            }
            const lost = deleted ? gone.get(keyOf(id)) : undefined;
            const isBack = deleted && Y.isDeleted(step.deletions, id);
            const isOwn = isAdded(id);
            const isKnown = !deleted || isBack || isOwn || lost !== undefined;
            const isOlder =
                !isKnown &&
                prior !== undefined &&
                Y.isDeleted(prior.deletions, id) &&
                !Y.isDeleted(prior.insertions, id);
            const known = lost ?? (isKnown || isOlder ? char : '');
            if (known !== '') {
                const was =
                    !isOwn && !isOlder && !isLeft(id) && isIn(written, id);
                chars.push({
                    id,
                    is: !deleted,
                    isOwn,
                    isTaken: isOwn && lost !== undefined,
                    stays: !isOwn && (isBack || !deleted),
                    text: known,
                    was,
                    ...(isBack && { takenAt: takenAt(id) }),
                    ...(!was && !isOwn && { writtenAt: writtenAt(id) }),
                    ...(isOlder && { isOlder }),
                    ...(isBack &&
                        prior &&
                        Y.isDeleted(prior.insertions, id) && {
                            isByOlder: true,
                        }),
                });
            }
        });
    }
    return { chars: nearOwn(chars), end, start };
}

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

/** Has the last of `steps` go on to what `waiting` did, or has that as the first. */
function goOnTo(steps: StackItem[], waiting: StackItem): void {
    const last = steps.at(-1);
    if (!last) {
        steps.push(waiting);
        return;
    }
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
        const taken = leaveTheirs(code, step, stack.at(-2), way);
        const { edits, isNone, next, waiting } = taken;
        // One that has nothing left would have the manager go on to the next.
        const rest = stack.splice(0, stack.length - 1);
        const isLast = rest.length === 0;
        if (waiting) {
            goOnTo(rest, waiting);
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
