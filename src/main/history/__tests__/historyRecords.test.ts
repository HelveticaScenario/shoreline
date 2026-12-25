import { describe, expect, it } from 'vitest';
import {
    parseLines,
    historyIdOf,
    serialize,
    type HistoryRecord,
} from '../historyRecords';

const RECORDS: HistoryRecord[] = [
    { facets: [], id: 'root', prev: null, src: 'a: $sine(440)', t: 'u', ts: 1 },
    {
        bar: 4,
        bpm: 120,
        by: 'Gus',
        control: true,
        facets: ['a: freq 220'],
        id: 'u2',
        prev: 'root',
        src: 'a: $sine(220)',
        t: 'u',
        ts: 2,
    },
    {
        by: 'Hana',
        id: 't1',
        kind: 'label',
        name: 'nice',
        node: 'u2',
        op: 'set',
        t: 'tag',
        ts: 5,
    },
    {
        id: 't2',
        kind: 'star',
        name: '',
        node: 'u2',
        op: 'del',
        t: 'tag',
        ts: 6,
    },
    { id: 'p1', path: 'songs/a.sl', t: 'path', ts: 7 },
    { copyOf: 'x', id: 'p2', path: 'b.sl', t: 'path', ts: 8 },
];

describe('history records', () => {
    it('round-trips every record type', () => {
        expect(parseLines(RECORDS.map(serialize).join(''))).toEqual(RECORDS);
    });

    it('skips a torn last line, garbage and unknown types', () => {
        const text = [
            serialize(RECORDS[0]),
            'not json\n',
            '{"t":"future","id":"x","ts":1}\n',
            '{"t":"u","id":"bad"}\n',
            '\n',
            serialize(RECORDS[1]),
            serialize(RECORDS[2]).slice(0, 20),
        ].join('');
        expect(parseLines(text)).toEqual(RECORDS.slice(0, 2));
    });

    it('reads CRLF lines', () => {
        expect(parseLines(RECORDS.map(serialize).join('\r\n'))).toEqual(
            RECORDS,
        );
    });

    it('derives a stable history id from path and text', () => {
        const id = historyIdOf('a.sl', 'x');
        expect(id).toMatch(/^[0-9a-f]{16}$/);
        expect(historyIdOf('a.sl', 'x')).toBe(id);
        expect(historyIdOf('b.sl', 'x')).not.toBe(id);
        expect(historyIdOf('a.sl', 'y')).not.toBe(id);
        expect(historyIdOf('a.s', 'lx')).not.toBe(historyIdOf('a.sl', 'x'));
    });
});
