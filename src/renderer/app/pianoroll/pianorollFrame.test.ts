import { describe, expect, test } from 'vitest';
import type { PianorollDef } from '../../../shared/dsl/pianorollTypes';
import { noteName, patternFrame, signalFrame } from './pianorollFrame';

const CHORDS = [
    { name: 'c3:M', start: 0, end: 1, notes: [-12, -8, -5] },
    { name: 'a2:m', start: 1, end: 2, notes: [-15, -12, -8] },
];

function patternDef(overrides: Partial<PianorollDef> = {}): PianorollDef {
    return {
        color: 'single',
        history: 8,
        kind: 'pattern',
        lanes: 3,
        moduleId: '$cycle-1',
        pattern: {
            chords: CHORDS.map(({ name, start, end }) => ({
                end,
                name,
                start,
            })),
            loopLength: 2,
            loopStart: 0,
            notes: CHORDS.flatMap(({ start, end, notes }) =>
                notes.map((semitone) => ({ end, semitone, start })),
            ),
            ribbonLength: 1024,
            ribbonOffset: 0,
        },
        range: null,
        trace: false,
        ...overrides,
    };
}

describe('noteName', () => {
    test('names notes as mini-notation writes them', () => {
        expect(noteName(0)).toBe('c4');
        expect(noteName(-6)).toBe('f#3');
        expect(noteName(-15)).toBe('a2');
    });
});

describe('patternFrame', () => {
    test('scrolls a loop long with the playhead in the middle', () => {
        const frame = patternFrame(patternDef(), 5.5);
        expect(frame.length).toBe(2);
        expect(frame.playhead).toBe(1);
        expect(frame.phase).toBeCloseTo(0.5);
        const times = frame.notes.map((n) => n.time);
        expect(times.filter((t) => t === 'past')).toHaveLength(3);
        expect(times.filter((t) => t === 'now')).toHaveLength(3);
        expect(times.filter((t) => t === 'next')).toHaveLength(3);
        expect(frame.current).toEqual({
            name: 'a2:m',
            notes: ['a2', 'c3', 'e3'],
        });
    });

    test('draws each note as loud as it was last heard', () => {
        // The loop's a2 was heard soft two laps ago, then loud a lap ago,
        // a groove's swing late; c3:M has not been heard yet.
        const frame = patternDef();
        const live = {
            chords: [],
            notes: [
                [0, -15, 1.0, 2.0, 0.25],
                [0, -15, 3.05, 4.0, 0.75],
                [1, 7, 3.0, 4.0, 0.5],
            ] as [number, number, number, number, number][],
            playhead: 4.5,
        };
        const notes = patternFrame(frame, 4.5, live).notes;
        const velocity = (semitone: number) =>
            new Set(
                notes
                    .filter((n) => n.semitone === semitone)
                    .map((n) => n.velocity),
            );
        expect(velocity(-15)).toEqual(new Set([0.75]));
        expect(velocity(-5)).toEqual(new Set([1]));
    });

    test('numbers bar lines by their place in the loop', () => {
        const frame = patternFrame(patternDef(), 5.5);
        expect(frame.bars).toEqual([
            { at: -0.5, bar: 4, label: '1' },
            { at: 0.5, bar: 5, label: '2' },
            { at: 1.5, bar: 6, label: '1' },
        ]);
    });

    test('shows the laps either side of the playhead', () => {
        const frame = patternFrame(patternDef(), 0.5);
        expect(frame.chords.map((c) => [c.name, c.time])).toEqual([
            ['a2:m', 'past'],
            ['c3:M', 'now'],
            ['a2:m', 'next'],
        ]);
    });

    test('gives each note of a stack its place, lowest first', () => {
        const frame = patternFrame(patternDef(), 0.5);
        const stack = frame.notes
            .filter((n) => n.time === 'now')
            .sort((a, b) => a.semitone - b.semitone);
        expect(stack.map((n) => n.lane)).toEqual([0, 1, 2]);
    });

    test('spans history bars when the pattern has no loop', () => {
        const def = patternDef();
        def.pattern = { ...def.pattern!, loopLength: null };
        const frame = patternFrame(def, 9);
        expect(frame.length).toBe(8);
        expect(frame.playhead).toBe(4);
        expect(frame.notes).toHaveLength(0);
        expect(frame.bars[0]).toEqual({ at: 0, bar: 5, label: '6' });
    });

    test('fits the keys to the notes, an octave at least', () => {
        const frame = patternFrame(patternDef(), 0.5);
        expect(frame.high - frame.low).toBeGreaterThanOrEqual(12);
        expect(frame.low).toBeLessThan(-15);
        expect(frame.high).toBeGreaterThan(-5);
    });

    test('a pinned range holds', () => {
        const frame = patternFrame(patternDef({ range: [-12, 0] }), 0);
        expect([frame.low, frame.high]).toEqual([-12, 0]);
    });
});

describe('signalFrame', () => {
    test('numbers no bar before the clock started', () => {
        const frame = signalFrame(
            { ...patternDef(), kind: 'signal', lanes: 1 },
            { chords: [], notes: [], playhead: 2.5 },
        );
        expect(frame.bars.map((b) => b.label)).toEqual(['1', '2', '3']);
    });

    const def: PianorollDef = { ...patternDef(), kind: 'signal', lanes: 1 };

    test('looks back history bars from the playhead', () => {
        const frame = signalFrame(def, {
            chords: [],
            notes: [
                [0, 0, 1, 2, 1],
                [0, 2, 9, 10, 1],
                [0, 4, 11, null, 1],
            ],
            playhead: 12,
        });
        expect(frame.length).toBe(8);
        expect(frame.playhead).toBeNull();
        expect(frame.bars[0]).toEqual({ at: 0, bar: 4, label: '5' });
        expect(frame.notes.map((n) => [n.start, n.end, n.time])).toEqual([
            [5, 6, 'past'],
            [7, 8, 'now'],
        ]);
        expect(frame.current).toEqual({ name: 'e4', notes: ['e4'] });
    });

    test('places the trace in the window', () => {
        const frame = signalFrame(def, {
            chords: [],
            notes: [],
            playhead: 12,
            trace: { first: 4, lanes: [[0.1, 0.4, null, null]], width: 0.5 },
        });
        expect(frame.trace).toEqual([
            { spans: [0.1, 0.4, null, null], start: 0, width: 0.5 },
        ]);
        const pattern = patternFrame(patternDef(), 5.5, {
            chords: [],
            notes: [],
            playhead: 5.5,
            trace: { first: 4.5, lanes: [[0, 0]], width: 0.5 },
        });
        expect(pattern.trace[0].start).toBe(0);
    });

    test('a sounding stack shows its chord', () => {
        const frame = signalFrame(
            { ...def, lanes: 3 },
            {
                chords: [[0, 1, 'c3:M']],
                notes: [
                    [0, -12, 0, null, 1],
                    [1, -8, 0, null, 1],
                    [2, -5, 0, null, 1],
                ],
                playhead: 1,
            },
        );
        expect(frame.current?.name).toBe('c3:M');
        expect(frame.chords[0].time).toBe('now');
    });
});
