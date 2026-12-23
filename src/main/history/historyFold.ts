import { compareStamps } from '../../shared/historyOrder';
import {
    newId,
    stampAfter,
    type HistoryRecord,
    type TagRecord,
    type UpdateRecord,
} from './historyRecords';

/** A history's records folded into its updates and its current tags. */
export interface HistoryFold {
    updates: ReadonlyMap<string, UpdateRecord>;
    /** Updates no update follows, oldest first by `(ts, id)`. */
    tips: readonly UpdateRecord[];
    /** The newest record of each star and label, by `tagKey`. */
    tags: ReadonlyMap<string, TagRecord>;
    /** Each node's labels, sorted. */
    labels: ReadonlyMap<string, readonly string[]>;
    /** The starred nodes. */
    stars: ReadonlySet<string>;
}

/** Those of `updates` no other follows, oldest first. */
function tipsOf(updates: ReadonlyMap<string, UpdateRecord>): UpdateRecord[] {
    const followed = new Set([...updates.values()].map(({ prev }) => prev));
    return [...updates.values()]
        .filter(({ id }) => !followed.has(id))
        .sort(compareStamps);
}

type Tag = Pick<TagRecord, 'kind' | 'name' | 'node'>;

const tagKey = ({ kind, name, node }: Tag): string =>
    JSON.stringify([node, kind, name]);

function foldTags(tags: readonly TagRecord[]) {
    const newest = new Map<string, TagRecord>();
    for (const tag of tags) {
        const key = tagKey(tag);
        const held = newest.get(key);
        if (!held || compareStamps(tag, held) > 0) {
            newest.set(key, tag);
        }
    }
    const labels = new Map<string, string[]>();
    const stars = new Set<string>();
    for (const { kind, name, node, op } of newest.values()) {
        if (op === 'del') {
            continue;
        }
        if (kind === 'star') {
            stars.add(node);
        } else {
            labels.set(node, [...(labels.get(node) ?? []), name].sort());
        }
    }
    return { labels, stars, tags: newest };
}

/**
 * A record of an edit made at `now` by session player `by` to a tag of the
 * history `fold` is of, stamped after what it replaces so that it counts.
 */
export function tagRecord(
    fold: HistoryFold,
    tag: Tag & Pick<TagRecord, 'op'>,
    now: number,
    by: string | undefined,
): TagRecord {
    return {
        ...tag,
        id: newId(),
        t: 'tag',
        ts: stampAfter(
            now,
            fold.updates.get(tag.node) ?? null,
            fold.tags.get(tagKey(tag)) ?? null,
        ),
        ...(by === undefined ? {} : { by }),
    };
}

/**
 * Folds a history's records, in any order and with any copies, into its
 * updates, their tips and its tags.
 */
export function foldHistory(records: Iterable<HistoryRecord>): HistoryFold {
    const updates = new Map<string, UpdateRecord>();
    const tags: TagRecord[] = [];
    for (const record of records) {
        if (record.t === 'u') {
            updates.set(record.id, record);
        } else if (record.t === 'tag') {
            tags.push(record);
        }
    }
    return {
        ...foldTags(tags),
        tips: tipsOf(updates),
        updates,
    };
}
