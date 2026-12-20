import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import { songLines } from '../../../shared/song/songLines';
import { SONG_PEER_ID, type SongControl } from '../../../shared/song/songTypes';
import { fuzzOptions } from '../../song/__tests__/fuzzRuns';
import { closeCompiler, settle } from '../../song/__tests__/songPlayerHarness';
import type { ConnectedGuest } from '../hostPeers';
import { handleSongControl, respondSongControl } from '../hostSongRpc';
import { ControlMessageSchema } from '../protocolSchemas';
import {
    FILE,
    hostSongSim,
    SONG_SCRIPT,
    type HostSongSim,
} from './hostSongSim';

const schemas = schemasJson as unknown as ModuleSchema[];

afterAll(closeCompiler);

const PEERS = ['host', 'ana', 'bo'];
const NOTES = ['a1', 'b1', 'c3', 'd3'];
/** An arrangement that never ends, so a Step always has a cue to land on. */
const SCRIPT = `scope('bass');
export async function arrange() {
    while (true) {
${NOTES.map((note) => `        await cue('${note}', { bars: 2 });`).join('\n')}
    }
}
`;
/** The line of the script's first cue; each cue has a line of its own. */
const FIRST_CUE_LINE = 4;
const SCENES = Object.fromEntries(
    NOTES.map((note) => [note, `bass: $saw('${note}')`]),
);

type RunCommand = Extract<SessionPlaybackCommand, { kind: 'run' }>;

const controlArb = fc.record({
    action: fc.constantFrom(
        'hold' as const,
        'resume' as const,
        'step' as const,
    ),
    peer: fc.integer({ max: PEERS.length - 1, min: 0 }),
    trigger: fc.constantFrom('NextBar' as const, 'NextBeat' as const),
    /** How long the control takes to reach the host. */
    latencyMs: fc.integer({ max: 3, min: 0 }),
});

/**
 * Bursts of controls the peers send at once, each burst a while after the
 * one before, or a peer's Run from Cursor on the `seek`th cue's line alone.
 */
const burstsArb = fc.array(
    fc.oneof(
        {
            arbitrary: fc.record({
                afterBars: fc.double({ max: 3, min: 0.05, noNaN: true }),
                controls: fc.array(controlArb, { maxLength: 4, minLength: 1 }),
            }),
            weight: 3,
        },
        {
            arbitrary: fc.record({
                afterBars: fc.double({ max: 3, min: 0.05, noNaN: true }),
                peer: fc.integer({ max: PEERS.length - 1, min: 0 }),
                seek: fc.integer({ max: NOTES.length - 1, min: 0 }),
            }),
            weight: 1,
        },
    ),
    { maxLength: 5, minLength: 1 },
);

type Bursts = typeof burstsArb extends fc.Arbitrary<infer T> ? T : never;

/**
 * How each peer's controls reach the host's song: the host's directly, a
 * guest's through its RPC responder.
 */
function senders(
    song: Parameters<typeof handleSongControl>[0],
): ((control: SongControl) => Promise<unknown>)[] {
    const guests = PEERS.slice(1).map(() => {
        let respond: ((params: unknown) => Promise<unknown>) | null = null;
        respondSongControl(
            {
                channels: {
                    rpc: {
                        respond: (
                            _method: string,
                            fn: (params: unknown) => Promise<unknown>,
                        ) => (respond = fn),
                    },
                },
            } as unknown as ConnectedGuest,
            (control) => handleSongControl(song, control),
        );
        return (control: SongControl) => respond!(control);
    });
    return [(control) => handleSongControl(song, control), ...guests];
}

const songRuns = (s: HostSongSim) =>
    s.sim.broadcasts.filter(
        (c): c is RunCommand => c.kind === 'run' && c.senderId === SONG_PEER_ID,
    ).length;

async function play(bursts: Bursts): Promise<void> {
    const s = hostSongSim({
        guestPeerIds: PEERS.slice(1),
        initialSource: "bass: $saw('c2')",
        scenes: SCENES,
        schemas,
    });
    try {
        s.sim.host.docs.ensureDoc(SONG_SCRIPT, SCRIPT);
        await s.start();
        let bar = 2.1;
        await s.at(bar);
        expect(await s.song.start(FILE, SCRIPT)).toBeNull();
        await s.at((bar += 0.1));
        const send = senders(s.song);
        /** Moves the session to `to`, waking the song every half bar on the way as the clock does. */
        const walk = async (to: number) => {
            while (bar < to) {
                await s.at((bar = Math.min(to, bar + 0.5)));
            }
        };
        /** The holds, resumes and steps in the order the host took them. */
        const taken: SongControl[] = [];
        /** The line of the last Run from Cursor, while no control came after it. */
        let sought: number | null = null;
        for (const burst of bursts) {
            await walk(bar + burst.afterBars);
            if ('seek' in burst) {
                sought = FIRST_CUE_LINE + burst.seek;
                const control: SongControl = {
                    action: 'seek',
                    line: sought,
                    lines: songLines(SCRIPT),
                    path: FILE,
                };
                expect(await send[burst.peer](control)).toEqual({
                    refusal: null,
                });
                await settle();
                continue;
            }
            sought = null;
            await Promise.all(
                burst.controls.map(
                    ({ action, latencyMs, peer, trigger }) =>
                        new Promise<void>((resolve) =>
                            setTimeout(() => {
                                const control: SongControl = {
                                    action,
                                    path: FILE,
                                    trigger,
                                };
                                taken.push(control);
                                void send[peer](control).then(() => resolve());
                            }, latencyMs),
                        ),
                ),
            );
            await settle();
        }
        // Past the bar every control applies from.
        await walk(bar + 2.5);
        const last = taken.at(-1)?.action ?? 'resume';
        const state = s.song.state();
        // Run from Cursor keeps the song held or not, as it was.
        expect(state.held, `after ${last}`).toBe(last !== 'resume');
        if (state.held && sought !== null) {
            expect(state.cue?.line).toBe(sought);
        }
        // Every peer and every joiner sees the host's state.
        expect(s.states.at(-1)).toEqual(state);
        const welcome = ControlMessageSchema.parse({
            assignedColor: '#fff',
            assignedPeerId: 'ana',
            clock: s.sim.joinState().clock,
            fileTree: [],
            hostId: 'host',
            hostName: 'Hal',
            lastPlayback: null,
            manifest: [],
            peers: [],
            song: state,
            t0: 0,
            t1: 0,
            type: 'welcome',
        });
        expect(welcome.type === 'welcome' && welcome.song).toEqual(state);
        if (state.held) {
            // Nothing waits, so what every peer plays is the held cue.
            expect(state.next).toBeNull();
            expect(s.sim.committedSource()).toContain(
                `$saw('${state.cue?.label}')`,
            );
            const runs = songRuns(s);
            await walk(bar + 6);
            expect(s.song.state().cue).toEqual(state.cue);
            expect(songRuns(s)).toBe(runs);
        }
    } finally {
        s.dispose();
    }
}

describe("three peers' holds, resumes, steps and Runs from Cursor", () => {
    it('end in the state the last control the host took asks for, which every peer sees', async () => {
        await fc.assert(fc.asyncProperty(burstsArb, play), fuzzOptions(15));
    });
});
