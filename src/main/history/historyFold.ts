import { compareStamps, type Stamped } from '../../shared/historyOrder';
import type {
    HistoryRecord,
    PathRecord,
    SaveRecord,
    TagRecord,
    UpdateRecord,
} from './historyRecords';

/** A history's records folded into its two DAGs and its current tags and path. */
export interface HistoryFold {
    updates: ReadonlyMap<string, UpdateRecord>;
    saves: ReadonlyMap<string, SaveRecord>;
    /** Updates no update follows, oldest first by `(ts, id)`. */
    updateTips: readonly string[];
    /** Saves no save follows, oldest first by `(ts, id)`. */
    saveTips: readonly string[];
    /** The file's workspace-relative path, or null before any `path` record. */
    path: string | null;
    /** Each node's labels, sorted. */
    labels: ReadonlyMap<string, readonly string[]>;
    /** The starred nodes. */
    stars: ReadonlySet<string>;
    /** The node each scene name points at. */
    scenes: ReadonlyMap<string, string>;
}

/** The newest record of each key, by `(ts, id)`. */
function lastWriters<T extends Stamped>(
    records: readonly T[],
    keyOf: (record: T) => string,
): Map<string, T> {
    const newest = new Map<string, T>();
    for (const record of records) {
        const key = keyOf(record);
        const held = newest.get(key);
        if (!held || compareStamps(record, held) > 0) {
            newest.set(key, record);
        }
    }
    return newest;
}

/** The ids of `nodes` none of `followed` names, oldest first. */
function tipsOf<T extends Stamped>(
    nodes: ReadonlyMap<string, T>,
    followed: ReadonlySet<string>,
): string[] {
    return [...nodes.values()]
        .filter(({ id }) => !followed.has(id))
        .sort(compareStamps)
        .map(({ id }) => id);
}

function foldTags(tags: readonly TagRecord[]) {
    const labels = new Map<string, string[]>();
    const stars = new Set<string>();
    const scenes = new Map<string, string>();
    const nodeTags = lastWriters(
        tags.filter((tag) => tag.kind !== 'scene'),
        (tag) => JSON.stringify([tag.node, tag.kind, tag.name]),
    );
    for (const tag of nodeTags.values()) {
        if (tag.op !== 'set') {
            continue;
        }
        if (tag.kind === 'star') {
            stars.add(tag.node!);
        } else {
            labels.set(tag.node!, [...(labels.get(tag.node!) ?? []), tag.name]);
        }
    }
    for (const names of labels.values()) {
        names.sort();
    }
    const sceneTags = lastWriters(
        tags.filter((tag) => tag.kind === 'scene'),
        (tag) => tag.name,
    );
    for (const tag of sceneTags.values()) {
        if (tag.op === 'set') {
            scenes.set(tag.name, tag.node!);
        }
    }
    return { labels, scenes, stars };
}

/**
 * Folds a history's records, in any order and with any copies, into its
 * update and save DAGs, their tips, its path and its tags. Records sharing an
 * id are copies of one record, as this app writes them; were they to differ,
 * the last given would count.
 */
export function foldHistory(records: Iterable<HistoryRecord>): HistoryFold {
    const updates = new Map<string, UpdateRecord>();
    const saves = new Map<string, SaveRecord>();
    const tags: TagRecord[] = [];
    const paths: PathRecord[] = [];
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
            case 'path':
                paths.push(record);
                break;
        }
    }
    const updateParents = new Set(
        [...updates.values()].flatMap((update) => update.p),
    );
    const savePrevs = new Set(
        [...saves.values()].flatMap((save) => (save.prev ? [save.prev] : [])),
    );
    const newestPath = [...paths].sort(compareStamps).at(-1);
    return {
        ...foldTags(tags),
        path: newestPath?.path ?? null,
        saveTips: tipsOf(saves, savePrevs),
        saves,
        updateTips: tipsOf(updates, updateParents),
        updates,
    };
}
