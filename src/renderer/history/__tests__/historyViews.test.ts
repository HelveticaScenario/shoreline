import { describe, expect, it } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { shownRows } from '../historyViews';

const row = (
    id: string,
    ts: number,
    prev: string | null,
    extra: Partial<HistoryRow> = {},
): HistoryRow => ({
    facets: [],
    id,
    kind: 'update',
    labels: [],
    prev,
    starred: true,
    ts,
    ...extra,
});

describe('shownRows', () => {
    it('lists the tagged nodes newest first', () => {
        const view: HistoryView = {
            head: 'c',
            rows: [
                row('root', 5, null),
                row('a', 10, 'root'),
                row('b', 20, 'a', { starred: false }),
                row('s1', 25, null, { kind: 'save', playing: true }),
                row('c', 30, 'root'),
            ],
            saveHead: 's1',
            sounding: 'b',
        };
        const shown = shownRows(view, 'tagged');
        expect(shown.rows.map(({ row: r }) => r.id)).toEqual([
            'c',
            's1',
            'a',
            'root',
        ]);
        expect(shown.rows.map(({ sounding }) => sounding)).toEqual([
            false,
            true,
            false,
            false,
        ]);
    });
});
