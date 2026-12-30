import type { QueuedTrigger } from '@modular/core';
import type { SessionClockState } from '../../shared/sessionTypes';
import { barAtHostMs, barsPerMsOf, hostMsAtBar } from './clockSync';
import type { PatchTransport } from './sessionTypesInternal';

const PLAY_START_LEAD_MS = 220;

/**
 * The bar a quantized run committed at `now` lands on, in the bars of
 * `clock`'s active segment: the first bar or beat boundary at least the
 * start lead away.
 */
function quantizedLanding(
    clock: SessionClockState,
    now: number,
    trigger: 'NextBar' | 'NextBeat',
): number {
    const leadBars =
        PLAY_START_LEAD_MS *
        barsPerMsOf(clock.tempo, clock.numerator, clock.denominator);
    const earliest = barAtHostMs(clock, now) + leadBars;
    if (trigger === 'NextBar') {
        return Math.ceil(earliest);
    }
    const beatStep = 1 / Math.max(1, clock.numerator);
    return Math.ceil(earliest / beatStep) * beatStep;
}

/**
 * When a quantized run of the buffer a pending transport-resetting switch
 * brings in (`clock` settled at `now`) cannot land with that switch, the host
 * time the switch lands at, which the run waits for so it lands in the
 * restarted transport's bars. Null for any other run.
 */
export function resetSwitchToAwait(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    switchingBuffer: boolean,
): number | null {
    if (
        trigger === 'Immediate' ||
        switchingBuffer ||
        !clock.playing ||
        clock.nextResetBar !== true ||
        clock.nextOriginBar === undefined
    ) {
        return null;
    }
    return quantizedLanding(clock, now, trigger) > clock.nextOriginBar
        ? hostMsAtBar(clock, clock.nextOriginBar)
        : null;
}

/**
 * `clock`, settled at `now`, at `tempo` from then on. The bar carries on from
 * where it is, and a pending change keeps its bar and takes the tempo too.
 */
export function retimeClock(
    clock: SessionClockState,
    now: number,
    tempo: number,
): SessionClockState {
    // Playback still on its way starts at the time it was given.
    const isUnderWay = clock.playing && now > clock.originHostMs;
    return {
        ...clock,
        ...(isUnderWay
            ? { originBar: barAtHostMs(clock, now), originHostMs: now }
            : {}),
        ...(clock.nextTempo === undefined ? {} : { nextTempo: tempo }),
        tempo,
    };
}

/**
 * The clock after committing a run at `now` (from a clock already settled at
 * `now`) and the bar the run lands on. A run that
 * starts playback, or an immediate run that switches buffer, restarts the
 * transport; a quantized run holds the active rate until `atBar`. A
 * quantized run of the buffer a pending reset switch brings in lands with
 * that switch, keeping its bar; one that cannot waits for it first
 * (`resetSwitchToAwait`).
 */
export function scheduleRunClock(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    transport: PatchTransport,
    switchingBuffer: boolean,
): { clock: SessionClockState; atBar: number | undefined } {
    const {
        denominator: nextDen,
        numerator: nextNum,
        tempo: nextTempo,
    } = transport;

    const pendingResetSwitch = clock.playing && clock.nextResetBar === true;
    const needsTransportReset = switchingBuffer || pendingResetSwitch;

    if (!clock.playing || (needsTransportReset && trigger === 'Immediate')) {
        return {
            atBar: 0,
            clock: {
                denominator: nextDen,
                numerator: nextNum,
                originBar: 0,
                originHostMs: now + PLAY_START_LEAD_MS,
                playing: true,
                restartEpoch: (clock.restartEpoch ?? 0) + 1,
                tempo: nextTempo,
            },
        };
    }
    let atBar =
        trigger === 'Immediate'
            ? undefined
            : quantizedLanding(clock, now, trigger);
    if (
        atBar !== undefined &&
        pendingResetSwitch &&
        !switchingBuffer &&
        clock.nextOriginBar !== undefined
    ) {
        atBar = Math.max(atBar, clock.nextOriginBar);
    }
    const rateChanged =
        nextTempo !== clock.tempo ||
        nextNum !== clock.numerator ||
        nextDen !== clock.denominator;
    if (atBar !== undefined) {
        // Quantized update: hold the active tempo/time-signature until
        // `atBar` so neither audio nor transport display jumps early.
        // When switching to a different patch buffer, also restart the
        // transport bar at 0 atomically at `atBar`.
        const scheduleTransition = rateChanged || needsTransportReset;
        return {
            atBar,
            clock: {
                denominator: clock.denominator,
                ...(scheduleTransition
                    ? {
                          nextDenominator: nextDen,
                          nextNumerator: nextNum,
                          nextOriginBar: atBar,
                          ...(needsTransportReset
                              ? { nextResetBar: true }
                              : {}),
                          nextTempo,
                      }
                    : {}),
                numerator: clock.numerator,
                originBar: clock.originBar,
                originHostMs: clock.originHostMs,
                playing: true,
                restartEpoch: clock.restartEpoch,
                tempo: clock.tempo,
            },
        };
    }
    if (rateChanged) {
        return {
            atBar,
            clock: {
                denominator: nextDen,
                numerator: nextNum,
                originBar: barAtHostMs(clock, now),
                originHostMs: now,
                playing: true,
                restartEpoch: clock.restartEpoch,
                tempo: nextTempo,
            },
        };
    }
    // Immediate update at the active rate clears any superseded
    // pending transition from an earlier queued update.
    return {
        atBar,
        clock: {
            denominator: clock.denominator,
            numerator: clock.numerator,
            originBar: clock.originBar,
            originHostMs: clock.originHostMs,
            playing: true,
            restartEpoch: clock.restartEpoch,
            tempo: clock.tempo,
        },
    };
}
