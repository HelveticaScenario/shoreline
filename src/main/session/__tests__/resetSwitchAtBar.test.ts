import type { SessionClockConfig } from '@modular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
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

/**
 * Every config the bridge receives, interleaved with every command it
 * applies, in call order.
 */
function recordingBridge(): {
    bridge: SessionHostBridge;
    calls: Array<
        | { kind: 'clock'; config: SessionClockConfig | null }
        | { kind: 'command'; command: SessionPlaybackCommand }
    >;
} {
    const calls: ReturnType<typeof recordingBridge>['calls'] = [];
    return {
        bridge: {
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
            onClockConfig: (config) => calls.push({ config, kind: 'clock' }),
            onFileSaved: vi.fn(),
            onPlaybackCommand: (command) =>
                calls.push({ command, kind: 'command' }),
            onStateChange: vi.fn(),
            onYjsUpdate: vi.fn(),
        },
        calls,
    };
}

function runAt(
    playback: HostPlaybackController,
    hostMs: number,
    path: string,
    source: string,
    meta: typeof A_META,
): SessionPlaybackCommand {
    vi.setSystemTime(hostMs);
    return runPlayback(playback, path, source, 'NextBar', 'host', meta);
}

afterEach(() => {
    vi.useRealTimers();
});

/*
 * The Rust half of this sequence is
 * `queued_update_after_reset_switch_lands_on_its_reset_relative_bar` in
 * `crates/modular/src/session_clock_switch_tests.rs`, which installs the
 * configs and `atBar` pinned here.
 */
describe('a quantized update queued right after a reset buffer switch', () => {
    it('ships its atBar in the coordinates of the settled config installed just before it', () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const { bridge, calls } = recordingBridge();
        const playback = new HostPlaybackController(bridge, vi.fn());

        runAt(playback, A_ORIGIN_MS - 220, 'a.sl', PATCH_A, A_META);
        const toB = runAt(
            playback,
            A_ORIGIN_MS + 7_000,
            'b.sl',
            PATCH_B,
            B_META,
        );
        expect(toB.kind === 'run' && toB.atBar).toBe(4);
        expect(calls.at(-2)).toEqual({
            config: {
                denominator: 4,
                nextDenominator: 4,
                nextNumerator: 3,
                nextOriginBar: 4,
                nextResetBar: true,
                nextTempo: 90,
                numerator: 4,
                originBar: 0,
                originMs: A_ORIGIN_MS,
                restartEpoch: 1,
                tempo: 120,
            },
            kind: 'clock',
        });

        calls.length = 0;
        const edit = runAt(
            playback,
            SWITCH_MS + 100,
            'b.sl',
            PATCH_B_EDIT,
            B_META,
        );
        if (edit.kind !== 'run') {
            throw new Error('expected a run command');
        }

        // The engine installs the clock before it queues the update.
        expect(calls.map((c) => c.kind)).toEqual(['clock', 'command']);
        expect(calls[0]).toEqual({
            config: {
                denominator: 4,
                numerator: 3,
                originBar: 0,
                originMs: SWITCH_MS,
                restartEpoch: 1,
                tempo: 90,
            },
            kind: 'clock',
        });
        // 100 ms into B's first 2000 ms bar, plus the 220 ms lead: bar 1.
        expect(edit.atBar).toBe(1);
        expect(barAtHostMs(edit.clock, SWITCH_MS + 2_000)).toBe(edit.atBar);
        // A late joiner's clock counts bars the same way.
        expect(barAtHostMs(playback.getClock(), SWITCH_MS + 2_000)).toBe(
            edit.atBar,
        );
    });
});
