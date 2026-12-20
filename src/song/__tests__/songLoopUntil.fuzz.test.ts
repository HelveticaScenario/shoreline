import * as fc from 'fast-check';
import { afterAll, describe, expect, test } from 'vitest';
import { fuzzOptions } from '../../main/song/__tests__/fuzzRuns';
import { DECIDE_AHEAD, DECIDE_GRACE, type SongPress } from '../protocol';
import { closeCompiler, conduct, midiEvent } from './conductorHarness';

afterAll(closeCompiler);

const START = -0.5;

/** Whole beats in 4/4, as bars. */
const beatsArb = (min: number, max: number) =>
    fc.integer({ max, min }).map((beats) => beats / 4);

const scenarioArb = fc.record({
    intro: beatsArb(1, 24),
    /** Each pass's length, the loop cycling through them. */
    passes: fc.array(beatsArb(1, 24), { maxLength: 4, minLength: 1 }),
    /** The playhead's steps between ticks, in bars, some zero. */
    steps: fc.array(
        fc.oneof(
            beatsArb(0, 0),
            fc.double({ max: 1.5, min: 0.01, noNaN: true }),
        ),
        { maxLength: 80, minLength: 1 },
    ),
    /**
     * After which tick each event comes, whether it is the bound press, and
     * how long before that tick it was stamped, under the decision's grace.
     */
    events: fc.array(
        fc.record({
            after: fc.nat(),
            kind: fc.constantFrom(
                'press' as const,
                'release' as const,
                'other' as const,
            ),
            latency: fc.double({
                max: DECIDE_GRACE * 0.99,
                min: 0,
                noNaN: true,
            }),
        }),
        { maxLength: 4 },
    ),
});

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

const scriptOf = ({ intro, passes }: Scenario) => `
const lengths = [${passes.join(', ')}];
let pass = 0;
export async function arrange() {
    await cue('intro', { bars: ${intro} });
    await loopUntil(midi.note(36), async () => {
        await cue('pass', { bars: lengths[pass++ % lengths.length] });
    });
    await cue('after', { bars: 1 });
}
`;

/** The song bar each event is stamped with. */
const stampOf = (
    { after, latency }: Scenario['events'][number],
    ticks: number[],
) => ticks[after % ticks.length] - latency;

/**
 * The cues the one-bar decision model expects: each pass is decided a bar
 * before it would begin, once a tick reaches that bar plus the grace, and
 * the loop ends there when a press is stamped from the loop's first bar to
 * before that decision bar.
 */
function expected(scenario: Scenario, ticks: number[]): [string, number][] {
    const presses = scenario.events
        .filter(({ kind }) => kind === 'press')
        .map((event) => stampOf(event, ticks));
    const cues: [string, number][] = [['intro', 0]];
    let start = scenario.intro;
    for (let k = 0; ; k++) {
        const decision = start - DECIDE_AHEAD;
        if (!ticks.some((t) => t >= decision + DECIDE_GRACE)) {
            return cues;
        }
        if (presses.some((at) => at >= scenario.intro && at < decision)) {
            cues.push(['after', start]);
            return cues;
        }
        cues.push(['pass', start]);
        start += scenario.passes[k % scenario.passes.length];
    }
}

/**
 * Plays `scenario` tick by tick and returns the cues the playing run sent.
 * With `reloadAt`, a reload replaces the run at that tick: the new run
 * starts at its playhead with every press the song heard before, as Main
 * hands them over.
 */
function perform(scenario: Scenario, ticks: number[], reloadAt: number | null) {
    const script = scriptOf(scenario);
    let run = conduct(script, START);
    const heard: SongPress[] = [];
    const deliver = (tick: number) => {
        for (const event of scenario.events) {
            if (event.after % ticks.length !== tick) {
                continue;
            }
            const midi =
                event.kind === 'other'
                    ? midiEvent('press', 37)
                    : midiEvent(event.kind, 36);
            const position = stampOf(event, ticks);
            run.midi(midi, position);
            if (midi.kind === 'press') {
                heard.push({ event: midi, position, song: position });
            }
        }
    };
    deliver(0);
    for (let tick = 1; tick < ticks.length; tick++) {
        if (tick === reloadAt) {
            run = conduct(script, ticks[tick], 100, [...heard]);
        } else {
            run.clock(ticks[tick]);
        }
        deliver(tick);
    }
    expect(run.ofType('error')).toEqual([]);
    return run.cues().map(([ref, at]) => [ref, at]);
}

const ticksOf = (scenario: Scenario) => {
    const ticks = [START];
    for (const step of scenario.steps) {
        ticks.push(ticks.at(-1)! + step);
    }
    return ticks;
};

describe('loopUntil over a note', () => {
    test('leaves the loop at the pass the one-bar decision model says', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const ticks = ticksOf(scenario);
                expect(perform(scenario, ticks, null)).toEqual(
                    expected(scenario, ticks),
                );
            }),
            fuzzOptions(150),
        );
    });

    test('a reload at any tick leaves the loop where the song did', async () => {
        await fc.assert(
            fc.property(scenarioArb, fc.nat(), (scenario, reload) => {
                const ticks = ticksOf(scenario);
                const reloadAt = 1 + (reload % (ticks.length - 1 || 1));
                expect(perform(scenario, ticks, reloadAt)).toEqual(
                    expected(scenario, ticks),
                );
            }),
            fuzzOptions(100),
        );
    });
});
