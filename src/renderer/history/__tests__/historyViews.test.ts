import { describe, expect, it } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { type HistoryViewKind, shownRows } from '../historyViews';

const row = (
    id: string,
    ts: number,
    prev: string | null,
    extra: Partial<HistoryRow> = {},
): HistoryRow => ({
    facets: [],
    id,
    labels: [],
    prev,
    starred: false,
    ts,
    ...extra,
});

/** `first` → `a` → `b` → `c`, with `d` branching from `a`. */
const VIEW: HistoryView = {
    rows: [
        row('first', 1, null, { starred: true }),
        row('a', 2, 'first'),
        row('b', 3, 'a', { labels: ['drop'] }),
        row('c', 4, 'b'),
        row('d', 5, 'a', { starred: true }),
    ],
    sounding: 'd',
};

/** The rows of `kind`, each with its lane and whether a line leaves it downwards. */
const shape = (kind: HistoryViewKind) =>
    shownRows(VIEW, kind).rows.map(({ rail, row: { id } }) => [
        id,
        rail.lane,
        rail.continues,
    ]);

describe('shownRows', () => {
    it('lists every update, newest first, on branch rails', () => {
        expect(shape('all')).toEqual([
            ['d', 0, true],
            ['c', 1, true],
            ['b', 1, true],
            ['a', 0, true],
            ['first', 0, false],
        ]);
        expect(
            shownRows(VIEW, 'all').rows.map(({ sounding }) => sounding),
        ).toEqual([true, false, false, false, false]);
    });

    it('joins starred and labelled updates to the nearest one shown before them', () => {
        expect(shape('starred')).toEqual([
            ['d', 0, true],
            ['b', 1, true],
            ['first', 0, false],
        ]);
    });

    it('lists only labelled updates', () => {
        expect(shape('labelled')).toEqual([['b', 0, false]]);
    });
});
