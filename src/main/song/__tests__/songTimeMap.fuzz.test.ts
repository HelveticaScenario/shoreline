import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { MIN_LEAD, nextBeat, nextWholeBar } from '../songGrid';
import { SongPlan, type ArrangedCue } from '../songPlan';
import { SongTimeMap, type Control } from '../songTimeMap';
import { fuzzOptions } from './fuzzRuns';

/** Bars the walk covers. */
const HORIZON = 40;

const pressArb = fc.record({
    /** Beats since the press before, and the fraction of a beat past that. */
    gap: fc.integer({ max: 10, min: 0 }),
    fraction: fc.double({ max: 0.95, min: 0.05, noNaN: true }),
    kind: fc.constantFrom('hold' as const, 'resume' as const, 'step' as const),
    /** Whether it lands on the next beat rather than the next bar. */
    beat: fc.boolean(),
    /** How many beats past where the arrangement stands a step lands. */
    jump: fc.integer({ max: 12, min: 0 }),
});

const scenarioArb = fc.record({
    beatsPerBar: fc.constantFrom(2, 3, 4, 6),
    presses: fc.array(pressArb, { maxLength: 12 }),
    /** Each cue's length, in beats. */
    cues: fc.array(fc.integer({ max: 9, min: 1 }), {
        maxLength: 30,
        minLength: 1,
    }),
});

type Scenario = typeof scenarioArb extends fc.Arbitrary<infer T> ? T : never;

/** A press at song bar `now`, asking for a breakpoint at beat `beat`. */
interface Press {
    now: number;
    beat: number;
    kind: 'hold' | 'resume' | 'step';
    jump: number;
}

/** Where the arrangement stands at a beat, in beats. */
interface Stand {
    value: number;
    rate: 0 | 1;
    holds: 'before' | 'at' | undefined;
}

function pressesOf({ beatsPerBar, presses }: Scenario): Press[] {
    let beats = 0;
    return presses.map(({ beat, fraction, gap, jump, kind }) => {
        beats += gap;
        const now = (beats + fraction) / beatsPerBar;
        beats += 1;
        const at = beat
            ? nextBeat(now, beatsPerBar, MIN_LEAD)
            : nextWholeBar(now, MIN_LEAD);
        return { beat: Math.round(at * beatsPerBar), jump, kind, now };
    });
}

/**
 * The reference: the arrangement walked beat by beat in whole beats, each
 * press replacing the one still waiting and applying on its beat.
 */
function walk(
    scenario: Scenario,
    presses: readonly Press[],
): Map<number, Stand> {
    const { beatsPerBar } = scenario;
    const stands = new Map<number, Stand>();
    let stand: Stand = { holds: undefined, rate: 1, value: -beatsPerBar };
    let pending: (Press & { value?: number }) | null = null;
    let next = 0;
    for (let k = -beatsPerBar; k <= HORIZON * beatsPerBar; k++) {
        if (k > -beatsPerBar) {
            stand = { ...stand, value: stand.value + stand.rate };
        }
        if (pending?.beat === k) {
            const { kind, value } = pending;
            stand =
                kind === 'resume'
                    ? { holds: undefined, rate: 1, value: stand.value }
                    : kind === 'hold'
                      ? stand.rate === 0
                          ? stand
                          : { holds: 'before', rate: 0, value: stand.value }
                      : { holds: 'at', rate: 0, value: value! };
            pending = null;
        }
        stands.set(k, stand);
        while (
            next < presses.length &&
            presses[next].now < (k + 1) / beatsPerBar
        ) {
            const press = presses[next++];
            // A step lands `jump` beats past where the arrangement stands at
            // its beat, the control that waits included, and never short of
            // where it stands without it.
            const alone: number = stand.value + stand.rate * (press.beat - k);
            let waiting = alone;
            if (pending && pending.beat <= press.beat) {
                const at = stand.value + stand.rate * (pending.beat - k);
                waiting =
                    pending.kind === 'resume'
                        ? at + (press.beat - pending.beat)
                        : pending.kind === 'hold'
                          ? at
                          : pending.value!;
            }
            pending = {
                ...press,
                value: Math.max(alone, waiting + press.jump),
            };
        }
    }
    return stands;
}

/**
 * Applies `presses` to a fresh map, as the player's controls do, noting
 * the control each asked for.
 */
function mapOf(
    beatsPerBar: number,
    presses: readonly Press[],
    controls: Control[] = [],
): SongTimeMap {
    const map = new SongTimeMap();
    for (const press of presses) {
        const song = press.beat / beatsPerBar;
        const control: Control =
            press.kind === 'resume'
                ? { rate: 1, song }
                : press.kind === 'hold'
                  ? { holds: 'before', rate: 0, song }
                  : {
                        arranged: map.arranged(song) + press.jump / beatsPerBar,
                        holds: 'at',
                        rate: 0,
                        song,
                    };
        controls.push(control);
        map.control(press.now, control);
    }
    return map;
}

/** The first beat the walk reaches `beat` at, `short` of a `'before'` hold's beat. */
function firstReach(
    stands: Map<number, Stand>,
    beat: number,
    short: boolean,
): number | null {
    for (const [k, { holds, rate, value }] of stands) {
        const reached =
            short && rate === 0 && holds === 'before'
                ? beat < value
                : beat <= value;
        if (reached) {
            return k;
        }
    }
    return null;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

describe('the arrangement clock', () => {
    test('maps song bars as a beat-by-beat walk does, placing cues where it reaches them', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { beatsPerBar } = scenario;
                const presses = pressesOf(scenario);
                const stands = walk(scenario, presses);
                const map = mapOf(beatsPerBar, presses);
                let last = -Infinity;
                for (const [k, stand] of stands) {
                    const standing = map.standing(k / beatsPerBar);
                    expect([k, standing.arranged * beatsPerBar]).toEqual([
                        k,
                        expect.closeTo(stand.value, 6),
                    ]);
                    expect(standing.held).toBe(stand.rate === 0);
                    expect(standing.before).toBe(
                        stand.rate === 0 && stand.holds === 'before',
                    );
                    const between = map.arranged((k + 0.5) / beatsPerBar);
                    expect(between * beatsPerBar).toBeCloseTo(
                        stand.value + stand.rate * 0.5,
                        6,
                    );
                    expect(standing.arranged).toBeGreaterThanOrEqual(last);
                    expect(between).toBeGreaterThanOrEqual(standing.arranged);
                    last = between;
                }
                const top = [...stands.values()].at(-1)!.value;
                for (let beat = -beatsPerBar; beat <= top + 2; beat++) {
                    for (const short of [false, true]) {
                        const expected = firstReach(stands, beat, short);
                        const bar = beat / beatsPerBar;
                        const got = short ? map.placed(bar) : map.reach(bar);
                        if (expected === null) {
                            expect(got === null || got > HORIZON).toBe(true);
                        } else {
                            expect(got).not.toBeNull();
                            expect(got! * beatsPerBar).toBeCloseTo(expected, 6);
                        }
                    }
                }
            }),
            fuzzOptions(300),
        );
    });

    test('a control replaces the one still waiting, as pressing only the last does', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { beatsPerBar } = scenario;
                const presses = pressesOf(scenario);
                const controls: Control[] = [];
                const map = mapOf(beatsPerBar, presses, controls);
                const lasts = new SongTimeMap();
                for (const [i, press] of presses.entries()) {
                    const next = presses[i + 1];
                    if (!next || next.now >= press.beat / beatsPerBar) {
                        lasts.control(press.now, controls[i]);
                    }
                }
                expect(map.breakpoints).toEqual(lasts.breakpoints);
            }),
            fuzzOptions(300),
        );
    });

    test('the plan plays the cue the walk stands on, changing where the walk changes', async () => {
        await fc.assert(
            fc.property(scenarioArb, (scenario) => {
                const { beatsPerBar } = scenario;
                const presses = pressesOf(scenario);
                const stands = walk(scenario, presses);
                const plan = new SongPlan(mapOf(beatsPerBar, presses));
                const starts: number[] = [];
                let beats = 0;
                for (const [index, length] of scenario.cues.entries()) {
                    starts.push(beats);
                    const cue: ArrangedCue = {
                        at: beats / beatsPerBar,
                        bars: length / beatsPerBar,
                        index,
                        line: index + 1,
                        ref: `c${index}`,
                    };
                    plan.cues.push(cue);
                    beats += length;
                }
                plan.finished = true;
                const expectedAt = ({ holds, rate, value }: Stand) =>
                    starts.findLastIndex((start) =>
                        rate === 0 && holds === 'before'
                            ? start < value
                            : start <= value,
                    );
                const changes: [number, number][] = [];
                let before = -2;
                for (const [k, stand] of stands) {
                    const index = expectedAt(stand);
                    const playing = plan.at(k / beatsPerBar);
                    expect([k, playing?.item.index ?? -1]).toEqual([k, index]);
                    if (index !== before && index >= 0) {
                        changes.push([k, index]);
                        // The cue starts where the walk first reaches its bar.
                        const cue = plan.cues[index];
                        expect(plan.startOf(cue) * beatsPerBar).toBeCloseTo(
                            k,
                            6,
                        );
                    }
                    before = index;
                }
                const segments = plan
                    .after(-Infinity)
                    .filter(({ start }) => start <= HORIZON)
                    .map(({ item, start }) => [
                        Math.round(start * beatsPerBar),
                        item.index,
                    ]);
                expect(segments).toEqual(changes);
            }),
            fuzzOptions(200),
        );
    });

    test('the conductor playhead never moves back, and stands as far as names the next cue and decides the next pass', () => {
        const map = new SongTimeMap();
        expect(map.playhead(1.5, -Infinity)).toBe(1.5);
        map.control(1.5, { holds: 'before', rate: 0, song: 4 });
        // Held from bar 4, the playhead stands at 3.25 once it gets there,
        // three quarters of a bar short of the hold, where a pass is decided.
        expect(map.playhead(1.6, 1.5)).toBe(1.6);
        expect(map.playhead(2.5, 1.6)).toBe(2.5);
        expect(map.playhead(3.6, 2.5)).toBe(3.25);
        expect(map.playhead(3.6, 3.25)).toBe(3.25);
        map.control(3.7, {
            arranged: 8,
            holds: 'at',
            rate: 0,
            song: 4,
        });
        // A Step names the cue it lands on two bars early, and decides it
        // when it starts a pass.
        expect(map.playhead(3.7, 3.25)).toBe(7.25);
        expect(map.playheadReaches(6)).toBe(2);
        expect(map.playheadReaches(7.25)).toBe(3.25);
        expect(map.playheadReaches(7.5)).toBeNull();
        expect(near(map.arranged(100), 8)).toBe(true);
        expect(map.open).toBe(true);
    });

    test('a carried map follows its own controls', () => {
        const map = new SongTimeMap();
        const carried = map.carry();
        carried.control(1.5, { holds: 'before', rate: 0, song: 2 });
        expect(map.breakpoints).toHaveLength(1);
        expect(carried.arranged(10)).toBe(2);
        expect(carried.placed(2)).toBeNull();
        expect(carried.reach(2)).toBe(2);
    });
});
