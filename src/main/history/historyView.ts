import type {
    HistoryRow,
    HistoryView,
    TagEdit,
} from '../../shared/historyTypes';
import type { HistoryFold } from './historyFold';
import type { TagRecord } from './historyRecords';

/** A history as the History panel lists it; `sounding` is the update that plays now. */
export function historyViewOf(
    fold: HistoryFold,
    sounding: string | null,
): HistoryView {
    const rows = [...fold.updates.values()].map(
        ({ bar, bpm, by, control, facets, id, prev, ts }): HistoryRow => ({
            facets,
            id,
            labels: [...(fold.labels.get(id) ?? [])],
            prev,
            starred: fold.stars.has(id),
            ts,
            ...(bpm !== undefined ? { bpm } : {}),
            ...(bar !== undefined ? { bar } : {}),
            ...(control ? { control } : {}),
            ...(by !== undefined ? { by } : {}),
        }),
    );
    return { rows, sounding };
}

/** The tag records a panel edit by session player `by` writes, stamped `ts`, with ids from `newId`. */
export function tagRecordsOf(
    edit: TagEdit,
    ts: number,
    newId: () => string,
    by?: string,
): TagRecord[] {
    const record = (op: 'set' | 'del', name: string): TagRecord => ({
        id: newId(),
        kind: edit.kind,
        name,
        node: edit.node,
        op,
        t: 'tag',
        ts,
        ...(by === undefined ? {} : { by }),
    });
    if (edit.kind === 'star') {
        return [record(edit.op, '')];
    }
    return edit.op === 'rename'
        ? [record('del', edit.name), record('set', edit.to)]
        : [record(edit.op, edit.name)];
}
