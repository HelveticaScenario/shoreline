import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { barAtHostMs } from '../clockSync';
import { HostPlaybackController } from '../hostPlayback';
import type { SessionHostBridge } from '../sessionTypesInternal';
import { runPlayback } from './playbackRun';

const PATCH_A = 'kick: $tr808.kick($`x ~ x ~`).track({ gain: 4 })';
const PATCH_B = 'kick: $tr808.kick($`x x ~ ~`).track({ gain: 4 })';
const PATCH_B_EDIT = 'kick: $tr808.kick($`x x x ~`).track({ gain: 4 })';
const A_META = { denominator: 4, numerator: 4, tempo: 120 };
const B_META = { denominator: 4, numerator: 3, tempo: 90 };

/** Host wall time at which patch A's transport sits at bar 0. */
const A_ORIGIN_MS = 1_000_220;
/** Bar 4 of patch A at 120 BPM 4/4, where the quantized switch to B lands. */
const SWITCH_MS = A_ORIGIN_MS + 8_000;

function controller(): HostPlaybackController {
    const bridge = {
        cacheRoot: '/tmp/test-cache',
        getCodeStyle: () => ({
            bracketSpacing: true,
            printWidth: 80,
            quote: "'",
            tabWidth: 4,
            trailingComma: true,
            useTabs: false,
        }),
        getHostWorkspaceRoot: () => '/tmp/ws',
        listWorkspaceTree: async () => [],
        onClockConfig: vi.fn(),
        onFileSaved: vi.fn(),
        onPlaybackCommand: vi.fn(),
        onStateChange: vi.fn(),
        onYjsUpdate: vi.fn(),
    } satisfies SessionHostBridge;
    return new HostPlaybackController(bridge, vi.fn());
}

function runAt(
    playback: HostPlaybackController,
    hostMs: number,
    path: string,
    source: string,
    meta: typeof A_META,
): SessionPlaybackCommand & { kind: 'run' } {
    vi.setSystemTime(hostMs);
    const command = runPlayback(
        playback,
        path,
        source,
        'NextBar',
        'host',
        meta,
    );
    if (command.kind !== 'run') {
        throw new Error('expected a run command');
    }
    return command;
}

/** A playing controller with a quantized switch from A to B pending at bar 4. */
function switchPending(): HostPlaybackController {
    const playback = controller();
    runAt(playback, A_ORIGIN_MS - 220, 'a.sl', PATCH_A, A_META);
    runAt(playback, A_ORIGIN_MS + 7_000, 'b.sl', PATCH_B, B_META);
    return playback;
}

function pendingResetOf(clock: SessionClockState) {
    return {
        nextOriginBar: clock.nextOriginBar,
        nextResetBar: clock.nextResetBar,
    };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('a peer joining around a reset buffer switch', () => {
    it('gets the last run at the bar it lands on in the clock it is sent', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = switchPending();

        vi.setSystemTime(A_ORIGIN_MS + 7_500);
        // Until the switch lands, a joiner plays A and waits for B with
        // everyone else.
        const before = playback.getJoinState();
        expect(
            before.lastPlayback?.kind === 'run' &&
                before.lastPlayback.bufferPath,
        ).toBe('a.sl');
        expect(
            before.pendingPlayback.map(
                (c) => c.kind === 'run' && [c.bufferPath, c.atBar],
            ),
        ).toEqual([['b.sl', 4]]);
        expect(pendingResetOf(before.clock)).toEqual({
            nextOriginBar: 4,
            nextResetBar: true,
        });

        // Once the switch lands, the clock counts B's bars from 0, so the
        // run that brought B in landed at bar 0 of that clock.
        const joinMs = SWITCH_MS + 500;
        vi.setSystemTime(joinMs);
        const after = playback.getJoinState();
        expect(after.clock.originHostMs).toBe(SWITCH_MS);
        expect(after.clock.originBar).toBe(0);
        expect(after.pendingPlayback).toEqual([]);
        const last = after.lastPlayback;
        if (last?.kind !== 'run' || last.atBar === undefined) {
            throw new Error('expected a quantized run');
        }
        expect(last.atBar).toBe(0);
        expect(last.atBar).toBeLessThanOrEqual(
            barAtHostMs(after.clock, joinMs),
        );
        expect(last.clock).toEqual(after.clock);
    });
});

describe('an edit to the incoming buffer committed before a reset switch lands', () => {
    it('lands with the switch and leaves the pending reset where it was', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = switchPending();

        const edit = runAt(
            playback,
            SWITCH_MS - 3_000,
            'b.sl',
            PATCH_B_EDIT,
            B_META,
        );
        expect(edit.atBar).toBe(4);
        expect(pendingResetOf(edit.clock)).toEqual({
            nextOriginBar: 4,
            nextResetBar: true,
        });
        expect(playback.resetSwitchLandingMs('b.sl', 'NextBar')).toBeNull();
    });

    it('waits for the switch when it is too close to land with it, then lands in the restarted bars', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = switchPending();

        vi.setSystemTime(SWITCH_MS - 100);
        expect(playback.resetSwitchLandingMs('b.sl', 'NextBar')).toBe(
            SWITCH_MS,
        );
        // A run of another buffer replaces the switch instead of waiting.
        expect(playback.resetSwitchLandingMs('c.sl', 'NextBar')).toBeNull();
        expect(playback.resetSwitchLandingMs('b.sl', 'Immediate')).toBeNull();

        const edit = runAt(playback, SWITCH_MS, 'b.sl', PATCH_B_EDIT, B_META);
        expect(edit.clock.originHostMs).toBe(SWITCH_MS);
        expect(edit.clock.originBar).toBe(0);
        expect(edit.clock.nextOriginBar).toBeUndefined();
        expect(edit.atBar).toBe(1);
    });
});
