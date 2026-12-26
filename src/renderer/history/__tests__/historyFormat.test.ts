import { describe, expect, test } from 'vitest';
import type { HistoryRow } from '../../../shared/historyTypes';
import { formatTime, rowName } from '../historyFormat';

const NOW = Date.now();
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

const ROW: HistoryRow = {
    facets: ['+pad', 'bass: cutoff 800'],
    id: 'u1',
    labels: ['chorus'],
    prev: 'u0',
    starred: true,
    ts: NOW,
};

describe('formatTime', () => {
    test.each([1e300, -1e300, 8.64e15 + 1, NaN, Infinity])(
        'says that a time of %s is unknown',
        (ts) => {
            expect(formatTime(ts)).toBe('Unknown time');
        },
    );

    test('gives the date of any day but today', () => {
        const today = formatTime(NOW);
        expect(today).toMatch(/^\d\d:\d\d:\d\d/);
        expect(formatTime(NOW - YEAR_MS / 2)).not.toMatch(/^\d\d:\d\d:\d\d/);
        expect(formatTime(8.64e15)).toContain(':');
    });
});

test('rowName says when, how it is marked and what changed', () => {
    expect(rowName(ROW)).toBe(
        `${formatTime(NOW)}, starred, chorus, +pad, bass: cutoff 800`,
    );
    expect(rowName({ ...ROW, labels: [], prev: null, starred: false })).toBe(
        `${formatTime(NOW)}, Start`,
    );
});
