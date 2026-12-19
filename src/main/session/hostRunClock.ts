import type { QueuedTrigger } from '@modular/core';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import type { SessionClockState } from '../../shared/sessionTypes';
import { barAtHostMs } from './clockSync';

const PLAY_START_LEAD_MS = 220;
const DEFAULT_PATCH_TEMPO = 120;
const DEFAULT_PATCH_NUMERATOR = 4;
const DEFAULT_PATCH_DENOMINATOR = 4;

/** Convert a wall-clock lead time in ms to bars at the given tempo and time signature. */
function msToBars(
    ms: number,
    tempo: number,
    numerator: number,
    denominator: number,
): number {
    const quartersPerBar =
        (Math.max(1, numerator) * 4) / Math.max(1, denominator);
    return (ms * tempo) / (60_000 * quartersPerBar);
}

/**
 * The clock after committing a run at `now` (from a clock already settled at
 * `now`) and the bar the run lands on. `tempoMeta` overrides the patch's own
 * tempo and time signature, which default to 120 BPM in 4/4. A run that
 * starts playback, or an immediate run that switches buffer, restarts the
 * transport; a quantized run holds the active rate until `atBar`.
 */
export function scheduleRunClock(
    clock: SessionClockState,
    now: number,
    trigger: QueuedTrigger,
    effectiveSource: string,
    tempoMeta:
        { tempo: number; numerator: number; denominator: number } | undefined,
    switchingBuffer: boolean,
): { clock: SessionClockState; atBar: number | undefined } {
    const parsedMeta = extractPatchTempoMeta(effectiveSource);
    const nextTempo =
        tempoMeta?.tempo ?? parsedMeta.tempo ?? DEFAULT_PATCH_TEMPO;
    const nextNum =
        tempoMeta?.numerator ?? parsedMeta.numerator ?? DEFAULT_PATCH_NUMERATOR;
    const nextDen =
        tempoMeta?.denominator ??
        parsedMeta.denominator ??
        DEFAULT_PATCH_DENOMINATOR;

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
                tempo: nextTempo,
            },
        };
    }
    let atBar: number | undefined;
    const currentBar = barAtHostMs(clock, now);
    const leadBars = msToBars(
        PLAY_START_LEAD_MS,
        clock.tempo,
        clock.numerator,
        clock.denominator,
    );
    if (trigger === 'NextBar') {
        atBar = Math.ceil(currentBar + leadBars);
    } else if (trigger === 'NextBeat') {
        const beatStep = 1 / Math.max(1, clock.numerator);
        atBar = Math.ceil((currentBar + leadBars) / beatStep) * beatStep;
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
                originBar: currentBar,
                originHostMs: now,
                playing: true,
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
            tempo: clock.tempo,
        },
    };
}
