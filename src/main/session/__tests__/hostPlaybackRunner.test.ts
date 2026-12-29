import { describe, expect, test, vi } from 'vitest';
import type { AssetManifestEntry } from '../../../shared/sessionTypes';
import { Moment } from '../changes/moments';
import { ComingRun } from '../comingRun';
import type { AssetBarrierResult } from '../hostAssetBarrier';
import {
    HostPlaybackRunner,
    type HostPlaybackRunnerDeps,
} from '../hostPlaybackRunner';

const SOURCE = "kick: $saw('c2')\n";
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
    getContent = () => SOURCE,
    hostPrepare = () => Promise.resolve(),
    manifest = [],
    resetSwitchLandingMs = () => null,
    validate = () => Promise.resolve(),
    withGuest = false,
}: {
    barrier?: () => Promise<AssetBarrierResult>;
    getContent?: () => string;
    hostPrepare?: () => Promise<void>;
    manifest?: AssetManifestEntry[];
    resetSwitchLandingMs?: () => number | null;
    validate?: () => Promise<void>;
    withGuest?: boolean;
} = {}) {
    let disposed = false;
    const discardPrepared = vi.fn();
    const finalizeRun = vi.fn(() => COMMAND);
    const onRunStarting = vi.fn();
    const assetBarrier = {
        cancel: vi.fn(() => true),
        isActive: vi.fn(() => false),
        prepare: vi.fn(barrier),
    };
    const deps = {
        assetBarrier,
        assetStore: { waitReady: () => Promise.resolve(manifest) },
        bridge: {
            discardPreparedSessionPatch: discardPrepared,
            onRunStarting,
            prepareSessionPatch: hostPrepare,
        },
        controlQueue: { drain: () => Promise.resolve() },
        docs: { getContent },
        files: { refreshWorkspace: () => Promise.resolve() },
        isDisposed: () => disposed,
        peerRegistry: {
            guests: new Map(withGuest ? [['guest', {}]] : []),
        },
        playback: {
            finalizeRun,
            expectRun: (path: string) => new ComingRun(path),
            forgetRun: () => {},
            getQueuedRuns: () => [],
            playingSource: () => null,
            resetSwitchLandingMs,
            validateRun: async () => {
                await validate();
                return [];
            },
        },
        slotClaims: {
            forgetMoment: () => {},
            momentOf: (_path: string, playing: string) =>
                new Moment(
                    { changes: [], followed: [], playing, taken: [] },
                    0,
                ),
            settleCommittedRun: vi.fn(),
        },
    } as unknown as HostPlaybackRunnerDeps;
    const runner = new HostPlaybackRunner(deps);
    const run = (senderId = 'host') =>
        runner.run('song.sl', 'NextBar', senderId);
    return {
        assetBarrier,
        discardPrepared,
        dispose: () => {
            disposed = true;
        },
        finalizeRun,
        onRunStarting,
        run,
        runner,
    };
}

describe('a session run', () => {
    test('settles to the command it committed', async () => {
        const { run } = makeRunner();
        await expect(run()).resolves.toBe(COMMAND);
    });

    test('is announced as it starts to be prepared', async () => {
        const validation = gate<void>();
        const { finalizeRun, onRunStarting, run } = makeRunner({
            validate: () => validation.promise,
        });
        const pending = run();
        await vi.waitFor(() => expect(onRunStarting).toHaveBeenCalledOnce());
        expect(onRunStarting.mock.calls[0][0]).toBe('song.sl');
        expect(finalizeRun).not.toHaveBeenCalled();
        validation.release();
        await expect(onRunStarting.mock.calls[0][1]).resolves.toBe(COMMAND);
        await pending;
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

    test('waits for one that another performer asked for first', async () => {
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
        const second = run('ben');
        const third = run('ben');
        await expect(second).resolves.toEqual(CANCELLED);
        expect(validations).toBe(1);
        firstValidation.release();
        await expect(Promise.all([first, third])).resolves.toEqual([
            COMMAND,
            COMMAND,
        ]);
        expect(finalizeRun).toHaveBeenCalledTimes(2);
    });

    test('runs after one that failed', async () => {
        const failure = gate<void>();
        let validations = 0;
        const { run } = makeRunner({
            validate: () =>
                ++validations === 1
                    ? failure.promise.then(() => {
                          throw new Error('not a patch');
                      })
                    : Promise.resolve(),
        });
        const first = run('ana');
        const second = run('ben');
        failure.release();
        await expect(first).rejects.toThrow('not a patch');
        await expect(second).resolves.toBe(COMMAND);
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

    test('that fails lets go of what guests prepare for one it superseded', async () => {
        let validations = 0;
        const { assetBarrier, discardPrepared, run } = makeRunner({
            barrier: () => new Promise(() => {}),
            validate: () =>
                ++validations === 1
                    ? Promise.resolve()
                    : Promise.reject(new Error('It does not run')),
            withGuest: true,
        });
        void run();
        await vi.waitFor(() =>
            expect(assetBarrier.prepare).toHaveBeenCalledOnce(),
        );
        assetBarrier.isActive.mockReturnValue(true);
        await expect(run()).rejects.toThrow('It does not run');
        expect(assetBarrier.cancel).toHaveBeenCalledOnce();
        expect(discardPrepared).toHaveBeenCalledOnce();
    });

    test('whose buffer is renamed or deleted while guests prepare tells its performer', async () => {
        const barrier = gate<AssetBarrierResult>();
        const held = vi.fn(() => barrier.promise);
        const { assetBarrier, finalizeRun, run, runner } = makeRunner({
            barrier: held,
            withGuest: true,
        });
        assetBarrier.isActive.mockReturnValue(true);
        assetBarrier.cancel.mockImplementation(() => {
            barrier.release({ ready: false });
            return true;
        });
        const pending = run();
        await vi.waitFor(() => expect(held).toHaveBeenCalled());

        runner.cancelRunOn('other.sl');
        expect(assetBarrier.cancel).not.toHaveBeenCalled();

        runner.cancelRunOn('song.sl');
        await expect(pending).rejects.toThrow('moved, renamed or deleted');
        expect(finalizeRun).not.toHaveBeenCalled();
    });

    test('plays the text as it was at the press when someone types while guests fetch its samples', async () => {
        const pressed = "kick: $sampler('/wavs/kick.wav', 5)\n";
        let text = pressed;
        const barrier = gate<AssetBarrierResult>();
        const validate = vi.fn(() => Promise.resolve());
        const { assetBarrier, finalizeRun, run } = makeRunner({
            barrier: () => barrier.promise,
            getContent: () => text,
            manifest: [
                {
                    kind: 'wav',
                    path: 'wavs/kick.wav',
                    sha256: 'a'.repeat(64),
                    size: 1000,
                },
            ],
            validate,
            withGuest: true,
        });
        const pending = run();
        await vi.waitFor(() => expect(assetBarrier.prepare).toHaveBeenCalled());
        text = `${pressed}bass: $sa`;
        barrier.release({ ready: true });

        await expect(pending).resolves.toBe(COMMAND);
        expect(assetBarrier.prepare).toHaveBeenCalledOnce();
        expect(validate).toHaveBeenCalledOnce();
        expect(finalizeRun).toHaveBeenCalledWith(
            expect.objectContaining({ source: pressed }),
            'NextBar',
            'host',
        );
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
