import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { EMIT_AHEAD } from '../../../song/protocol';
import {
    MIN_LEAD,
    SUBMIT_AHEAD,
    SongTimeline,
    nextWholeBar,
    startOf,
    type TimelineCue,
} from '../songTimeline';
import { fuzzOptions } from './fuzzRuns';

/** A tempo that holds for a while, in milliseconds. */
const segmentArb = fc.record({
    bpm: fc.integer({ max: 240, min: 40 }),
    ms: fc.integer({ max: 20_000, min: 500 }),
});

const scenarioArb = fc.record({
    /** Each cue's length, in quarter bars. */
    bars: fc.array(fc.integer({ max: 24, min: 1 }), {
        maxLength: 10,
        minLength: 1,
    }),
    tempo: fc.array(segmentArb, { maxLength: 4, minLength: 1 }),
    beatsPerBar: fc.integer({ max: 7, min: 2 }),
    /** Milliseconds between ticks, late by up to a third. */
    ticks: fc.array(fc.integer({ max: 130, min: 1 }), {
        maxLength: 600,
        minLength: 50,
    }),
    /** At which tick the script is reloaded, jumps, or the song stops. */
    reloadAt: fc.option(fc.nat(), { nil: undefined }),
    jumpAt: fc.option(fc.nat(), { nil: undefined }),
    stopAt: fc.option(fc.nat(), { nil: undefined }),
});

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

/** The song position after `ms`, starting `lead` bars before song bar 0. */
function positionAt({ tempo, beatsPerBar }: Scenario, ms: number): number {
    let bars = -0.6;
    let left = ms;
    for (const [i, { bpm, ms: span }] of tempo.entries()) {
        const take = i === tempo.length - 1 ? left : Math.min(left, span);
        bars += (take * bpm) / 60_000 / beatsPerBar;
        left -= take;
        if (left <= 0) {
            break;
        }
    }
    return bars;
}

interface Submitted {
    run: number;
    cue: TimelineCue;
    start: number;
    position: number;
    covering: boolean;
}

/**
 * Plays `scenario` through timelines as the player does: each tick the
 * conductor names every cue whose turn came, then the timeline says what to
 * submit. A reload replays the run fast-forwarded into a new timeline.
 */
function play(scenario: Scenario) {
    const cues: TimelineCue[] = [];
    let at = 0;
    for (const [index, quarters] of scenario.bars.entries()) {
        const bars = quarters / 4;
        cues.push({ at, bars, index, line: index + 1, ref: `c${index}` });
        at += bars;
    }
    const submitted: Submitted[] = [];
    const runs = [{ emitted: 0, timeline: new SongTimeline() }];
    let ms = 0;
    let jumped: { position: number; at: number } | null = null;
    let reloaded: number | null = null;
    for (const [tick, wait] of scenario.ticks.entries()) {
        if (tick === scenario.stopAt) {
            break;
        }
        ms += wait;
        const position = positionAt(scenario, ms);
        if (tick === scenario.reloadAt && !jumped) {
            reloaded = position;
            runs.push({ emitted: 0, timeline: new SongTimeline(true) });
        }
        const run = runs.at(-1)!;
        const turn = (i: number) =>
            i === 0 ||
            position >= cues[i - 1].at + cues[i - 1].bars! - EMIT_AHEAD;
        if (!jumped) {
            while (run.emitted < cues.length && turn(run.emitted)) {
                run.timeline.add(cues[run.emitted++]);
            }
        }
        if (tick === scenario.jumpAt && !jumped) {
            // `queue` jumps from the run's time, the end of its last cue.
            const last = run.emitted > 0 ? cues[run.emitted - 1] : null;
            const from = last ? last.at + last.bars! : 0;
            const jumpAt = Math.max(Math.ceil(from), nextWholeBar(position));
            jumped = { at: jumpAt, position };
            run.timeline.jump({
                at: jumpAt,
                bars: null,
                index: cues.length,
                line: 99,
                ref: 'jump',
            });
        }
        for (const due of run.timeline.due(position)) {
            submitted.push({ ...due, position, run: runs.length - 1 });
        }
    }
    return {
        cues,
        emitted: runs.at(-1)!.emitted,
        final: positionAt(scenario, ms),
        jumped,
        reloaded,
        submitted,
    };
}

describe('the song timeline', () => {
    test('submits each cue once, a bar ahead, never before the one before it starts', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { cues, emitted, final, jumped, reloaded, submitted } =
                    play(scenario);
                for (const run of [0, 1]) {
                    const ofRun = submitted.filter((s) => s.run === run);
                    const indices = ofRun.map((s) => s.cue.index);
                    expect(new Set(indices).size).toBe(indices.length);
                    let lastStart = -Infinity;
                    for (const s of ofRun) {
                        expect(s.start - s.position).toBeGreaterThanOrEqual(
                            MIN_LEAD - 1e-9,
                        );
                        if (s.covering) {
                            // The cue playing at the first bar the reload
                            // reaches, submitted for that bar.
                            expect(s.start).toBe(nextWholeBar(s.position));
                            expect(s.cue.at).toBeLessThan(
                                s.position + MIN_LEAD,
                            );
                            if (s.cue.bars !== null) {
                                expect(s.cue.at + s.cue.bars).toBeGreaterThan(
                                    s.start,
                                );
                            }
                            lastStart = s.start;
                            continue;
                        }
                        expect(s.position).toBeGreaterThanOrEqual(
                            s.cue.at - SUBMIT_AHEAD,
                        );
                        expect(s.position).toBeGreaterThanOrEqual(lastStart);
                        // The model's start: its own bar, or the next one when
                        // that is too close.
                        expect(s.start).toBe(
                            s.cue.at - s.position < MIN_LEAD
                                ? nextWholeBar(s.position)
                                : s.cue.at,
                        );
                        lastStart = s.start;
                    }
                }
                if (jumped) {
                    // The jump plays after every cue before it, from its bar.
                    const jumps = submitted.filter((s) => s.cue.ref === 'jump');
                    expect(jumps.length).toBeLessThanOrEqual(1);
                    for (const jump of jumps) {
                        expect(jump.start).toBe(
                            startOf(jumped.at, jump.position),
                        );
                        const others = submitted.filter(
                            (s) => s.run === jump.run && s !== jump,
                        );
                        for (const other of others) {
                            expect(other.start).toBeLessThanOrEqual(jump.start);
                        }
                    }
                }
                if (reloaded !== null) {
                    // A cue that ended before the reload is never submitted
                    // again; one playing then is offered as covering.
                    for (const s of submitted.filter((x) => x.run === 1)) {
                        if (s.cue.bars !== null) {
                            expect(s.cue.at + s.cue.bars).toBeGreaterThan(
                                reloaded,
                            );
                        }
                    }
                }
                if (reloaded === null) {
                    // Every cue named whose start the playhead passed was
                    // submitted.
                    for (const cue of cues.slice(0, emitted)) {
                        if (final >= cue.at + 0.01 && cue.at > -0.6) {
                            const ofCue = submitted.find(
                                (s) => s.cue.index === cue.index,
                            );
                            expect(ofCue).toBeDefined();
                        }
                    }
                }
            }),
            fuzzOptions(200),
        );
    });

    test('a reload skips the cues that ended and offers the playing one as covering', () => {
        const timeline = new SongTimeline(true);
        const cue = (index: number, at: number, bars: number) => ({
            at,
            bars,
            index,
            line: 1,
            ref: `c${index}`,
        });
        timeline.add(cue(0, 0, 4));
        timeline.add(cue(1, 4, 4));
        timeline.add(cue(2, 8, 4));
        timeline.add(cue(3, 12, 4));
        const due = timeline.due(9.5);
        expect(due.map((d) => [d.cue.index, d.start, d.covering])).toEqual([
            [2, 10, true],
        ]);
        expect(timeline.due(10.99)).toEqual([]);
        expect(timeline.due(11).map((d) => [d.cue.index, d.start])).toEqual([
            [3, 12],
        ]);
        expect(timeline.current(10.5)?.cue.index).toBe(2);
        expect(timeline.current(12)?.cue.index).toBe(3);
    });

    test('a reload just before a cue starts offers that cue, never the one ending', () => {
        for (const [position, start] of [
            [7.5, 8],
            [7.95, 9],
        ]) {
            const reloaded = new SongTimeline(true);
            reloaded.add({ at: 0, bars: 8, index: 0, line: 1, ref: 'a' });
            reloaded.add({ at: 8, bars: 4, index: 1, line: 2, ref: 'b' });
            expect(
                reloaded.due(position).map((d) => [d.cue.ref, d.start]),
            ).toEqual([['b', start]]);
            expect(reloaded.current(position)?.cue.ref).toBe(
                position < 8 ? 'a' : 'b',
            );
            expect(reloaded.current(8)?.cue.ref).toBe('b');
        }
    });

    test('a longer lead moves a target it cannot reach to the next bar', () => {
        const timeline = new SongTimeline();
        timeline.add({ at: 0, bars: 12, index: 0, line: 1, ref: 'a' });
        timeline.due(-0.5);
        timeline.add({ at: 12, bars: 4, index: 1, line: 2, ref: 'b' });
        expect(timeline.due(11.88, 0.15).map((d) => d.start)).toEqual([13]);
        expect(startOf(12, 11.88)).toBe(12);
    });

    test('a target closer than a tenth of a bar moves to the next bar; later cues keep theirs', () => {
        const timeline = new SongTimeline();
        timeline.add({ at: 0, bars: 2, index: 0, line: 1, ref: 'a' });
        expect(timeline.due(-0.05).map((d) => d.start)).toEqual([1]);
        timeline.add({ at: 2, bars: 2, index: 1, line: 2, ref: 'b' });
        expect(timeline.due(1.2).map((d) => d.start)).toEqual([2]);
    });

    test('wakes for the next submission, the next cue to name and the next start', () => {
        const timeline = new SongTimeline();
        timeline.add({ at: 0, bars: 8, index: 0, line: 1, ref: 'a' });
        timeline.due(-0.5);
        expect(timeline.nextWake(-0.5)).toBe(0);
        expect(timeline.nextWake(0.5)).toBe(6);
        timeline.add({ at: 8, bars: 4, index: 1, line: 2, ref: 'b' });
        expect(timeline.nextWake(6)).toBe(7);
    });
});
