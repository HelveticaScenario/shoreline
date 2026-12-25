import { describe, expect, test } from 'vitest';
import type {
    PianorollDef,
    PianorollPatternData,
} from '../../../shared/dsl/pianorollTypes';
import { noteName, patternFrame, signalFrame } from './pianorollFrame';

const CHORDS = [
    { name: 'c3:M', start: 0, end: 1, notes: [-12, -8, -5] },
    { name: 'a2:m', start: 1, end: 2, notes: [-15, -12, -8] },
];

function pattern(
    overrides: Partial<PianorollPatternData> = {},
): PianorollPatternData {
    return {
        chords: CHORDS.map(({ name, start, end }) => ({ end, name, start })),
        groove: null,
        notes: CHORDS.flatMap(({ start, end, notes }) =>
            notes.map((semitone) => ({ end, semitone, start })),
        ),
        period: 2,
        ribbonLength: 1024,
        ribbonOffset: 0,
        ...overrides,
    };
}

function patternDef(overrides: Partial<PianorollDef> = {}): PianorollDef {
    return {
        color: 'single',
        history: 2,
        kind: 'pattern',
        lanes: 3,
        moduleId: '$cycle-1',
        pattern: pattern(),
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
    test('scrolls a period wide with the playhead in the middle', () => {
        const frame = patternFrame(patternDef(), 5.5);
        expect(frame.length).toBe(2);
        expect(frame.playhead).toBe(1);
        expect(frame.from).toBe(4.5);
        const times = frame.notes.map((n) => n.time);
        expect(times.filter((t) => t === 'past')).toHaveLength(3);
        expect(times.filter((t) => t === 'now')).toHaveLength(3);
        expect(times.filter((t) => t === 'next')).toHaveLength(3);
        expect(frame.current).toEqual({
            name: 'a2:m',
            notes: ['a2', 'c3', 'e3'],
        });
    });

    test('numbers bars by their place in the period', () => {
        const frame = patternFrame(patternDef(), 5.5);
        expect([4, 5, 6].map(frame.barLabel)).toEqual(['1', '2', '1']);
    });

    test('fractional periods number bars by clock bar', () => {
        const frame = patternFrame(
            patternDef({
                history: 4,
                pattern: pattern({ period: 1.5, ribbonLength: 1.5 }),
            }),
            2,
        );
        expect(frame.barPeriod).toBeNull();
        expect([0, 1, 2, 3].map(frame.barLabel)).toEqual(['1', '2', '3', '4']);
    });

    test('draws no chord before the first bar', () => {
        const frame = patternFrame(patternDef(), 0.5);
        expect(frame.from).toBeLessThan(0);
        expect(frame.chords.map((c) => [c.name, c.time])).toEqual([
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

    test('spans history bars whether wider or narrower than the period', () => {
        const narrower = patternFrame(patternDef({ history: 1 }), 5.5);
        expect(narrower.length).toBe(1);
        expect(narrower.playhead).toBe(0.5);
        expect(narrower.from).toBe(5);
        expect(narrower.chords.map((c) => c.name)).toEqual(['a2:m']);

        const wider = patternFrame(patternDef({ history: 6 }), 5.5);
        expect(wider.length).toBe(6);
        expect(wider.playhead).toBe(3);
        expect(wider.from).toBe(2.5);
        expect(wider.chords.map((c) => c.name)).toEqual([
            'c3:M',
            'a2:m',
            'c3:M',
            'a2:m',
            'c3:M',
            'a2:m',
            'c3:M',
        ]);

        const longPeriod = patternFrame(
            patternDef({ history: 8, pattern: pattern({ period: 1024 }) }),
            9,
        );
        expect(longPeriod.length).toBe(8);
        expect(longPeriod.playhead).toBe(4);
        expect(longPeriod.notes).toHaveLength(0);
    });

    test('the notes to come carry on across the ribbon wrap', () => {
        const def = patternDef({
            history: 8,
            pattern: pattern({ period: 1024 }),
        });
        const frame = patternFrame(def, 1023.5);
        expect(frame.chords.map((c) => [c.name, c.start + frame.from])).toEqual(
            [
                ['c3:M', 1024],
                ['a2:m', 1025],
            ],
        );
        expect(frame.barLabel(1024)).toBe('1');
    });

    test('a ribbon offset plays from clock 0', () => {
        const def = patternDef({
            pattern: pattern({ period: 2, ribbonLength: 2, ribbonOffset: 1 }),
        });
        const frame = patternFrame(def, 1.5);
        expect(frame.chords.map((c) => [c.name, c.start + frame.from])).toEqual(
            [
                ['a2:m', 0],
                ['c3:M', 1],
                ['a2:m', 2],
            ],
        );
    });

    test('a groove moves when notes start but not how long they last', () => {
        const def = patternDef({
            history: 1,
            pattern: pattern({
                chords: [
                    { end: 1 / 16, name: 'c4', start: 0 },
                    { end: 2 / 16, name: 'd4', start: 1 / 16 },
                ],
                groove: { grid: 16, timing: [0, 0.4] },
                notes: [
                    { end: 1 / 16, semitone: 0, start: 0 },
                    { end: 2 / 16, semitone: 2, start: 1 / 16 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.5);
        const placed = frame.notes.map((n) => [
            n.semitone,
            n.start + frame.from,
            n.end + frame.from,
        ]);
        expect(placed[0]).toEqual([0, 0, 1 / 16]);
        expect(placed[1][1]).toBeCloseTo(1.4 / 16, 12);
        expect(placed[1][2]).toBeCloseTo(2.4 / 16, 12);
        const chords = frame.chords.map((c) => [
            c.start + frame.from,
            c.end + frame.from,
        ]);
        expect(chords[0]).toEqual([0, 1 / 16]);
        expect(chords[1][0]).toBeCloseTo(1.4 / 16, 12);
        expect(chords[1][1]).toBeCloseTo(2.4 / 16, 12);
    });

    test('a late note is cut short where the next takes its voice', () => {
        const def = patternDef({
            history: 1,
            lanes: 1,
            pattern: pattern({
                chords: [
                    { end: 0.5, name: 'c4', start: 0 },
                    { end: 1, name: 'd4', start: 0.5 },
                ],
                groove: { grid: 2, timing: [0, 0.5] },
                notes: [
                    { end: 0.5, semitone: 0, start: 0 },
                    { end: 1, semitone: 2, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 1);
        const at = (t: number) => t + frame.from;
        expect(
            frame.notes.map((n) => [n.semitone, at(n.start), at(n.end)]),
        ).toEqual([
            [2, 0.75, 1],
            [0, 1, 1.5],
        ]);
        expect(
            frame.chords.map((c) => [c.name, at(c.start), at(c.end)]),
        ).toEqual([
            ['d4', 0.75, 1],
            ['c4', 1, 1.5],
        ]);
    });

    test('a chord ending with two notes under early swing holds until the later note ends', () => {
        // `c4` spans [0, 1] straight while `e4` spans [0.5, 1] pulled early by
        // -0.25 steps of a 2-step grid (starts at 0.375, ends at 0.875). The
        // chord ending at written 1.0 must run to 1.0, not 0.875.
        const def = patternDef({
            history: 1,
            lanes: 2,
            pattern: pattern({
                chords: [
                    { end: 0.5, name: 'c4', start: 0 },
                    { end: 1, name: 'c4,e4', start: 0.5 },
                ],
                groove: { grid: 2, timing: [0, -0.25] },
                notes: [
                    { end: 1, semitone: 0, start: 0 },
                    { end: 1, semitone: 4, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.5);
        const chord = frame.chords.find((c) => c.name === 'c4,e4')!;
        expect(chord.start + frame.from).toBeCloseTo(0.375, 12);
        expect(chord.end + frame.from).toBeCloseTo(1, 12);
    });

    test('voice stealing under swing steals overhanging notes, never sibling chord notes', () => {
        const def = patternDef({
            history: 1,
            lanes: 2,
            pattern: pattern({
                chords: [
                    { end: 0.5, name: 'c3', start: 0.25 },
                    { end: 1, name: 'e4,g4', start: 0.5 },
                ],
                groove: { grid: 4, timing: [0, 0.5] },
                notes: [
                    { end: 0.5, semitone: -12, start: 0.25 },
                    { end: 1, semitone: 4, start: 0.5 },
                    { end: 1, semitone: 7, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.6);
        const at = (t: number) => t + frame.from;
        expect(
            frame.notes.map((n) => [n.semitone, at(n.start), at(n.end)]),
        ).toEqual([
            [-12, 0.375, 0.5],
            [4, 0.5, 1],
            [7, 0.5, 1],
        ]);
        expect(frame.current).toEqual({ name: 'e4,g4', notes: ['e4', 'g4'] });
    });

    test('grooved chords never emit negative-width or overlapping spans', () => {
        const def = patternDef({
            history: 1,
            lanes: 2,
            pattern: pattern({
                chords: [
                    { end: 0.25, name: 'c3', start: 0 },
                    { end: 0.5, name: 'c3,e4', start: 0.25 },
                    { end: 0.5625, name: 'c3', start: 0.5 },
                    { end: 0.625, name: 'c3,g4', start: 0.5625 },
                ],
                groove: { grid: 4, timing: [0, 0.5] },
                notes: [
                    { end: 1, semitone: -12, start: 0 },
                    { end: 0.5, semitone: 4, start: 0.25 },
                    { end: 0.625, semitone: 7, start: 0.5625 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.5);
        for (let i = 0; i < frame.chords.length; i++) {
            expect(frame.chords[i].end).toBeGreaterThan(frame.chords[i].start);
            if (i > 0) {
                expect(frame.chords[i].start).toBeGreaterThanOrEqual(
                    frame.chords[i - 1].end - 1e-12,
                );
            }
        }
        expect(frame.chords.map((c) => c.name)).toEqual([
            'c3',
            'c3,e4',
            'c3,g4',
        ]);
    });

    test('grooved chord endings follow notes overhanging the period seam', () => {
        const def = patternDef({
            history: 1,
            lanes: 2,
            pattern: pattern({
                chords: [
                    { end: 0.25, name: 'c4,e4', start: 0 },
                    { end: 0.5, name: 'e4', start: 0.25 },
                ],
                groove: { grid: 4, timing: [0, 0, 0.5, 0] },
                notes: [
                    { end: 0.75, semitone: 4, start: 0 },
                    { end: 1.25, semitone: 0, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 1.3);
        const chord = frame.chords.find((c) => c.name === 'c4,e4')!;
        expect(chord.end + frame.from).toBeCloseTo(1.375, 12);
        expect(frame.current).toEqual({ name: 'c4,e4', notes: ['c4', 'e4'] });
    });

    test('multi-period note overhangs do not inflate chord endings at periodEnd', () => {
        // `c4` starts at 0 and holds for 3 bars across a 1-bar period.
        const def = patternDef({
            history: 2,
            lanes: 1,
            pattern: pattern({
                chords: [{ end: 1, name: 'c4', start: 0 }],
                groove: { grid: 2, timing: [0, 0.25] },
                notes: [{ end: 3, semitone: 0, start: 0 }],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 1.5);
        for (const chord of frame.chords) {
            expect(chord.end - chord.start).toBeCloseTo(1, 12);
        }
    });

    test('partial chord steals under swing use batch min-cost pitch matching', () => {
        // 3 overhanging voices {0, 5, 11}; incoming chord [4, 6] matches {0, 5}
        // (total distance 5 vs 6 for {5, 11}), leaving 11 uncut.
        const def = patternDef({
            history: 1,
            lanes: 3,
            pattern: pattern({
                chords: [
                    { end: 0.5, name: 'c4,f4,b4', start: 0.25 },
                    { end: 1, name: 'e4,f#4', start: 0.5 },
                ],
                groove: { grid: 4, timing: [0, 0.5] },
                notes: [
                    { end: 0.5, semitone: 0, start: 0.25 },
                    { end: 0.5, semitone: 5, start: 0.25 },
                    { end: 0.5, semitone: 11, start: 0.25 },
                    { end: 1, semitone: 4, start: 0.5 },
                    { end: 1, semitone: 6, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.5);
        const at = (t: number) => t + frame.from;
        const firstGroup = frame.notes
            .filter((n) => Math.abs(at(n.start) - 0.375) < 1e-9)
            .map((n) => [n.semitone, at(n.end)]);
        expect(firstGroup).toEqual([
            [0, 0.5],
            [5, 0.5],
            [11, 0.625],
        ]);
    });

    test('a zero period falls back to clock bar numbering instead of NaN', () => {
        const frame = patternFrame(
            patternDef({ pattern: pattern({ period: 0, ribbonLength: 0 }) }),
            1,
        );
        expect(frame.barPeriod).toBeNull();
        expect(frame.barLabel(0)).toBe('1');
    });

    test('free voices keep the chord notes nearest the pitches they last held', () => {
        // Both voices start on c4, so `$cycle` keeps c4 and e4 and drops g4.
        const def = patternDef({
            lanes: 2,
            pattern: pattern({
                chords: [{ end: 1, name: 'c4:M', start: 0 }],
                notes: [
                    { end: 1, semitone: 7, start: 0 },
                    { end: 1, semitone: 0, start: 0 },
                    { end: 1, semitone: 4, start: 0 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        const frame = patternFrame(def, 0.5);
        const now = frame.notes.filter((n) => n.time === 'now');
        expect(now.map((n) => n.semitone).sort((a, b) => a - b)).toEqual([
            0, 4,
        ]);
    });

    test('the notes drawn hold still as the window scrolls past where they started', () => {
        // One voice: c4 holds 0–3, so d4 at 1 is dropped and e4 at 3.5 plays.
        const def = patternDef({
            lanes: 1,
            pattern: pattern({
                chords: [],
                notes: [
                    { end: 3, semitone: 0, start: 0 },
                    { end: 4, semitone: 2, start: 1 },
                    { end: 4, semitone: 4, start: 3.5 },
                ],
                period: 8,
                ribbonLength: 8,
            }),
        });
        for (const bars of [3.9, 4.1, 4.4]) {
            const frame = patternFrame(def, bars);
            const at = (t: number) => t + frame.from;
            expect(
                frame.notes.map((n) => [n.semitone, at(n.start), at(n.end)]),
            ).toEqual([...(bars - 1 < 3 ? [[0, 0, 3]] : []), [4, 3.5, 4]]);
        }
    });

    test('voices carry over from earlier laps', () => {
        // Lap 0 leaves the voice on e4, so lap 1's chord keeps e4 over c4.
        const def = patternDef({
            history: 1,
            lanes: 1,
            pattern: pattern({
                chords: [],
                notes: [
                    { end: 0.5, semitone: 0, start: 0 },
                    { end: 0.5, semitone: 4, start: 0 },
                    { end: 1, semitone: 4, start: 0.5 },
                ],
                period: 1,
                ribbonLength: 1,
            }),
        });
        expect(patternFrame(def, 0.25).notes[0].semitone).toBe(0);
        for (const bars of [1.25, 7.25, 1000.25]) {
            const first = patternFrame(def, bars).notes.find(
                (n) => n.time === 'now',
            );
            expect(first?.semitone).toBe(4);
        }
    });

    test('a note whose voice is taken as it starts is not drawn', () => {
        const def = patternDef({ lanes: 2 });
        const frame = patternFrame(def, 0.5);
        const now = frame.notes.filter((n) => n.time === 'now');
        expect(now).toHaveLength(2);
    });

    test('fits the keys to every note of the period, so they hold still', () => {
        const early = patternFrame(patternDef(), 0.25);
        const later = patternFrame(patternDef(), 1.75);
        expect([early.low, early.high]).toEqual([later.low, later.high]);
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
    const def: PianorollDef = {
        ...patternDef(),
        history: 8,
        kind: 'signal',
        lanes: 1,
    };

    test('looks back history bars from the playhead', () => {
        const frame = signalFrame(def, {
            chords: [
                [1, 2, 'c4'],
                [9, 10, 'd4'],
                [11, 12, 'e4'],
            ],
            notes: [
                [0, 0, 1, 2],
                [0, 2, 9, 10],
                [0, 4, 11, null],
            ],
            playhead: 12,
        });
        expect(frame.length).toBe(8);
        expect(frame.playhead).toBeNull();
        expect(frame.from).toBe(4);
        expect(frame.barLabel(4)).toBe('5');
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
            trace: { first: 4, lanes: [[[0, 0.1, 0.4]]], width: 0.5 },
        });
        expect(frame.trace).toEqual([
            { runs: [[0, 0.1, 0.4]], start: 0, width: 0.5 },
        ]);
        const rolled = patternFrame(patternDef(), 5.5, {
            chords: [],
            notes: [],
            playhead: 5.5,
            trace: { first: 4.5, lanes: [[[0, 0, 0]]], width: 0.5 },
        });
        expect(rolled.trace[0].start).toBe(0);
    });

    test('a sounding stack shows its chord', () => {
        const frame = signalFrame(
            { ...def, lanes: 3 },
            {
                chords: [[0, 1, 'c3:M']],
                notes: [
                    [0, -12, 0, null],
                    [1, -8, 0, null],
                    [2, -5, 0, null],
                ],
                playhead: 1,
            },
        );
        expect(frame.current?.name).toBe('c3:M');
        expect(frame.chords[0].time).toBe('now');
    });
});
