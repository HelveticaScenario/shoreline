import { describe, expect, test, vi } from 'vitest';
import type { AssetBarrierResult } from '../hostAssetBarrier';
import {
    HostPlaybackRunner,
    type HostPlaybackRunnerDeps,
} from '../hostPlaybackRunner';

const COMMAND = { kind: 'run', seq: 1 };
const CANCELLED = { kind: 'cancelled' };

/** Resolves once `release` is called, so a test can act mid-run. */
function gate<T>() {
    let release!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
        release = resolve;
    });
    return { promise, release };
}

/**
 * A runner over stub collaborators, with one guest when `withGuest` is set so
 * runs hold the prepare barrier. `validate` and `barrier` stand in for the
 * candidate check and the guests' asset barrier.
 */
function makeRunner({
    barrier = () => Promise.resolve({ ready: true }),
    hostPrepare = () => Promise.resolve(),
    resetSwitchLandingMs = () => null,
    validate = () => Promise.resolve(),
    withGuest = false,
}: {
    barrier?: () => Promise<AssetBarrierResult>;
    hostPrepare?: () => Promise<void>;
    resetSwitchLandingMs?: () => number | null;
    validate?: () => Promise<void>;
    withGuest?: boolean;
} = {}) {
    let disposed = false;
    const finalizeRun = vi.fn(() => COMMAND);
    const assetBarrier = {
        cancel: vi.fn(() => true),
        isActive: () => false,
        prepare: barrier,
    };
    const deps = {
        assetBarrier,
        assetStore: { waitReady: () => Promise.resolve([]) },
        bridge: {
            discardPreparedSessionPatch: vi.fn(),
            prepareSessionPatch: hostPrepare,
        },
        controlQueue: { clearBuffer: vi.fn(), drain: () => Promise.resolve() },
        docs: { getContent: () => "kick: $saw('c2')\n" },
        files: { refreshWorkspace: () => Promise.resolve() },
        isDisposed: () => disposed,
        peerRegistry: {
            guests: new Map(withGuest ? [['guest', {}]] : []),
        },
        playback: {
            finalizeRun,
            forgetPrepared: vi.fn(),
            getCommittedSlotSources: () => null,
            getLastCommittedSlotIds: () => [],
            isPlayingBuffer: () => false,
            prepareRun: () => ({}),
            resetSwitchLandingMs,
            resolveMerge: () => ({ effectiveSource: "kick: $saw('c2')\n" }),
            validatePrepared: async () => {
                await validate();
                return { accessedAssets: [], runtimeErrors: undefined };
            },
        },
        slotClaims: {
            scopeRun: () => ({ excludedClaimIds: [], targetSlotIds: [] }),
            settleCommittedRun: vi.fn(),
        },
    } as unknown as HostPlaybackRunnerDeps;
    const runner = new HostPlaybackRunner(deps);
    const run = (senderId = 'host') =>
        runner.run('song.sl', 'NextBar', undefined, senderId);
    return {
        assetBarrier,
        dispose: () => {
            disposed = true;
        },
        finalizeRun,
        run,
        runner,
    };
}

describe('a session run', () => {
    test('settles to the command it committed', async () => {
        const { run } = makeRunner();
        await expect(run()).resolves.toBe(COMMAND);
    });

    test('superseded by a newer run settles as cancelled, and only the newer one commits', async () => {
        const firstValidation = gate<void>();
        let validations = 0;
        const { finalizeRun, run } = makeRunner({
            validate: () =>
                ++validations === 1
                    ? firstValidation.promise
                    : Promise.resolve(),
        });
        const first = run();
        await vi.waitFor(() => expect(validations).toBe(1));
        const second = run();
        firstValidation.release();
        await expect(first).resolves.toEqual(CANCELLED);
        await expect(second).resolves.toBe(COMMAND);
        expect(finalizeRun).toHaveBeenCalledOnce();
    });

    test('from another peer waits for the run in flight, and both commit in order', async () => {
        const firstValidation = gate<void>();
        let validations = 0;
        const { finalizeRun, run } = makeRunner({
            validate: () =>
                ++validations === 1
                    ? firstValidation.promise
                    : Promise.resolve(),
        });
        const first = run('ana');
        await vi.waitFor(() => expect(validations).toBe(1));
        const second = run('bo');
        await Promise.resolve();
        expect(validations).toBe(1);
        firstValidation.release();
        await expect(first).resolves.toBe(COMMAND);
        await expect(second).resolves.toBe(COMMAND);
        expect(
            (finalizeRun.mock.calls as unknown[][]).map((call) => call[2]),
        ).toEqual(['ana', 'bo']);
    });

    test('superseded while guests prepare unblocks its barrier for the newer run', async () => {
        const barrier = gate<AssetBarrierResult>();
        let barriers = 0;
        const { assetBarrier, finalizeRun, run } = makeRunner({
            barrier: () =>
                ++barriers === 1
                    ? barrier.promise
                    : Promise.resolve({ ready: true }),
            withGuest: true,
        });
        assetBarrier.isActive = () => barriers === 1;
        assetBarrier.cancel.mockImplementation(() => {
            barrier.release({ ready: false });
            return true;
        });
        const first = run();
        await vi.waitFor(() => expect(barriers).toBe(1));
        const second = run();
        await expect(first).resolves.toEqual(CANCELLED);
        await expect(second).resolves.toBe(COMMAND);
        expect(finalizeRun).toHaveBeenCalledOnce();
    });

    test('stopped while guests prepare settles as cancelled', async () => {
        const barrier = gate<AssetBarrierResult>();
        const held = vi.fn(() => barrier.promise);
        const { finalizeRun, run, runner } = makeRunner({
            barrier: held,
            withGuest: true,
        });
        const pending = run();
        await vi.waitFor(() => expect(held).toHaveBeenCalled());
        runner.cancelPending();
        barrier.release({ ready: false });
        await expect(pending).resolves.toEqual(CANCELLED);
        expect(finalizeRun).not.toHaveBeenCalled();
    });

    test('whose asset barrier is cancelled without a failure settles as cancelled', async () => {
        const { run } = makeRunner({
            barrier: () => Promise.resolve({ ready: false }),
            withGuest: true,
        });
        await expect(run()).resolves.toEqual(CANCELLED);
    });

    test('whose asset sync fails rejects with the failure', async () => {
        const { run } = makeRunner({
            barrier: () =>
                Promise.resolve({
                    error: 'Asset sync failed for Guest: disk full',
                    ready: false,
                }),
            withGuest: true,
        });
        await expect(run()).rejects.toThrow(
            'Asset sync failed for Guest: disk full',
        );
    });

    test('whose host prepare fails rejects with the failure', async () => {
        const { run } = makeRunner({
            hostPrepare: () => Promise.reject(new Error('decode failed')),
            withGuest: true,
        });
        await expect(run()).rejects.toThrow('decode failed');
    });

    test('whose prepare fails after a newer run superseded it settles as cancelled', async () => {
        const hostPrepare = gate<void>();
        let prepares = 0;
        const { run } = makeRunner({
            hostPrepare: () =>
                ++prepares === 1
                    ? hostPrepare.promise.then(() => {
                          throw new Error('aborted');
                      })
                    : Promise.resolve(),
            withGuest: true,
        });
        const first = run();
        await vi.waitFor(() => expect(prepares).toBe(1));
        const second = run();
        hostPrepare.release();
        await expect(first).resolves.toEqual(CANCELLED);
        await expect(second).resolves.toBe(COMMAND);
    });

    test('whose buffer is renamed or deleted while guests prepare settles as cancelled', async () => {
        const barrier = gate<AssetBarrierResult>();
        const held = vi.fn(() => barrier.promise);
        const { assetBarrier, finalizeRun, run, runner } = makeRunner({
            barrier: held,
            withGuest: true,
        });
        assetBarrier.isActive = () => true;
        assetBarrier.cancel.mockImplementation(() => {
            barrier.release({ ready: false });
            return true;
        });
        const pending = run();
        await vi.waitFor(() => expect(held).toHaveBeenCalled());

        runner.cancelRunOn('other.sl');
        expect(assetBarrier.cancel).not.toHaveBeenCalled();

        runner.cancelRunOn('song.sl');
        await expect(pending).resolves.toEqual(CANCELLED);
        expect(finalizeRun).not.toHaveBeenCalled();
    });

    test('whose barrier dropped a guest that could not prepare still commits', async () => {
        const { run } = makeRunner({
            barrier: () =>
                Promise.resolve({ ready: true, unpreparedPeers: ['Guest'] }),
            withGuest: true,
        });
        await expect(run()).resolves.toBe(COMMAND);
    });

    test('that cannot land with a pending reset switch commits once the switch lands', async () => {
        const landsAt = Date.now() + 20;
        const resetSwitchLandingMs = vi.fn(() =>
            Date.now() < landsAt ? landsAt : null,
        );
        const { finalizeRun, run } = makeRunner({ resetSwitchLandingMs });
        await expect(run()).resolves.toBe(COMMAND);
        expect(Date.now()).toBeGreaterThanOrEqual(landsAt);
        expect(finalizeRun).toHaveBeenCalledOnce();
    });

    test('superseded while it waits for a reset switch lets the newer run start at once', async () => {
        vi.useFakeTimers();
        try {
            const landsAt = Date.now() + 60_000;
            let waits = 0;
            const resetSwitchLandingMs = vi.fn(() => {
                waits += 1;
                return waits === 1 ? landsAt : null;
            });
            const { finalizeRun, run } = makeRunner({ resetSwitchLandingMs });
            const first = run('ana');
            await vi.waitFor(() => expect(waits).toBe(1));
            const second = run('ana');
            await expect(first).resolves.toEqual(CANCELLED);
            await expect(second).resolves.toBe(COMMAND);
            expect(finalizeRun).toHaveBeenCalledOnce();
            expect(Date.now()).toBeLessThan(landsAt);
        } finally {
            vi.useRealTimers();
        }
    });

    test('outlived by its session settles as cancelled', async () => {
        const validation = gate<void>();
        const { dispose, run } = makeRunner({
            validate: () => validation.promise,
        });
        const pending = run();
        dispose();
        validation.release();
        await expect(pending).resolves.toEqual(CANCELLED);
    });
});
