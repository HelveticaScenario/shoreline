import * as Y from 'yjs';

export type StackItem = Y.UndoManager['undoStack'][number];
export type Ids = StackItem['insertions'];
export type Way = 'undo' | 'redo';

/** What was deleted at a time, by ID, and the next time that others made edits. */
export interface Moment {
    gone: ReadonlyMap<string, string>;
    /** What a step wrote and did not take back, as those before it had none of it. */
    left?: ReadonlySet<string>;
    /** Which steps it is so for, if not for all: those to undo or to redo. */
    way?: Way;
    next?: Moment;
}

/** How many characters each peer had written, by client ID. */
export type Counts = ReadonlyMap<number, number>;

/** The text that a step was made in. */
export interface Before {
    readonly written: Counts;
    /** What the step has deleted so far. */
    readonly deletions: Ids;
    /** The same two each time that the step went on after others had written more. */
    readonly turns: readonly Pick<Before, 'deletions' | 'written'>[];
    readonly moment: Moment;
}

/** Where a step keeps its `Before`. */
export const BEFORE = 'before';

/** The time that it is, which is the last one after `moment`. */
function latest(moment: Moment): Moment {
    let last = moment;
    while (last.next) {
        last = last.next;
    }
    return last;
}

/** Starts the time after what `now` has, for the steps of its way or for all. */
export function goOn(moment: Moment, now: Omit<Moment, 'next'>): Moment {
    const last = latest(moment);
    Object.assign(last, now);
    last.next = { gone: new Map() };
    return last.next;
}

export const keyOf = ({ client, clock }: Y.ID) => `${client}:${clock}`;

/**
 * Has each step remember the text it was made in, and what has been deleted since
 * other than by the steps after it and by undoing those.
 */
export function rememberOthers(undoManager: Y.UndoManager, text: Y.Text): void {
    let moment: Moment = { gone: new Map() };
    let written: Counts = new Map();
    /** The commas that undoing deleted, which are not what a step wrote. */
    const extra = new Set<string>();
    text.observe((_, transaction) => {
        const { beforeState, deleteSet, origin } = transaction;
        written = beforeState;
        const isUndo = origin === undoManager;
        if (undoManager.trackedOrigins.has(origin) && !isUndo) {
            return;
        }
        const own = isUndo ? undoManager.currStackItem?.insertions : undefined;
        const olderOf = extra.size > 0 ? olderIdsOf(text) : () => undefined;
        const isExtra = (id: Y.ID | undefined): boolean =>
            id !== undefined && (extra.has(keyOf(id)) || isExtra(olderOf(id)));
        const gone = new Map<string, string>();
        Y.iterateDeletedStructs(transaction, deleteSet, (item) => {
            if (item instanceof Y.Item && item.parent === text) {
                eachOf(item, (id, char) => {
                    if (!own || !Y.isDeleted(own, id) || isExtra(id)) {
                        gone.set(keyOf(id), char);
                    }
                });
            }
        });
        if (!isUndo) {
            moment = goOn(moment, { gone });
        } else if (gone.size > 0) {
            for (const key of gone.keys()) {
                extra.add(key);
            }
            const way = undoManager.undoing ? 'undo' : 'redo';
            moment = goOn(moment, { gone, way });
        }
    });
    undoManager.on('stack-item-added', ({ stackItem }) => {
        moment = latest(moment);
        stackItem.meta.set(BEFORE, {
            deletions: stackItem.deletions,
            moment,
            turns: [],
            written,
        } satisfies Before);
    });
    undoManager.on('stack-item-updated', ({ stackItem }) => {
        const before: Before = stackItem.meta.get(BEFORE);
        const last = (before.turns.at(-1) ?? before).written;
        const isMore = [...written].some(
            ([client, count]) =>
                client !== undoManager.doc.clientID &&
                count > (last.get(client) ?? 0),
        );
        const { deletions } = stackItem;
        const turns = isMore
            ? [...before.turns, { deletions: before.deletions, written }]
            : before.turns;
        stackItem.meta.set(BEFORE, { ...before, deletions, turns });
    });
}

/** Each character that `item` has, or nothing for one that is no longer kept. */
export function eachOf(
    item: Y.Item,
    visit: (id: Y.ID, char: string) => void,
): void {
    const { content, id, length } = item;
    const text = content instanceof Y.ContentString ? content.str : '';
    for (let i = 0; i < length; i++) {
        visit(Y.createID(id.client, id.clock + i), text.charAt(i));
    }
}

/** The ID that a character had before an undo brought it back, if one did. */
export function olderIdsOf(text: Y.Text): (id: Y.ID) => Y.ID | undefined {
    const older = new Map<string, Y.ID>();
    const clients = new Set<number>();
    for (let item = text._start; item; item = item.right) {
        const { id: from, redone } = item;
        if (redone) {
            clients.add(redone.client);
            eachOf(item, (id) => {
                const clock = redone.clock + id.clock - from.clock;
                older.set(keyOf(Y.createID(redone.client, clock)), id);
            });
        }
    }
    return (id) => (clients.has(id.client) ? older.get(keyOf(id)) : undefined);
}
