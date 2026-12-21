import { compareStamps, type Stamped } from '../../shared/historyOrder';
import type {
    HistoryRecord,
    SaveRecord,
    TagRecord,
    UpdateRecord,
} from './historyRecords';

/** A history's records folded into its updates, its saves and its current tags. */
export interface HistoryFold {
    updates: ReadonlyMap<string, UpdateRecord>;
    saves: ReadonlyMap<string, SaveRecord>;
    /** Updates no update follows, oldest first by `(ts, id)`. */
    updateTips: readonly UpdateRecord[];
    /** Saves no save follows, oldest first by `(ts, id)`. */
    saveTips: readonly SaveRecord[];
    /** Each node's labels, sorted. */
    labels: ReadonlyMap<string, readonly string[]>;
    /** The starred nodes. */
    stars: ReadonlySet<string>;
}

/** Those of `nodes` no other follows, oldest first. */
function tipsOf<T extends Stamped & { prev: string | null }>(
    nodes: ReadonlyMap<string, T>,
): T[] {
    const followed = new Set([...nodes.values()].map(({ prev }) => prev));
    return [...nodes.values()]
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
 * updates and saves, their tips and its tags. Records sharing an
 * id are copies of one record, as this app writes them; were they to differ,
 * the last given would count.
 */
export function foldHistory(records: Iterable<HistoryRecord>): HistoryFold {
    const updates = new Map<string, UpdateRecord>();
    const saves = new Map<string, SaveRecord>();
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
            case 's':
                saves.set(record.id, record);
                break;
            case 'tag':
                tags.push(record);
                break;
        }
    }
    return {
        ...foldTags(tags),
        saveTips: tipsOf(saves),
        saves,
        updateTips: tipsOf(updates),
        updates,
    };
}
