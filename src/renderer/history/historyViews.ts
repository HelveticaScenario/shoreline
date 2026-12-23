import type { HistoryRow, HistoryView } from '../../shared/historyTypes';
import { layoutRails, newestFirst, type RailRow } from './historyRails';

/** The rows the History panel shows: every one, those starred or labelled, or only those labelled. */
export type HistoryViewKind = 'all' | 'starred' | 'labelled';

export const HISTORY_VIEW_KINDS: readonly HistoryViewKind[] = [
    'all',
    'starred',
    'labelled',
];

export interface ShownRow {
    row: HistoryRow;
    rail: RailRow;
    /** The update plays now. */
    sounding: boolean;
}

export interface ShownRows {
    rows: ShownRow[];
    /** Lanes the rails need. */
    width: number;
}

const isShown = (row: HistoryRow, kind: HistoryViewKind): boolean =>
    kind === 'all' ||
    row.labels.length > 0 ||
    (kind === 'starred' && row.starred);

/**
 * The rows `kind` shows of `view`, newest first, on the rails of one tree: a
 * row follows its nearest ancestor that is shown.
 */
export function shownRows(view: HistoryView, kind: HistoryViewKind): ShownRows {
    const shown = new Map<string, HistoryRow>();
    /** The nearest shown update at or before each one. */
    const nearest = new Map<string, string | null>();
    const nodes: { id: string; prev: string | null; ts: number }[] = [];
    // Oldest first, so an update comes after the one it follows.
    for (const row of newestFirst(view.rows).reverse()) {
        const prev = row.prev === null ? null : (nearest.get(row.prev) ?? null);
        if (isShown(row, kind)) {
            shown.set(row.id, row);
            nodes.push({ id: row.id, prev, ts: row.ts });
            nearest.set(row.id, row.id);
        } else {
            nearest.set(row.id, prev);
        }
    }
    const layout = layoutRails(nodes);
    return {
        rows: layout.rows.map((rail) => ({
            rail,
            row: shown.get(rail.id)!,
            sounding: rail.id === view.sounding,
        })),
        width: layout.width,
    };
}
