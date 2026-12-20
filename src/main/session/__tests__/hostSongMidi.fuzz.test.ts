import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { afterAll, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SongMidiEvent } from '../../../shared/song/songMidi';
import { fuzzOptions } from '../../song/__tests__/fuzzRuns';
import { closeCompiler, settle } from '../../song/__tests__/songPlayerHarness';
import { SongTimeline } from '../../song/songTimeline';
import { handleSongControl } from '../hostSongRpc';
import { FILE, hostSongSim } from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

afterAll(closeCompiler);

const PEERS = ['host', 'ana', 'bo'];
/** The session bar the song's bar 0 is: it starts at the bar after 2.1. */
const START_BAR = 3;
/** The host's start lead, 220 ms, in bars at 120 BPM in 4/4. */
const LEAD = 0.11;
const BEATS_PER_BAR = 4;
/** How far the song's clock moves between its wakes at most: 100 ms. */
const TICK_BARS = 0.05;

const SCRIPT = `scope('bass');
midi.note(36).onPress(() => queue('drop', { on: 'nextBar' }));
midi.note(38).onPress(() => queue('fill', { on: 'nextBeat' }));
export async function arrange() {
    await cue('intro', { bars: 64 });
}
`;
const SCENES = {
    drop: "bass: $saw('g1')",
    fill: "bass: $saw('e1')",
    intro: "bass: $saw('a1')",
};

interface Press {
    peer: number;
    /** The session bar the peer's engine stamped. */
    bar: number;
    /** The session bar it reaches the host's song at. */
    arrival: number;
    on: 'nextBar' | 'nextBeat';
}

/**
 * Thousandths of a bar, half a thousandth off the grid, so no stamp or
 * arrival sits on a bar, a beat or the lead before one.
 */
const pressArbitrary: fc.Arbitrary<Press> = fc
    .record({
        latency: fc.integer({ max: 1500, min: 0 }),
        on: fc.constantFrom('nextBar' as const, 'nextBeat' as const),
        peer: fc.integer({ max: PEERS.length - 1, min: 0 }),
        stamp: fc.integer({ max: 10_999, min: START_BAR * 1000 }),
    })
    .map(({ latency, on, peer, stamp }) => {
        const bar = (stamp + 0.5) / 1000;
        return { arrival: bar + latency / 1000, bar, on, peer };
    });

/** The session bar a launch lands on: the first boundary after the press that the host can still reach when it arrives. */
function landsAt({ arrival, bar, on }: Press): number {
    if (on === 'nextBar') {
        return Math.max(Math.ceil(bar), Math.floor(arrival + LEAD) + 1);
    }
    return Math.max(
        Math.ceil(bar * BEATS_PER_BAR) / BEATS_PER_BAR,
        (Math.floor((arrival + LEAD) * BEATS_PER_BAR) + 1) / BEATS_PER_BAR,
    );
}

async function play(presses: Press[]): Promise<void> {
    const launches = vi.spyOn(SongTimeline.prototype, 'launch');
    /** Each launch's session bars as the host decided them. */
    const landed = () =>
        launches.mock.calls.map(([{ at, from }]) => ({
            at: at + START_BAR,
            from: from + START_BAR,
        }));
    const s = hostSongSim({
        guestPeerIds: PEERS.slice(1),
        initialSource: "bass: $saw('c2')",
        scenes: SCENES,
        schemas,
    });
    try {
        await s.start();
        await s.at(2.1);
        expect(await s.song.start(FILE, SCRIPT)).toBeNull();
        await s.at(2.2);
        expect(s.song.state().startBar).toBe(START_BAR);
        const arriving = presses.toSorted((a, b) => a.arrival - b.arrival);
        for (const press of arriving) {
            await s.at(press.arrival);
            const event: SongMidiEvent = {
                bar: press.bar,
                channel: 1,
                device: `${PEERS[press.peer]} pads`,
                kind: 'press',
                number: press.on === 'nextBar' ? 36 : 38,
                value: 100,
            };
            expect(
                await handleSongControl(s.song, { action: 'midi', event }),
            ).toEqual({ refusal: null });
            await settle();
        }
        const last = arriving.at(-1)!.arrival;
        const end = Math.max(...landed().map(({ at }) => at)) + 0.5;
        for (let bar = last; bar < end; bar += TICK_BARS) {
            await s.at(bar);
        }
        expect(landed()).toHaveLength(arriving.length);
        const newest = arriving.reduce((a, b) => (b.bar >= a.bar ? b : a));
        const playing = /\$saw\('([^']*)'\)/.exec(
            s.sim.committedSource() ?? '',
        )?.[1];
        expect(playing).toBe(newest.on === 'nextBar' ? 'g1' : 'e1');
        const decided = landed();
        arriving.forEach((press, i) => {
            expect(decided[i].from).toBeCloseTo(press.bar, 9);
            expect(decided[i].at, JSON.stringify(press)).toBeCloseTo(
                landsAt(press),
                9,
            );
        });
    } finally {
        launches.mockRestore();
        s.dispose();
    }
}

describe("three peers' presses driving the host's song", () => {
    it('each launch lands on the first boundary after its press that the host reaches when it arrives, and the newest press plays', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(pressArbitrary, { maxLength: 8, minLength: 1 }),
                play,
            ),
            fuzzOptions(20),
        );
    });
});
