import * as fc from 'fast-check';
import { EMIT_AHEAD } from '../../../song/protocol';
import { LaunchPlacer } from '../songLaunches';
import { MIN_LEAD, nextBeat, nextWholeBar } from '../songGrid';
import type { ArrangedCue } from '../songPlan';
import { SAME_BAR as SAME } from '../songTimeMap';
import { SongTimeline } from '../songTimeline';
import {
    arrangedAt,
    EngineModel,
    launchesOf,
    Model,
    refOf,
    unmappedAt,
} from './songLaunchModel';

export const LEAD = MIN_LEAD;
const MAX_JITTER = 0.04;
/**
 * The most beats a bar has whose beat lasts longer than the lead. A reload
 * takes over only such songs: its resume holds an item that starts closer
 * than the lead as playing.
 */
const RELOADABLE_BEATS_PER_BAR = 7;

const onArb = fc.constantFrom('nextBar' as const, 'nextBeat' as const);

/** Controls of a song that plays: the first cue starts at 0, before any bar they apply from. */
const controlsArb = fc.array(
    fc.record({
        at: fc.double({ max: 40, min: 0, noNaN: true }),
        kind: fc.constantFrom(
            'hold' as const,
            'resume' as const,
            'step' as const,
        ),
        /** Whether it applies from the next beat rather than the next bar. */
        beat: fc.boolean(),
    }),
    { maxLength: 6 },
);

export const scenarioArb = fc.record({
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
    /** Holds, resumes and steps of the arrangement, as the debugger makes them. */
    controls: fc.oneof(
        { arbitrary: fc.constant([]), weight: 1 },
        { arbitrary: controlsArb, weight: 2 },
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

export type Scenario =
    typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

export interface Run {
    timeline: SongTimeline;
    /** How many cues the run named; the arrangement's launches come with the next. */
    named: number;
    finished: boolean;
    /** Where the run's conductor stands. */
    sent: number;
    /** Launches `arrange()` made that a hold keeps from their moment. */
    launches: LaunchPlacer;
}

/**
 * Plays `scenario` as the player does, recording every submission. A
 * control applies from the next bar or beat past the lead: a hold keeps
 * the cue playing then, a step lands held on the cue after it.
 */
export function play(scenario: Scenario) {
    const { beatsPerBar } = scenario;
    const cues: ArrangedCue[] = [];
    let time = 0;
    const specs = scenario.cues;
    const spec = (i: number) => specs[i % specs.length];
    for (
        let index = 0;
        scenario.finishes ? index < specs.length : time <= scenario.end + 60;
        index++
    ) {
        const bars = spec(index).beats / beatsPerBar;
        cues.push({ at: time, bars, index, line: 1, ref: `c${index}` });
        time += bars;
    }
    const engine = new EngineModel();
    let launchRefs = 0;
    const presses = [...scenario.presses].sort((a, b) => a.at - b.at);
    const controls = [...scenario.controls].sort((a, b) => a.at - b.at);
    const problems: string[] = [];

    const name = (run: Run, position: number, replayed: boolean) => {
        run.sent = run.timeline.plan.time.playhead(position, run.sent);
        const turn = (i: number) =>
            i === 0 ||
            run.sent >= cues[i - 1].at + cues[i - 1].bars - EMIT_AHEAD;
        const arranged = (i: number) => {
            const queued = spec(i).queue;
            if (!queued) {
                return;
            }
            run.launches.add(
                {
                    bars:
                        queued.beats === null
                            ? null
                            : queued.beats / beatsPerBar,
                    index: 100 + i,
                    line: 1,
                    moment: cues[i].at + cues[i].bars,
                    on: queued.on,
                    ref: `q${i}`,
                    replayed,
                },
                { beatsPerBar, lead: LEAD, position },
            );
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
                run.timeline.plan.time.breakpoints.length === 1 &&
                !due.covering &&
                ref.startsWith('c') &&
                unmappedAt(due.cue.at, cues, launchesOf(run.timeline)) !== ref
            ) {
                problems.push(`hidden ${ref} submitted at ${position}`);
            }
            engine.submit(position, { ref, start: due.start }, due.covering);
        }
    };

    /** Holds, resumes or steps the arrangement from the next bar or beat past `position`. */
    const control = (
        run: Run,
        position: number,
        { beat, kind }: Scenario['controls'][number],
    ) => {
        const song = beat
            ? nextBeat(position, beatsPerBar, LEAD)
            : nextWholeBar(position, LEAD);
        const { time: map } = run.timeline.plan;
        let changed: number | null;
        if (kind === 'step') {
            const cue = arrangedAt(song, cues, map);
            if (!cue) {
                return;
            }
            changed = map.control(position + LEAD, {
                arranged: cue.at + cue.bars,
                holds: 'at',
                rate: 0,
                song,
            });
        } else if (kind === 'hold') {
            changed = map.control(position + LEAD, {
                holds: 'before',
                rate: 0,
                song,
            });
        } else {
            changed = map.control(position + LEAD, { rate: 1, song });
        }
        if (changed !== null) {
            run.launches.retime(changed, {
                beatsPerBar,
                lead: LEAD,
                position,
            });
        }
    };

    const runOf = (timeline: SongTimeline): Run => ({
        finished: false,
        launches: new LaunchPlacer(timeline),
        named: 0,
        sent: -Infinity,
        timeline,
    });
    let run = runOf(new SongTimeline());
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
            controls[0]?.at ?? Infinity,
            extra.find((at) => at > position) ?? Infinity,
            !reloaded && reloadAt !== null ? reloadAt : Infinity,
        ].filter((at) => at > position);
        position = Math.min(...candidates);
        if (!reloaded && reloadAt !== null && position >= reloadAt) {
            reloaded = true;
            const fresh = runOf(
                new SongTimeline(true, run.timeline.plan.time.carry()),
            );
            // The reload's conductor stands where the one it replaces stood.
            fresh.sent = run.sent;
            name(fresh, position, true);
            const carried = run.timeline.launchesFrom(position);
            fresh.timeline.carry(carried);
            run = fresh;
            windows.push({ from: position, run });
        }
        name(run, position, false);
        while (presses.length > 0 && presses[0].at <= position) {
            const press = presses.shift()!;
            run.launches.add(
                {
                    bars:
                        press.beats === null ? null : press.beats / beatsPerBar,
                    index: 200 + launchRefs,
                    line: 1,
                    on: press.on,
                    pressed: press.at - press.delay,
                    ref: `L${launchRefs++}`,
                },
                { beatsPerBar, lead: LEAD, position },
            );
        }
        while (controls.length > 0 && controls[0].at <= position) {
            control(run, position, controls.shift()!);
            // The conductor's playhead moved with the arrangement.
            name(run, position, false);
        }
        submitDue(run, position);
    }
    const models = windows.map(({ from, run: { named, timeline } }) => ({
        from,
        model: new Model(
            beatsPerBar,
            cues.slice(0, named),
            launchesOf(timeline),
            timeline.plan.time,
            position,
        ),
    }));
    return { cues, engine, final: position, models, problems };
}
