import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { SessionPlaybackRunResult } from '../../../shared/sessionTypes';
import {
    HostPlaybackRunner,
    type HostPlaybackRunnerDeps,
} from '../hostPlaybackRunner';

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 300);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

const SENDERS = ['host', 'ana', 'bo'];

/** A run request: who sends it, how long its prepare takes and how long the next request waits, in microtask ticks. */
interface Request {
    sender: number;
    prepareTicks: number;
    gapTicks: number;
}

const requestArbitrary: fc.Arbitrary<Request> = fc.record({
    gapTicks: fc.integer({ max: 12, min: 0 }),
    prepareTicks: fc.integer({ max: 12, min: 0 }),
    sender: fc.integer({ max: SENDERS.length - 1, min: 0 }),
});

async function ticks(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
        await Promise.resolve();
    }
}

type Event = { kind: 'request' | 'commit'; index: number };

/**
 * A runner over stubs whose validation takes each request's prepare time;
 * the request index rides in the tempo, so the commit names its request.
 */
function runnerFor(requests: readonly Request[], log: Event[]) {
    let validating = 0;
    const deps = {
        assetBarrier: { cancel: () => false, isActive: () => false },
        assetStore: {},
        bridge: { discardPreparedSessionPatch: () => {} },
        controlQueue: { clearBuffer: () => {}, drain: () => Promise.resolve() },
        docs: { getContent: () => "kick: $saw('c2')\n" },
        files: {},
        isDisposed: () => false,
        peerRegistry: { guests: new Map() },
        playback: {
            finalizeRun: (
                _path: string,
                _trigger: string,
                senderId: string,
                tempoMeta: { tempo: number },
            ) => {
                log.push({ index: tempoMeta.tempo, kind: 'commit' });
                return { kind: 'run', senderId, seq: tempoMeta.tempo };
            },
            forgetPrepared: () => {},
            getCommittedSlotSources: () => null,
            getLastCommittedSlotIds: () => [],
            isPlayingBuffer: () => true,
            prepareRun: () => ({}),
            resetSwitchLandingMs: () => null,
            resolveMerge: () => ({ effectiveSource: '' }),
            validatePrepared: async () => {
                await ticks(
                    requests[validating++ % requests.length].prepareTicks,
                );
                return { accessedAssets: [], runtimeErrors: undefined };
            },
        },
        slotClaims: {
            scopeRun: () => ({ excludedClaimIds: [], targetSlotIds: [] }),
            settleCommittedRun: () => {},
        },
    } as unknown as HostPlaybackRunnerDeps;
    return new HostPlaybackRunner(deps);
}

async function runRequests(requests: readonly Request[]): Promise<void> {
    const log: Event[] = [];
    const runner = runnerFor(requests, log);
    const results: Promise<SessionPlaybackRunResult>[] = [];
    for (const [index, request] of requests.entries()) {
        log.push({ index, kind: 'request' });
        results.push(
            runner.run(
                'song.sl',
                'NextBar',
                { denominator: 4, numerator: 4, tempo: index },
                SENDERS[request.sender],
            ),
        );
        await ticks(request.gapTicks);
    }
    const settled = await Promise.all(results);

    const commits = log.filter((e) => e.kind === 'commit').map((e) => e.index);
    expect(commits, 'commits keep request order').toEqual(
        [...commits].sort((a, b) => a - b),
    );
    const at = (kind: Event['kind'], index: number) =>
        log.findIndex((e) => e.kind === kind && e.index === index);
    for (const [index, result] of settled.entries()) {
        const sender = requests[index].sender;
        const laterOwn = requests
            .map((r, j) => ({ j, sender: r.sender }))
            .filter((r) => r.j > index && r.sender === sender);
        if (result.kind === 'cancelled') {
            expect(
                laterOwn.length,
                `run ${index} cancelled with no newer run of its sender`,
            ).toBeGreaterThan(0);
            expect(commits).not.toContain(index);
        } else {
            expect(result.kind).toBe('run');
            const committedAt = at('commit', index);
            for (const { j } of laterOwn) {
                expect(
                    at('request', j),
                    `run ${index} committed after its sender's run ${j} superseded it`,
                ).toBeGreaterThan(committedAt);
            }
        }
    }
    for (let sender = 0; sender < SENDERS.length; sender++) {
        const last = requests.findLastIndex((r) => r.sender === sender);
        if (last !== -1) {
            expect(settled[last].kind, `last run of ${SENDERS[sender]}`).toBe(
                'run',
            );
        }
    }
}

describe('session runs from several senders', () => {
    it('each commit unless their own sender supersedes them, in request order', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(requestArbitrary, { maxLength: 12, minLength: 1 }),
                runRequests,
            ),
            { numRuns: NUM_RUNS, path: PATH, seed: SEED },
        );
    });
});
