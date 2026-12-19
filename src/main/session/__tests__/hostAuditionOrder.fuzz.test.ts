import type { QueuedTrigger } from '@modular/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RunPlay } from '../../../shared/auditionTypes';
import type { SessionPlaybackRunResult } from '../../../shared/sessionTypes';
import { HostPlaybackController } from '../hostPlayback';
import {
    HostPlaybackRunner,
    type HostPlaybackRunnerDeps,
} from '../hostPlaybackRunner';
import { makeBridge } from './sessionPeerDocs';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 200);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const FILE = 'song.sl';
const SENDERS = ['host', 'ana', 'bo'];
const NAMES: Record<string, string> = { ana: 'Ana', bo: 'Bo', host: 'Hal' };
const TRIGGERS: QueuedTrigger[] = ['Immediate', 'NextBeat', 'NextBar'];

const BUFFERS = [
    "bass: $saw('c2')\nlead: $sine('e4')",
    "bass: $saw('d2')\nlead: $sine('e4')\ndrums: $tr808.kick($`x ~ x ~`)",
    "lead: $sine('a4')",
];
const NODES: Record<string, string> = {
    intro: "bass: $saw('g1')\npad: $tri('c3')",
    drop: "drums: $tr808.kick($`x x x x`)\nbass: $saw('c1')",
    outro: "pad: $tri('e3')",
};
const NODE_IDS = Object.keys(NODES);

type Play =
    { kind: 'buffer' } | { kind: 'return' } | { kind: 'node'; id: string };

/** A run request: who sends it, what it plays, how long its validation takes and how long the next request waits, in microtask ticks. */
interface Request {
    sender: number;
    play: Play;
    trigger: QueuedTrigger;
    prepareTicks: number;
    gapTicks: number;
}

/** A burst of requests over one buffer text, after which the engine may stop. */
interface Round {
    buffer: number;
    requests: Request[];
    stopAfter: boolean;
}

const playArbitrary: fc.Arbitrary<Play> = fc.oneof(
    fc.constant({ kind: 'buffer' } as const),
    fc.constant({ kind: 'return' } as const),
    fc.constantFrom(...NODE_IDS).map((id) => ({ id, kind: 'node' }) as const),
);

const roundArbitrary: fc.Arbitrary<Round> = fc.record({
    buffer: fc.integer({ max: BUFFERS.length - 1, min: 0 }),
    requests: fc.array(
        fc.record({
            gapTicks: fc.integer({ max: 8, min: 0 }),
            play: playArbitrary,
            prepareTicks: fc.integer({ max: 8, min: 0 }),
            sender: fc.integer({ max: SENDERS.length - 1, min: 0 }),
            trigger: fc.constantFrom(...TRIGGERS),
        }),
        { maxLength: 8, minLength: 1 },
    ),
    stopAfter: fc.boolean(),
});

async function ticks(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

/**
 * The real runner and playback controller over one buffer whose text the
 * test sets, a history holding `NODES`, and claims that never scope a run.
 */
function hostFor(prepareTicks: () => number) {
    let buffer = BUFFERS[0];
    const playback = new HostPlaybackController(
        makeBridge({
            validatePlaybackCandidate: async () => {
                await ticks(prepareTicks());
                return new Map();
            },
        }),
        () => {},
    );
    const deps = {
        assetBarrier: { cancel: () => false, isActive: () => false },
        assetStore: {},
        bridge: makeBridge({
            history: {
                source: async (path: string, id: string) =>
                    path === FILE ? (NODES[id] ?? null) : null,
                view: async () => null,
            },
        }),
        controlQueue: { clearBuffer: () => {}, drain: () => Promise.resolve() },
        docs: { getContent: () => buffer },
        files: {},
        isDisposed: () => false,
        peerName: (id: string) => NAMES[id],
        peerRegistry: { guests: new Map() },
        playback,
        slotClaims: {
            broadcastClaims: () => {},
            scopeRun: () => ({}),
            settleCommittedRun: () => {},
            syncCommitted: () => false,
        },
    } as unknown as HostPlaybackRunnerDeps;
    return {
        playback,
        runner: new HostPlaybackRunner(deps),
        setBuffer: (text: string) => {
            buffer = text;
        },
    };
}

const runPlayOf = (play: Play): RunPlay | undefined =>
    play.kind === 'node'
        ? { kind: 'node', label: `${play.id} label`, nodeId: play.id }
        : play.kind === 'return'
          ? { kind: 'return' }
          : undefined;

async function runRounds(rounds: readonly Round[]): Promise<void> {
    const all = rounds.flatMap((r) => r.requests);
    let validating = 0;
    const { playback, runner, setBuffer } = hostFor(
        () => all[validating++ % all.length].prepareTicks,
    );
    /** The model's baseline: what Back plays, null with none. */
    let baseline: string | null = null;
    for (const round of rounds) {
        const buffer = BUFFERS[round.buffer];
        setBuffer(buffer);
        const results: Promise<SessionPlaybackRunResult>[] = [];
        for (const request of round.requests) {
            results.push(
                runner.run(
                    FILE,
                    request.trigger,
                    undefined,
                    SENDERS[request.sender],
                    runPlayOf(request.play),
                ),
            );
            await ticks(request.gapTicks);
        }
        const settled = await Promise.all(results);
        for (const [index, result] of settled.entries()) {
            const { play, sender } = round.requests[index];
            if (result.kind === 'cancelled') {
                expect(
                    round.requests
                        .slice(index + 1)
                        .some((r) => r.sender === sender),
                    `run ${index} cancelled with no newer run of its sender`,
                ).toBe(true);
                continue;
            }
            expect(result.kind).toBe('run');
            if (result.kind !== 'run') {
                continue;
            }
            if (play.kind === 'node') {
                expect(result.source).toBe(NODES[play.id]);
                expect(result.audition).toEqual({
                    by: NAMES[SENDERS[sender]],
                    label: `${play.id} label`,
                    nodeId: play.id,
                });
                continue;
            }
            expect(result.audition).toBeUndefined();
            if (play.kind === 'return' && baseline !== null) {
                expect(result.source, 'Back plays the baseline').toBe(baseline);
            } else {
                expect(result.source).toBe(buffer);
                baseline = buffer;
            }
        }
        expect(playback.returnSource(FILE), 'the baseline').toBe(baseline);
        if (round.stopAfter) {
            runner.cancelPending();
            playback.stop('host');
            baseline = null;
        }
    }
}

describe('auditions, Backs and buffer runs from several senders', () => {
    it('each commit the source and mark of a model, over its baseline', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(roundArbitrary, { maxLength: 4, minLength: 1 }),
                runRounds,
            ),
            { numRuns: NUM_RUNS, path: PATH, seed: SEED },
        );
    });
});
