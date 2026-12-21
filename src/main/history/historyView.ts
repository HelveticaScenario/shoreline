import type {
    HistoryRow,
    HistoryView,
    TagEdit,
} from '../../shared/historyTypes';
import { compareStamps } from '../../shared/historyOrder';
import type { HistoryFold } from './historyFold';
import type { SaveRecord, TagRecord, UpdateRecord } from './historyRecords';

/** A history as the History panel lists it, with where it stands now. */
export function historyViewOf(
    fold: HistoryFold,
    heads: Pick<HistoryView, 'head' | 'saveHead' | 'sounding'>,
): HistoryView {
    const scenesOf = new Map<string, string[]>();
    for (const [name, node] of fold.scenes) {
        scenesOf.set(node, [...(scenesOf.get(node) ?? []), name].sort());
    }
    const tags = (id: string) => ({
        labels: [...(fold.labels.get(id) ?? [])],
        scenes: scenesOf.get(id) ?? [],
        starred: fold.stars.has(id),
    });
    const updates = [...fold.updates.values()].map((u): HistoryRow => ({
        facets: u.facets,
        id: u.id,
        kind: 'update',
        parents: u.p,
        ts: u.ts,
        ...tags(u.id),
        ...(u.bpm !== undefined ? { bpm: u.bpm } : {}),
        ...(u.bar !== undefined ? { bar: u.bar } : {}),
        ...(u.by !== undefined ? { by: u.by } : {}),
        ...(u.control ? { control: true } : {}),
    }));
    const saves = [...fold.saves.values()].map((s): HistoryRow => ({
        facets: [],
        id: s.id,
        kind: 'save',
        parents: s.prev ? [s.prev] : [],
        ts: s.ts,
        ...tags(s.id),
        ...(s.by !== undefined ? { by: s.by } : {}),
        ...(s.u !== undefined ? { update: s.u } : {}),
        ...(s.stash ? { stash: true } : {}),
    }));
    return { ...heads, rows: [...updates, ...saves] };
}

/** The text of node `id`, an update or a save, or null when there is none. */
export function sourceOf(fold: HistoryFold, id: string): string | null {
    return fold.updates.get(id)?.src ?? fold.saves.get(id)?.src ?? null;
}

const newestOf = <T extends { id: string; ts: number }>(
    nodes: Iterable<T>,
    keep: (node: T) => boolean,
): T | undefined => [...nodes].filter(keep).sort(compareStamps).at(-1);

/**
 * Where the next run and save attach once node `id` is restored: an update
 * heads the update DAG and the newest save of its text the save spine; a
 * save heads the spine and the update it links, or else the newest playing
 * its text, the update DAG. A head with no such node is left as it is.
 */
export function restoredHeads(
    fold: HistoryFold,
    id: string,
): { update?: UpdateRecord; save?: SaveRecord } | null {
    const update = fold.updates.get(id);
    if (update) {
        const save = newestOf(
            fold.saves.values(),
            (s) => !s.stash && (s.u === id || s.src === update.src),
        );
        return { save, update };
    }
    const save = fold.saves.get(id);
    if (!save) {
        return null;
    }
    const linked = save.u !== undefined ? fold.updates.get(save.u) : undefined;
    return {
        save,
        update:
            linked ??
            newestOf(fold.updates.values(), (u) => u.src === save.src),
    };
}

/** The tag records a panel edit writes, stamped `ts`, with ids from `newId`. */
export function tagRecordsOf(
    edit: TagEdit,
    ts: number,
    newId: () => string,
): TagRecord[] {
    const record = (
        op: 'set' | 'del',
        name: string,
        node?: string,
    ): TagRecord => ({
        id: newId(),
        kind: edit.kind,
        name,
        op,
        t: 'tag',
        ts,
        ...(node !== undefined ? { node } : {}),
    });
    switch (edit.kind) {
        case 'star':
            return [record(edit.op, '', edit.node)];
        case 'scene':
            return [
                edit.op === 'set'
                    ? record('set', edit.name, edit.node)
                    : record('del', edit.name),
            ];
        case 'label':
            return edit.op === 'rename'
                ? [
                      record('del', edit.name, edit.node),
                      record('set', edit.to, edit.node),
                  ]
                : [record(edit.op, edit.name, edit.node)];
    }
}
