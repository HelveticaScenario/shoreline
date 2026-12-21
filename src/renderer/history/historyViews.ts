import type { HistoryRow, HistoryView } from '../../shared/historyTypes';
import { distinctEarlier, newestFirst } from '../../shared/historyOrder';
import { layoutRails, type RailRow } from './historyRails';

/** The History panel's views: the save spine, tagged nodes, every update. */
export type HistoryViewKind = 'saves' | 'tagged' | 'updates';

export const HISTORY_VIEW_KINDS: { kind: HistoryViewKind; label: string }[] = [
    { kind: 'saves', label: 'Saves' },
    { kind: 'tagged', label: 'Tagged' },
    { kind: 'updates', label: 'All Updates' },
];

export interface ShownRow {
    row: HistoryRow;
    /** Null in the Tagged view, a flat list. */
    rail: RailRow | null;
    /** The node plays now: the sounding update, or a save of its text. */
    sounding: boolean;
}

export interface ShownRows {
    rows: ShownRow[];
    /** Lanes the rails need; 1 for the Tagged view's lone markers. */
    width: number;
}

const isTagged = (row: HistoryRow): boolean =>
    row.starred || row.labels.length > 0 || row.scenes.length > 0;

/** The rows `kind` shows of `view`, newest first, with their rails. */
export function shownRows(view: HistoryView, kind: HistoryViewKind): ShownRows {
    const sounding = (row: HistoryRow) =>
        view.sounding !== null &&
        (row.id === view.sounding || row.update === view.sounding);
    if (kind === 'tagged') {
        // Ordered among every row, so a save lists above the update it keeps.
        const ids = new Set(view.rows.map((row) => row.id));
        const earlier = new Map(
            view.rows.map((row) => [
                row.id,
                distinctEarlier(
                    row.update === undefined
                        ? row.parents
                        : [...row.parents, row.update],
                    row.id,
                    ids,
                ),
            ]),
        );
        return {
            rows: newestFirst(view.rows, (row) => earlier.get(row.id)!)
                .filter(isTagged)
                .map((row) => ({ rail: null, row, sounding: sounding(row) })),
            width: 1,
        };
    }
    const rows = view.rows.filter(
        (row) => row.kind === (kind === 'saves' ? 'save' : 'update'),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const layout = layoutRails(rows);
    return {
        rows: layout.rows.map((rail) => {
            const row = byId.get(rail.id)!;
            return { rail, row, sounding: sounding(row) };
        }),
        width: layout.width,
    };
}
