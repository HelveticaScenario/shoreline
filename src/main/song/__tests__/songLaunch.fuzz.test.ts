import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { EMIT_AHEAD } from '../../../song/protocol';
import { launchBar } from '../songArrangement';
import type { ArrangedCue, Launch, TimelineCue } from '../songPlan';
import { SAME_BAR as SAME } from '../songPlan';
import { MIN_LEAD, SongTimeline } from '../songTimeline';
import { fuzzOptions } from './fuzzRuns';

const LEAD = MIN_LEAD;
const MAX_JITTER = 0.04;
/**
 * The most beats a bar has whose beat lasts longer than the lead. A reload
 * takes over only such songs: its resume holds an item that starts closer
 * than the lead as playing.
 */
const RELOADABLE_BEATS_PER_BAR = 7;

const onArb = fc.constantFrom('nextBar' as const, 'nextBeat' as const);

const scenarioArb = fc.record({
    /**
     * Each beat lasts the lead plus the latest wake or more, or less than
     * the lead, so a late wake never moves a cue that had room for the lead.
     */
    beatsPerBar: fc.constantFrom(2, 3, 4, 5, 6, 7, 11, 12),
    /** Each cue's length in beats, and a launch `arrange()` makes after it. */
    cues: fc.array(
        fc.record({
            beats: fc.integer({ max: 16, min: 1 }),
            queue: fc.option(
                fc.record({
                    beats: fc.option(fc.integer({ max: 12, min: 1 }), {
                        nil: null,
                    }),
                    on: onArb,
                }),
                { nil: null },
            ),
        }),
        { maxLength: 12, minLength: 1 },
    ),
    /** Whether `arrange()` returns after its last cue, or loops them for good. */
    finishes: fc.boolean(),
    /** Presses in song bars, each launching a scene from a handler. */
    presses: fc.array(
        fc.record({
            at: fc.double({ max: 40, min: -0.5, noNaN: true }),
            beats: fc.option(fc.integer({ max: 12, min: 1 }), { nil: null }),
            /** How long before the handler ran the press came. */
            delay: fc.double({ max: 0.05, min: 0, noNaN: true }),
            on: onArb,
        }),
        { maxLength: 8 },
    ),
    /** Ticks beside the timeline's wakes, from transport reads. */
    extraTicks: fc.array(fc.double({ max: 40, min: -1, noNaN: true }), {
        maxLength: 30,
    }),
    /** How late each wake fires, in bars, below the lead's half. */
    jitter: fc.array(fc.double({ max: MAX_JITTER, min: 0, noNaN: true }), {
        maxLength: 16,
        minLength: 1,
    }),
    reloadAt: fc.option(fc.double({ max: 40, min: -0.5, noNaN: true }), {
        nil: null,
    }),
    end: fc.double({ max: 44, min: 2, noNaN: true }),
});

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

/** A launch with the order it was made in, as the reference orders launches. */
type Made = Launch & { order: number };

/** What the song plays at `bar` given every cue and launch: the model the engine must follow. */
function modelAt(
    bar: number,
    cues: readonly ArrangedCue[],
    launches: readonly Made[],
): string | null {
    const newest = [...launches]
        .filter(({ at }) => at <= bar + SAME)
        .sort((a, b) => a.from - b.from || a.order - b.order)
        .at(-1);
    const cue = cues.filter(({ at }) => at <= bar + SAME).at(-1);
    if (newest && newest.bars !== null) {
        if (bar < newest.at + newest.bars - SAME) {
            return refOf(newest);
        }
    } else if (newest && (!cue || cue.at <= newest.at + SAME)) {
        return refOf(newest);
    }
    return cue ? refOf(cue) : null;
}

const refOf = ({ ref }: TimelineCue) => ref as string;

/** Every launch of `timeline`'s plan, at the bar the plan plays it from. */
const launchesOf = (timeline: SongTimeline) =>
    timeline.launchesFrom(-Infinity) as Made[];

interface Entry {
    start: number;
    ref: string;
}

/**
 * The engine as the song drives it: each submission replaces every one
 * still waiting, and at any bar it plays the latest start at or before it.
 * A covering submission of what was submitted last changes nothing.
 */
class EngineModel {
    entries: Entry[] = [];

    submit(position: number, entry: Entry, covering: boolean): void {
        if (covering && this.entries.at(-1)?.ref === entry.ref) {
            return;
        }
        this.entries = this.entries.filter(({ start }) => start <= position);
        this.entries.push(entry);
    }

    at(bar: number): string | null {
        let playing: Entry | null = null;
        for (const entry of this.entries) {
            if (entry.start <= bar + SAME) {
                playing = entry;
            }
        }
        return playing?.ref ?? null;
    }
}

/** Plays `scenario` as the player does, recording every submission. */
function play(scenario: Scenario) {
    const { beatsPerBar } = scenario;
    const cues: ArrangedCue[] = [];
    let time = 0;
    const specs = scenario.cues;
    const spec = (i: number) => specs[i % specs.length];
    for (
        let index = 0;
        scenario.finishes ? index < specs.length : time <= scenario.end + 4;
        index++
    ) {
        const bars = spec(index).beats / beatsPerBar;
        cues.push({ at: time, bars, index, line: 1, ref: `c${index}` });
        time += bars;
    }
    const engine = new EngineModel();
    let order = 0;
    let launchRefs = 0;
    const presses = [...scenario.presses].sort((a, b) => a.at - b.at);
    const problems: string[] = [];

    interface Run {
        timeline: SongTimeline;
        /** How many cues the run named; the arrangement's launches come with the next. */
        named: number;
        finished: boolean;
    }

    const name = (run: Run, position: number, replayed: boolean) => {
        const turn = (i: number) =>
            i === 0 ||
            position >= cues[i - 1].at + cues[i - 1].bars - EMIT_AHEAD;
        const arranged = (i: number) => {
            const queued = spec(i).queue;
            if (!queued) {
                return;
            }
            const from = cues[i].at + cues[i].bars;
            const launch: Made = {
                at: launchBar(
                    queued.on,
                    from,
                    { beatsPerBar, lead: LEAD, position },
                    replayed,
                ),
                bars: queued.beats === null ? null : queued.beats / beatsPerBar,
                from,
                grid: queued.on === 'nextBar' ? 1 : beatsPerBar,
                index: 100 + i,
                line: 1,
                order: order++,
                ref: `q${i}`,
            };
            run.timeline.launch(launch);
        };
        while (run.named < cues.length && turn(run.named)) {
            if (run.named > 0) {
                arranged(run.named - 1);
            }
            run.timeline.add(cues[run.named++]);
        }
        if (
            !run.finished &&
            scenario.finishes &&
            run.named === cues.length &&
            turn(cues.length)
        ) {
            arranged(cues.length - 1);
            run.finished = true;
            run.timeline.finish();
        }
    };

    /** The start of the submission made last. */
    let lastStart = -Infinity;
    const submitDue = (run: Run, position: number) => {
        for (const due of run.timeline.due(position, LEAD)) {
            const ref = refOf(due.cue);
            // Only a cue may start closer than the lead, on its own bar,
            // less than the lead after the one before it.
            const cramped =
                ref.startsWith('c') &&
                due.start > position &&
                due.start - lastStart < LEAD - SAME;
            if (due.start < position + LEAD - SAME && !cramped) {
                problems.push(`${ref} at ${due.start} from ${position}`);
            }
            lastStart = due.start;
            const beats = due.start * beatsPerBar;
            if (Math.abs(beats - Math.round(beats)) > 1e-6) {
                problems.push(`${ref} off the beat at ${due.start}`);
            }
            // A cue a launch hides is never submitted.
            if (
                !due.covering &&
                ref.startsWith('c') &&
                modelAt(due.cue.at, cues, launchesOf(run.timeline)) !== ref
            ) {
                problems.push(`hidden ${ref} submitted at ${position}`);
            }
            engine.submit(position, { ref, start: due.start }, due.covering);
        }
    };

    let run: Run = {
        finished: false,
        named: 0,
        timeline: new SongTimeline(),
    };
    /** Each run's model holds from the moment it took over. */
    const windows: { from: number; run: Run }[] = [{ from: -Infinity, run }];
    let position = -1;
    let reloaded = false;
    let jitterIndex = 0;
    const extra = [...scenario.extraTicks].sort((a, b) => a - b);
    const reloadAt =
        scenario.beatsPerBar <= RELOADABLE_BEATS_PER_BAR
            ? scenario.reloadAt
            : null;
    name(run, position, false);
    submitDue(run, position);
    while (position < scenario.end) {
        const wake = run.timeline.nextWake(position);
        const late = scenario.jitter[jitterIndex++ % scenario.jitter.length];
        const candidates = [
            scenario.end,
            wake === null ? Infinity : wake + late,
            presses[0]?.at ?? Infinity,
            extra.find((at) => at > position) ?? Infinity,
            !reloaded && reloadAt !== null ? reloadAt : Infinity,
        ].filter((at) => at > position);
        position = Math.min(...candidates);
        if (!reloaded && reloadAt !== null && position >= reloadAt) {
            reloaded = true;
            const fresh: Run = {
                finished: false,
                named: 0,
                timeline: new SongTimeline(true),
            };
            name(fresh, position, true);
            const carried = run.timeline.launchesFrom(position) as Made[];
            fresh.timeline.carry(carried);
            run = fresh;
            windows.push({ from: position, run });
        }
        name(run, position, false);
        while (presses.length > 0 && presses[0].at <= position) {
            const press = presses.shift()!;
            const from = press.at - press.delay;
            const launch: Made = {
                at: launchBar(press.on, from, {
                    beatsPerBar,
                    lead: LEAD,
                    position,
                }),
                bars: press.beats === null ? null : press.beats / beatsPerBar,
                from,
                grid: press.on === 'nextBar' ? 1 : beatsPerBar,
                index: 200 + launchRefs,
                line: 1,
                order: order++,
                ref: `L${launchRefs++}`,
            };
            run.timeline.launch(launch);
        }
        submitDue(run, position);
    }
    return { cues, engine, final: position, problems, windows };
}

describe('launches over the arrangement', () => {
    test('the engine plays what the model plays, on the grid, never closer than the lead', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { cues, engine, final, problems, windows } =
                    play(scenario);
                expect(problems).toEqual([]);
                const step = 1 / scenario.beatsPerBar;
                for (let beat = 0; beat * step <= final; beat++) {
                    const bar = beat * step + 1e-6;
                    const { run } = windows.findLast(
                        ({ from }) => from <= bar,
                    )!;
                    expect([bar, engine.at(bar)]).toEqual([
                        bar,
                        modelAt(
                            bar,
                            cues.slice(0, run.named),
                            launchesOf(run.timeline),
                        ),
                    ]);
                }
                // The arrangement's grid holds under every launch.
                let time = 0;
                for (const cue of cues) {
                    expect(cue.at).toBe(time);
                    time += cue.bars;
                }
            }),
            fuzzOptions(300),
        );
    });
});

describe('a launch', () => {
    const arranged = (timeline: SongTimeline, lengths: number[]) => {
        let at = 0;
        for (const [index, bars] of lengths.entries()) {
            timeline.add({ at, bars, index, line: 1, ref: `c${index}` });
            at += bars;
        }
    };
    const launch = (
        at: number,
        bars: number | null,
        ref: string,
        grid = 1,
    ): Launch => ({
        at,
        bars,
        from: at - 0.5,
        grid,
        index: 50,
        line: 1,
        ref,
    });
    const starts = (timeline: SongTimeline, position: number) =>
        timeline
            .due(position)
            .map(({ covering, cue, start }) => [cue.ref, start, covering]);

    test('claims its bar and plays until the next cue', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 4, 4]);
        expect(starts(timeline, -1)).toEqual([['c0', 0, false]]);
        timeline.launch(launch(4, null, 'pad'));
        expect(starts(timeline, 3.5)).toEqual([['pad', 4, false]]);
        expect(starts(timeline, 7)).toEqual([['c2', 8, false]]);
        expect(timeline.current(5)).toMatchObject({
            cue: { bars: null, ref: 'pad' },
            start: 4,
        });
    });

    test('with bars hides the cues under it, then the arrangement comes back', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 1, 1, 4]);
        starts(timeline, -1);
        timeline.launch(launch(4, 3, 'fill'));
        expect(starts(timeline, 3.2)).toEqual([['fill', 4, false]]);
        expect(starts(timeline, 5.5)).toEqual([]);
        expect(starts(timeline, 6)).toEqual([['c3', 7, true]]);
        expect(timeline.current(7.5)).toMatchObject({
            cue: { ref: 'c3' },
            start: 6,
        });
    });

    test('before the cue that waits replaces it, which is submitted again after it', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [4, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 3.05)).toEqual([['c1', 4, false]]);
        timeline.launch(launch(3.5, 0.25, 'hit'));
        expect(starts(timeline, 3.3)).toEqual([['hit', 3.5, false]]);
        expect(timeline.nextWake(3.3)).toBe(3.5);
        expect(starts(timeline, 3.5)).toEqual([['c0', 3.75, true]]);
        expect(starts(timeline, 3.75)).toEqual([['c1', 4, false]]);
    });

    test('that the playhead caught up with plays from the next bar', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [8]);
        starts(timeline, -1);
        timeline.launch(launch(3.25, null, 'late'));
        expect(starts(timeline, 3.2)).toEqual([['late', 4, false]]);
    });

    test('shorter than the lead keeps the cue after it on its bar', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 15)).toEqual([['c1', 16, false]]);
        const at = launchBar('nextBeat', 15.75, {
            beatsPerBar: 12,
            lead: LEAD,
            position: 15.75,
        });
        expect(at).toBeCloseTo(15 + 11 / 12, 9);
        timeline.launch(launch(at, null, 'fill', 12));
        expect(starts(timeline, 15.75)).toEqual([['fill', at, false]]);
        expect(starts(timeline, 15.92)).toEqual([['c1', 16, false]]);
    });

    test('behind a cue that waits moves to its next beat the lead reaches, leaving the launch made as it was', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16, 4]);
        starts(timeline, -1);
        expect(starts(timeline, 15)).toEqual([['c1', 16, false]]);
        const made = launch(16.25, null, 'pad', 4);
        timeline.launch(made);
        expect(starts(timeline, 15.96)).toEqual([]);
        expect(starts(timeline, 16.17)).toEqual([['pad', 16.5, false]]);
        expect(made.at).toBe(16.25);
        expect(timeline.current(16.6)).toMatchObject({
            cue: { ref: 'pad' },
            start: 16.5,
        });
    });

    test('carries over a reload: the newest that started and every one to come', () => {
        const timeline = new SongTimeline();
        arranged(timeline, [16]);
        starts(timeline, -1);
        const older = launch(2, null, 'older');
        const playing = launch(4, null, 'playing');
        const coming = launch(8, 2, 'coming');
        for (const made of [older, playing, coming]) {
            timeline.launch(made);
        }
        expect(timeline.launchesFrom(5)).toEqual([playing, coming]);
        const reloaded = new SongTimeline(true);
        arranged(reloaded, [16]);
        reloaded.carry(timeline.launchesFrom(5.5));
        expect(starts(reloaded, 5.5)).toEqual([['playing', 6, true]]);
        expect(starts(reloaded, 7.2)).toEqual([['coming', 8, false]]);
        expect(starts(reloaded, 9)).toEqual([['c0', 10, true]]);
    });
});
