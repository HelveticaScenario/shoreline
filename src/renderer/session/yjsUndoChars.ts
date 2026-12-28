import { type SourceSpan, statementStarts } from '@shoreline/lang';
import * as Y from 'yjs';
import {
    BEFORE,
    type Before,
    type Counts,
    eachOf,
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
export interface Code {
    readonly items: readonly Placed[];
    readonly olderOf: ReturnType<typeof olderIdsOf>;
    readonly source: string;
    readonly starts: readonly number[];
}

export function codeOf(text: Y.Text): Code {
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
export function charsOf(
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
