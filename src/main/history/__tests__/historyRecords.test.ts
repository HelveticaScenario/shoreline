import { describe, expect, it } from 'vitest';
import {
    newId,
    parseLines,
    rootIdOf,
    serialize,
    type HistoryRecord,
} from '../historyRecords';

const RECORDS: HistoryRecord[] = [
    { facets: [], id: 'root', p: [], src: 'a: $sine(440)', t: 'u', ts: 1 },
    {
        bar: 4,
        bpm: 120,
        by: 'Ada',
        control: true,
        facets: ['a: freq 220'],
        id: 'u2',
        p: ['root'],
        src: 'a: $sine(220)',
        t: 'u',
        ts: 2,
    },
    { id: 's1', prev: null, src: 'a: $sine(', stash: true, t: 's', ts: 3 },
    { id: 's2', prev: 's1', src: 'a: $sine(220)', t: 's', ts: 4, u: 'u2' },
    {
        id: 't1',
        kind: 'label',
        name: 'nice',
        node: 'u2',
        op: 'set',
        t: 'tag',
        ts: 5,
    },
    { id: 't2', kind: 'scene', name: 'intro', op: 'del', t: 'tag', ts: 6 },
    { id: 'p1', path: 'songs/a.sl', t: 'path', ts: 7 },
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

    it('refuses a tag without its node, except a scene deletion', () => {
        const lines = [
            '{"t":"tag","id":"a","ts":1,"op":"set","kind":"scene","name":"x"}',
            '{"t":"tag","id":"b","ts":1,"op":"del","kind":"star","name":""}',
            '{"t":"tag","id":"c","ts":1,"op":"del","kind":"scene","name":"x","node":"n"}',
        ].join('\n');
        expect(parseLines(lines)).toEqual([]);
    });

    it('reads CRLF lines', () => {
        expect(parseLines(RECORDS.map(serialize).join('\r\n'))).toEqual(
            RECORDS,
        );
    });

    it('draws 16 base32 characters for an id', () => {
        const ids = new Set(Array.from({ length: 200 }, newId));
        expect(ids.size).toBe(200);
        for (const id of ids) {
            expect(id).toMatch(/^[a-z2-7]{16}$/);
        }
    });

    it('derives a stable root id from path and text', () => {
        const id = rootIdOf('a.sl', 'x');
        expect(id).toMatch(/^[0-9a-f]{16}$/);
        expect(rootIdOf('a.sl', 'x')).toBe(id);
        expect(rootIdOf('b.sl', 'x')).not.toBe(id);
        expect(rootIdOf('a.sl', 'y')).not.toBe(id);
        expect(rootIdOf('a.s', 'lx')).not.toBe(rootIdOf('a.sl', 'x'));
    });
});
