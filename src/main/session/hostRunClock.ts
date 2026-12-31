import type { QueuedTrigger } from '@modular/core';
import type { SessionClockState } from '../../shared/sessionTypes';
import { barAtHostMs, barsPerMsOf } from './clockSync';
import type { PatchTransport } from './sessionTypesInternal';

/** How long every peer has to hear of something before it happens. */
export const PLAY_START_LEAD_MS = 220;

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

/** A committed run that waits for its bar in every engine. */
export interface WaitingRun {
    atBar: number;
    /** The host time `atBar` comes. */
    landsMs: number;
}

/**
 * How long after its bar a run counts as waiting: an engine whose clock runs
 * slightly behind the host's still holds it.
 */
const LANDING_MARGIN_MS = 50;
/** Bars this close are the same bar, whatever rounding made of them. */
const SAME_BAR = 1e-6;

/**
 * The host time a quantized run waits for before it commits, or null when it
 * can commit at `now` (`clock` settled at `now`). An engine holds one waiting
 * run and drops it for a newer one, which plays its edits too. So a run that
 * cannot land with `waiting` commits only once that has landed, or it would
 * take the edits of `waiting` to a later bar. A run of another buffer replaces
 * `waiting` instead.
 */
export function landingToAwait(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    waiting: WaitingRun | null,
    switchingBuffer: boolean,
): number | null {
    if (
        trigger === 'Immediate' ||
        switchingBuffer ||
        !clock.playing ||
        waiting === null
    ) {
        return null;
    }
    const landedMs = waiting.landsMs + LANDING_MARGIN_MS;
    const landsWithIt =
        now < waiting.landsMs &&
        quantizedLanding(clock, now, trigger) <= waiting.atBar + SAME_BAR;
    return landsWithIt || now >= landedMs ? null : landedMs;
}

/**
 * `clock`, settled at `now`, with its active segment at `tempo` from then on, from
 * the same place in the bar. A pending change keeps its bar and its tempo.
 */
export function retimeActive(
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
        tempo,
    };
}

/**
 * `clock`, settled at `now`, at `tempo` from then on. The bar carries on from
 * where it is, and a pending change keeps its bar and takes the tempo too. While
 * another patch plays until that change, only the change takes it.
 */
export function retimeClock(
    clock: SessionClockState,
    now: number,
    tempo: number,
): SessionClockState {
    if (clock.nextResetBar) {
        return { ...clock, nextTempo: tempo };
    }
    return {
        ...retimeActive(clock, now, tempo),
        ...(clock.nextTempo === undefined ? {} : { nextTempo: tempo }),
    };
}

/**
 * The clock after committing a run at `now` (from a clock already settled at
 * `now`) and the bar the run lands on. A run that starts playback, or an
 * immediate run that switches buffer, restarts the transport; a quantized run
 * holds the active rate until `atBar`. It never lands before `waiting`, a run
 * of the same buffer whose edits it plays too; one that cannot land with it
 * waits for it first (`landingToAwait`).
 */
export function scheduleRunClock(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    transport: PatchTransport,
    switchingBuffer: boolean,
    waiting: WaitingRun | null,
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
        !switchingBuffer &&
        waiting !== null &&
        now < waiting.landsMs &&
        atBar <= waiting.atBar + SAME_BAR
    ) {
        atBar = waiting.atBar;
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
