import type { QueuedTrigger } from '@modular/core';
import { extractPatchTempoMeta, type TempoMeta } from '../../shared/sessionAst';
import type { SessionClockState } from '../../shared/sessionTypes';
import { barAtHostMs, barsPerMsOf, hostMsAtBar } from './clockSync';

/** How long before the bar it lands on a quantized run must be committed. */
export const PLAY_START_LEAD_MS = 220;
const DEFAULT_PATCH_TEMPO = 120;
const DEFAULT_PATCH_NUMERATOR = 4;
const DEFAULT_PATCH_DENOMINATOR = 4;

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

function sameRate(a: TempoMeta, b: TempoMeta): boolean {
    return (
        a.tempo === b.tempo &&
        a.numerator === b.numerator &&
        a.denominator === b.denominator
    );
}

/** The rate `clock` runs at once its pending transition, if any, lands. */
function latestScheduledRate(clock: SessionClockState): TempoMeta {
    return {
        denominator: clock.nextDenominator ?? clock.denominator,
        numerator: clock.nextNumerator ?? clock.numerator,
        tempo: clock.nextTempo ?? clock.tempo,
    };
}

/** `clock` playing, without any pending transition. */
function activeSegment(clock: SessionClockState): SessionClockState {
    return {
        denominator: clock.denominator,
        numerator: clock.numerator,
        originBar: clock.originBar,
        originHostMs: clock.originHostMs,
        playing: true,
        restartEpoch: clock.restartEpoch,
        tempo: clock.tempo,
    };
}

/**
 * The clock after committing a run at `now` (from a clock already settled at
 * `now`) and the bar the run lands on. `tempoMeta` overrides the patch's own
 * tempo and time signature, which default to 120 BPM in 4/4. A run that
 * starts playback, or an immediate run that switches buffer, restarts the
 * transport. A quantized run of the buffer a pending reset switch brings in
 * lands with that switch, keeping its bar; one that cannot waits for it
 * first (`resetSwitchToAwait`). Otherwise a run moves the clock only when its
 * rate differs from the latest scheduled one, and then no earlier than
 * `latestUnlandedAtBar`, the bar the last run still waiting lands on, which
 * the engine holds its whole update for; a run that keeps the rate leaves a
 * pending transition where it is and lands no earlier than it. A quantized
 * run lands no earlier than `atBarFloor` either, the bar a song's cue is for.
 */
export function scheduleRunClock(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    effectiveSource: string,
    tempoMeta: TempoMeta | undefined,
    switchingBuffer: boolean,
    latestUnlandedAtBar?: number,
    atBarFloor?: number,
): { clock: SessionClockState; atBar: number | undefined } {
    const parsedMeta = extractPatchTempoMeta(effectiveSource);
    const next: TempoMeta = {
        denominator:
            tempoMeta?.denominator ??
            parsedMeta.denominator ??
            DEFAULT_PATCH_DENOMINATOR,
        numerator:
            tempoMeta?.numerator ??
            parsedMeta.numerator ??
            DEFAULT_PATCH_NUMERATOR,
        tempo: tempoMeta?.tempo ?? parsedMeta.tempo ?? DEFAULT_PATCH_TEMPO,
    };

    const pendingResetSwitch = clock.playing && clock.nextResetBar === true;
    const needsTransportReset = switchingBuffer || pendingResetSwitch;

    if (!clock.playing || (needsTransportReset && trigger === 'Immediate')) {
        return {
            atBar: 0,
            clock: {
                ...next,
                originBar: 0,
                originHostMs: now + PLAY_START_LEAD_MS,
                playing: true,
                restartEpoch: (clock.restartEpoch ?? 0) + 1,
            },
        };
    }
    let atBar =
        trigger === 'Immediate'
            ? undefined
            : Math.max(
                  quantizedLanding(clock, now, trigger),
                  atBarFloor ?? -Infinity,
              );
    if (needsTransportReset) {
        // Quantized buffer switch: hold the active rate and restart the
        // transport at bar 0 atomically at `atBar`.
        if (
            atBar !== undefined &&
            pendingResetSwitch &&
            !switchingBuffer &&
            clock.nextOriginBar !== undefined
        ) {
            atBar = Math.max(atBar, clock.nextOriginBar);
        }
        return {
            atBar,
            clock: {
                ...activeSegment(clock),
                nextDenominator: next.denominator,
                nextNumerator: next.numerator,
                nextOriginBar: atBar,
                nextResetBar: true,
                nextTempo: next.tempo,
            },
        };
    }
    if (sameRate(next, latestScheduledRate(clock))) {
        // A pending transition is a whole update still waiting, which every
        // run until it lands replaces on the engine, carrying its rate; so
        // the run lands with the transition, never before it.
        const transitionBar = clock.nextOriginBar;
        if (transitionBar !== undefined) {
            atBar = Math.max(atBar ?? transitionBar, transitionBar);
        }
        return { atBar, clock: { ...clock } };
    }
    if (latestUnlandedAtBar !== undefined) {
        atBar = Math.max(atBar ?? latestUnlandedAtBar, latestUnlandedAtBar);
    }
    if (atBar === undefined) {
        return {
            atBar,
            clock: {
                ...activeSegment(clock),
                ...next,
                originBar: barAtHostMs(clock, now),
                originHostMs: now,
            },
        };
    }
    // Hold the active rate until `atBar` so neither audio nor the transport
    // display jumps early.
    if (sameRate(next, clock)) {
        return { atBar, clock: activeSegment(clock) };
    }
    return {
        atBar,
        clock: {
            ...activeSegment(clock),
            nextDenominator: next.denominator,
            nextNumerator: next.numerator,
            nextOriginBar: atBar,
            nextTempo: next.tempo,
        },
    };
}
