import { describe, expect, it } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { shownRows } from '../historyViews';

const row = (
    id: string,
    ts: number,
    parents: string[],
    extra: Partial<HistoryRow> = {},
): HistoryRow => ({
    facets: [],
    id,
    kind: 'update',
    labels: [],
    parents,
    scenes: [],
    starred: true,
    ts,
    ...extra,
});

describe('shownRows', () => {
    it('lists the Tagged view newest first, yet never a node above one that follows it', () => {
        const view: HistoryView = {
            head: 'c',
            rows: [
                row('root', 50, []),
                row('a', 10, ['root']),
                row('b', 20, ['a'], { starred: false }),
                row('s1', 15, [], { kind: 'save', update: 'b' }),
                row('c', 30, ['root']),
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
