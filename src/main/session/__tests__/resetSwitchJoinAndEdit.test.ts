import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { barAtHostMs } from '../clockSync';
import { HostPlaybackController } from '../hostPlayback';
import { runPlaybackValidated } from './playbackRun';
import { makeBridge } from './sessionPeerDocs';

const PATCH_A = 'kick: $tr808.kick($`x ~ x ~`).track({ gain: 4 })';
const PATCH_B =
    '$setTempo(90)\n$setTimeSignature(3, 4)\nkick: $tr808.kick($`x x ~ ~`).track({ gain: 4 })';
const PATCH_B_EDIT =
    '$setTempo(90)\n$setTimeSignature(3, 4)\nkick: $tr808.kick($`x x x ~`).track({ gain: 4 })';

/** Host wall time at which patch A's transport sits at bar 0. */
const A_ORIGIN_MS = 1_000_220;
/** Bar 4 of patch A at 120 BPM 4/4, where the quantized switch to B lands. */
const SWITCH_MS = A_ORIGIN_MS + 8_000;

function controller(): HostPlaybackController {
    return new HostPlaybackController(makeBridge(), vi.fn(), vi.fn());
}

async function runAt(
    playback: HostPlaybackController,
    hostMs: number,
    path: string,
    source: string,
): Promise<SessionPlaybackCommand & { kind: 'run' }> {
    vi.setSystemTime(hostMs);
    const command = await runPlaybackValidated(
        playback,
        path,
        source,
        'NextBar',
        'host',
    );
    if (command.kind !== 'run') {
        throw new Error('expected a run command');
    }
    return command;
}

/** A playing controller with a quantized switch from A to B pending at bar 4. */
async function switchPending(): Promise<HostPlaybackController> {
    const playback = controller();
    await runAt(playback, A_ORIGIN_MS - 220, 'a.sl', PATCH_A);
    await runAt(playback, A_ORIGIN_MS + 7_000, 'b.sl', PATCH_B);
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
    it('gets the last run at the bar it lands on in the clock it is sent', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = await switchPending();

        vi.setSystemTime(A_ORIGIN_MS + 7_500);
        const before = playback.getJoinState();
        expect(
            before.lastPlayback?.kind === 'run' && before.lastPlayback.atBar,
        ).toBe(4);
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
    it('lands with the switch and leaves the pending reset where it was', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = await switchPending();

        const edit = await runAt(
            playback,
            SWITCH_MS - 3_000,
            'b.sl',
            PATCH_B_EDIT,
        );
        expect(edit.atBar).toBe(4);
        expect(pendingResetOf(edit.clock)).toEqual({
            nextOriginBar: 4,
            nextResetBar: true,
        });
        expect(playback.resetSwitchLandingMs('b.sl', 'NextBar')).toBeNull();
    });

    it('waits for the switch when it is too close to land with it, then lands in the restarted bars', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const playback = await switchPending();

        vi.setSystemTime(SWITCH_MS - 100);
        expect(playback.resetSwitchLandingMs('b.sl', 'NextBar')).toBe(
            SWITCH_MS,
        );
        // A run of another buffer replaces the switch instead of waiting.
        expect(playback.resetSwitchLandingMs('c.sl', 'NextBar')).toBeNull();
        expect(playback.resetSwitchLandingMs('b.sl', 'Immediate')).toBeNull();

        const edit = await runAt(playback, SWITCH_MS, 'b.sl', PATCH_B_EDIT);
        expect(edit.clock.originHostMs).toBe(SWITCH_MS);
        expect(edit.clock.originBar).toBe(0);
        expect(edit.clock.nextOriginBar).toBeUndefined();
        expect(edit.atBar).toBe(1);
    });
});
