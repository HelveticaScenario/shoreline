import * as fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import type { Active } from '../songActive';
import { nextWholeBar } from '../songGrid';
import type { SongPlan } from '../songPlan';
import { fuzzOptions } from './fuzzRuns';
import { heldProblems, SAMPLE } from './songHeldCheck';
import { EngineModel } from './songLaunchModel';
import { closeCompiler, FILE, songHarness } from './songPlayerHarness';

afterAll(closeCompiler);

/** Song bar 0 is engine bar 5: the song starts at engine bar 4.5. */
const START_BAR = 5;
const LEAD_MS = 220;
const NOTES = ['a1', 'b1', 'c3', 'd3', 'e3', 'f3'];
const SCENES: Record<string, string> = Object.fromEntries(
    [...NOTES, 'g3', 'a3'].map((note) => [note, `bass: $saw('${note}')\n`]),
);
/** The scene a pad with `bars` launches, and the one a pad without them does. */
const FILL = 'g3';
const HOLD_FILL = 'a3';

/** Cue lengths are whole beats in both signatures the song switches between. */
const halfBars = fc.integer({ max: 8, min: 1 }).map((n) => n / 2);

const scenarioArb = fc.record({
    cues: fc.array(
        fc.record({
            bars: halfBars,
            /** A loop over the pad around the cue. */
            loop: fc.boolean(),
        }),
        { maxLength: 5, minLength: 1 },
    ),
    /** Whether `arrange()` plays its cues once or for good. */
    forever: fc.boolean(),
    fill: fc.record({
        bars: halfBars,
        on: fc.constantFrom('nextBar' as const, 'nextBeat' as const),
    }),
    events: fc.array(
        fc.record({
            at: fc.double({ max: 24, min: -0.4, noNaN: true }),
            event: fc.oneof(
                {
                    arbitrary: fc.record({
                        kind: fc.constantFrom(
                            'hold' as const,
                            'resume' as const,
                            'step' as const,
                        ),
                        beat: fc.boolean(),
                    }),
                    weight: 4,
                },
                {
                    arbitrary: fc.record({
                        kind: fc.constant('press' as const),
                        note: fc.constantFrom(36, 38, 40),
                        /** How long before it reached the song the press was stamped. */
                        delay: fc.double({ max: 0.05, min: 0, noNaN: true }),
                    }),
                    weight: 3,
                },
                {
                    arbitrary: fc.constant({ kind: 'reload' as const }),
                    weight: 1,
                },
                {
                    arbitrary: fc.constant({ kind: 'cancel' as const }),
                    weight: 1,
                },
                {
                    /** Run from Cursor on the `cue`th cue's line, as many as there are. */
                    arbitrary: fc.record({
                        kind: fc.constant('seek' as const),
                        cue: fc.nat({ max: 4 }),
                    }),
                    weight: 1,
                },
                {
                    arbitrary: fc.record({
                        kind: fc.constant('tempo' as const),
                        barsPerMs: fc.double({
                            max: 0.002,
                            min: 0.0002,
                            noNaN: true,
                        }),
                    }),
                    weight: 1,
                },
                {
                    arbitrary: fc.record({
                        kind: fc.constant('signature' as const),
                        beatsPerBar: fc.constantFrom(2, 4),
                    }),
                    weight: 1,
                },
            ),
        }),
        { maxLength: 14 },
    ),
    /** How late each tick reads the transport, in bars, below the lead's half. */
    jitter: fc.array(fc.double({ max: 0.04, min: 0, noNaN: true }), {
        maxLength: 12,
        minLength: 1,
    }),
    end: fc.double({ max: 26, min: 4, noNaN: true }),
});

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

/**
 * Scenarios of two or more whole-bar cues, none looping, whose holds,
 * resumes and steps come late in a bar, so a hold often lands where one
 * cue gives way to the next.
 */
const boundaryArb: fc.Arbitrary<Scenario> = fc
    .tuple(
        scenarioArb,
        fc.array(
            fc.record({
                at: fc.integer({ max: 14, min: 0 }).chain((bar) =>
                    fc.double({
                        max: bar + 0.95,
                        min: bar + 0.6,
                        noNaN: true,
                    }),
                ),
                event: fc.record({
                    kind: fc.constantFrom(
                        'hold' as const,
                        'hold' as const,
                        'resume' as const,
                        'step' as const,
                    ),
                    beat: fc.constant(false),
                }),
            }),
            { maxLength: 8, minLength: 1 },
        ),
    )
    .map(([scenario, events]) => ({
        ...scenario,
        cues: [...scenario.cues, ...scenario.cues].slice(0, 5).map((cue) => ({
            bars: Math.ceil(cue.bars),
            loop: false,
        })),
        end: Math.max(scenario.end, 16),
        events,
    }));

/** The line of the script's first cue; each cue has a line of its own. */
const FIRST_CUE_LINE = 7;

/** The song script of `scenario`: its cues in order, the pads launching fills. */
function scriptOf({ cues, fill, forever }: Scenario): string {
    const body = cues.map(({ bars, loop }, i) => {
        const cue = `await cue('${NOTES[i]}', { bars: ${bars} });`;
        return loop ? `await loopUntil(pad, async () => { ${cue} });` : cue;
    });
    return [
        "scope('bass');",
        "const pad = midi.note(36, { device: 'pads' });",
        `midi.note(38, { device: 'pads' }).onPress(() => queue('${FILL}', { bars: ${fill.bars}, on: '${fill.on}' }));`,
        `midi.note(40, { device: 'pads' }).onPress(() => queue('${HOLD_FILL}', { on: '${fill.on}' }));`,
        'export async function arrange() {',
        forever ? 'while (true) {' : '{',
        ...body,
        '}',
        '}',
    ].join('\n');
}

const sceneOf = (source: string) =>
    Object.entries(SCENES).find(([, text]) => text === source)?.[0] ?? source;

/** What a plan plays at `bar`, by scene. */
const plays = (plan: SongPlan, bar: number): string | null | undefined => {
    const playing = plan.at(bar);
    return playing && (playing.item.ref as string);
};

async function play(scenario: Scenario): Promise<void> {
    const script = scriptOf(scenario);
    const song = songHarness({
        bar: 4.5,
        file: FILE,
        leadMs: LEAD_MS,
        playing: "bass: $saw('c2')\n",
        scenes: SCENES,
    });
    const { player, reading } = song;
    const active = () =>
        (player as unknown as { active: Active | null }).active!;
    expect(await player.start(FILE, script)).toBeNull();
    await song.settle();
    const engine = new EngineModel();
    const problems: string[] = [];
    /** Bars the engine may play other than the plan: a reload's catch-up, or after Cancel Queued. */
    const excused: [from: number, to: number][] = [];
    /** Each run's plan holds from where it took over. */
    const windows: { from: number; plan: SongPlan }[] = [];
    let seen = 0;
    let cancelledAt: number | null = null;
    /** The start of the run submitted last. */
    let lastStart = -Infinity;
    /** The song bar the test moves the transport to. */
    let now = reading.bar - START_BAR;
    /** The song bar the player reads. */
    const position = () => reading.bar - START_BAR;
    const lead = () => Math.max(0.1, LEAD_MS * reading.barsPerMs);
    /** Takes the runs the player submitted since, each at the playhead now. */
    const take = () => {
        const runs = song.runs.slice(seen).filter((run) => run.song);
        seen = song.runs.length;
        for (const run of runs) {
            const start = run.atBar! - START_BAR;
            const at = position();
            // Only a cue less than the lead after the one before keeps its
            // bar closer than the lead.
            const cramped = start > at && start - lastStart < lead() + 1e-6;
            if (start < at + lead() - 1e-6 && !cramped) {
                problems.push(`${sceneOf(run.source)} at ${start} from ${at}`);
            }
            lastStart = start;
            // One item waits: what is submitted replaces what waited.
            engine.submit(at, { ref: sceneOf(run.source), start }, false);
            if (cancelledAt !== null) {
                excused.push([cancelledAt, start]);
                cancelledAt = null;
            }
        }
    };
    const runOf = () => active().run;
    const track = () => {
        const plan = runOf().timeline.plan;
        if (windows.at(-1)?.plan !== plan) {
            windows.push({ from: position(), plan });
        }
    };
    track();
    take();
    const events = [...scenario.events].sort((a, b) => a.at - b.at);
    let step = 0;
    while (now < scenario.end) {
        const late = scenario.jitter[step++ % scenario.jitter.length];
        const next = Math.min(
            song.wakeBar() - START_BAR + late,
            events[0]?.at ?? Infinity,
            scenario.end,
        );
        now = Math.max(next, now);
        await song.advance(now + START_BAR);
        take();
        while (events.length > 0 && events[0].at <= now) {
            const { event } = events.shift()!;
            const trigger =
                'beat' in event && event.beat ? 'NextBeat' : 'NextBar';
            switch (event.kind) {
                case 'hold':
                case 'resume':
                    await player[event.kind](FILE, trigger);
                    break;
                case 'step':
                    await player.step(FILE, trigger);
                    break;
                case 'press': {
                    const press: SongMidiEvent = {
                        bar: reading.bar - event.delay,
                        channel: 1,
                        device: 'Big Pads',
                        kind: 'press',
                        number: event.note,
                        value: 100,
                    };
                    player.midi(press);
                    break;
                }
                case 'reload': {
                    const before = player.state();
                    const from = position();
                    expect(await player.start(FILE, script)).toBeNull();
                    await song.settle();
                    excused.push([from, nextWholeBar(position(), lead()) + 1]);
                    track();
                    if (before.held && before.time?.next === null) {
                        const after = player.state();
                        expect(after.held).toBe(true);
                        expect(after.cue?.line).toBe(before.cue?.line);
                    }
                    break;
                }
                case 'seek': {
                    const from = position();
                    const line =
                        FIRST_CUE_LINE + (event.cue % scenario.cues.length);
                    expect(await player.seek(FILE, script, line)).toBeNull();
                    await song.settle();
                    excused.push([from, nextWholeBar(position(), lead()) + 1]);
                    track();
                    break;
                }
                case 'cancel':
                    engine.entries = engine.entries.filter(
                        ({ start }) => start <= position() + 1e-9,
                    );
                    // The engine plays off the plan from the first cancel
                    // until the player submits again.
                    cancelledAt ??= position();
                    break;
                case 'tempo':
                    reading.barsPerMs = event.barsPerMs;
                    break;
                case 'signature':
                    reading.beatsPerBar = event.beatsPerBar;
                    break;
            }
            await song.settle();
            take();
        }
    }
    if (cancelledAt !== null) {
        excused.push([cancelledAt, Infinity]);
    }
    expect(problems).toEqual([]);
    const end = position();
    const skipped = (bar: number) =>
        excused.some(([from, to]) => bar >= from - 1e-6 && bar < to);
    expect(heldProblems(engine, windows, skipped, end)).toEqual([]);
    for (let bar = 0.002; bar < end - 1.2; bar += SAMPLE) {
        if (skipped(bar)) {
            continue;
        }
        const { plan } = windows.findLast(({ from }) => from <= bar)!;
        const expected = plays(plan, bar);
        if (expected === undefined) {
            continue;
        }
        expect(engine.at(bar), `bar ${bar.toFixed(3)}`).toBe(expected);
    }
    player.stopNow();
}

describe('holds, resumes, steps and Run from Cursor of a song the player plays', () => {
    it('keep the engine playing what the plan plays through the map, each run sent with the lead, and a held scene sounding on', async () => {
        await fc.assert(fc.asyncProperty(scenarioArb, play), {
            ...fuzzOptions(7),
            examples: [
                [
                    {
                        // A second Cancel Queued before the player submits again.
                        cues: [{ bars: 0.5, loop: false }],
                        end: 4,
                        events: [
                            {
                                at: 0,
                                event: { delay: 0, kind: 'press', note: 38 },
                            },
                            { at: 0, event: { kind: 'cancel' } },
                            {
                                at: 0.2520010000000004,
                                event: { kind: 'cancel' },
                            },
                        ],
                        fill: { bars: 1.5, on: 'nextBeat' },
                        forever: false,
                        jitter: [0],
                    },
                ],
            ],
        });
    });

    it('hold the cue that played up to a hold landing where the next cue starts', async () => {
        await fc.assert(fc.asyncProperty(boundaryArb, play), fuzzOptions(5));
    });
});
