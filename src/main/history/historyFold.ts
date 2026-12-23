import { compareStamps } from '../../shared/historyOrder';
import type { HistoryRecord, TagRecord, UpdateRecord } from './historyRecords';

/** A history's records folded into its updates and its current tags. */
export interface HistoryFold {
    updates: ReadonlyMap<string, UpdateRecord>;
    /** Updates no update follows, oldest first by `(ts, id)`. */
    tips: readonly UpdateRecord[];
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

function foldTags(tags: readonly TagRecord[]) {
    const newest = new Map<string, TagRecord>();
    for (const tag of tags) {
        const key = JSON.stringify([tag.node, tag.kind, tag.name]);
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
    return { labels, stars };
}

/**
 * Folds a history's records, in any order and with any copies, into its
 * updates, their tips and its tags. Records sharing an id are copies of one record, as this app writes them; were they to differ,
 * the last given would count.
 */
export function foldHistory(records: Iterable<HistoryRecord>): HistoryFold {
    const updates = new Map<string, UpdateRecord>();
    const tags: TagRecord[] = [];
    const byId = new Map<string, HistoryRecord>();
    for (const record of records) {
        byId.set(record.id, record);
    }
    for (const record of byId.values()) {
        switch (record.t) {
            case 'u':
                updates.set(record.id, record);
                break;
            case 'tag':
                tags.push(record);
                break;
        }
    }
    return {
        ...foldTags(tags),
        tips: tipsOf(updates),
        updates,
    };
}
