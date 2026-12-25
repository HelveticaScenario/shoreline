import type { SessionClockConfig } from '@modular/core';
import type {
    RemoteCursorState,
    SessionClockState,
} from '../../shared/sessionTypes';
import { normalizeRelativePath } from './hostWorkspaceFs';

export function defaultClock(): SessionClockState {
    return {
        denominator: 4,
        numerator: 4,
        originBar: 0,
        originHostMs: Date.now(),
        playing: false,
        tempo: 120,
    };
}

export function sanitizeDisplayName(raw: string, fallback: string): string {
    return raw.trim().slice(0, 48) || fallback;
}

export function sanitizeCursor(
    cursor: RemoteCursorState | null,
): RemoteCursorState | null {
    if (!cursor) {
        return null;
    }
    try {
        return {
            ...cursor,
            filePath: normalizeRelativePath(cursor.filePath),
        };
    } catch {
        return null;
    }
}

interface ClockSample {
    rttMs: number;
    offsetMs: number;
}

const MAX_SAMPLES = 8;

/**
 * NTP-style filtered clock offset estimator (`hostNow ≈ localNow + offsetMs`).
 * Keeps a sliding window of recent ping/pong samples and averages the lowest-RTT
 * half so queuing jitter does not skew bar alignment. Rejects negative RTT
 * samples (OS backward wall-clock steps) and resets on sudden large offset steps.
 */
export class ClockSyncFilter {
    private readonly samples: ClockSample[] = [];
    private currentOffsetMs = 0;

    recordSample(
        clientSendMs: number,
        hostRecvMs: number,
        clientRecvMs: number,
        monotonicRttMs?: number,
    ): number {
        const wallRttMs = clientRecvMs - clientSendMs;
        if (!Number.isFinite(wallRttMs) || wallRttMs < 0) {
            // Reject OS backward wall-clock steps during the round-trip.
            return this.currentOffsetMs;
        }
        const rttMs = monotonicRttMs !== undefined ? monotonicRttMs : wallRttMs;
        if (!Number.isFinite(rttMs) || rttMs < 0) {
            return this.currentOffsetMs;
        }
        if (
            monotonicRttMs !== undefined &&
            Math.abs(wallRttMs - monotonicRttMs) > 50
        ) {
            // Wall clock stepped mid-ping; midpoint is unreliable for this sample.
            return this.currentOffsetMs;
        }
        const midpoint = (clientSendMs + clientRecvMs) / 2;
        const offsetMs = hostRecvMs - midpoint;
        if (!Number.isFinite(offsetMs)) {
            return this.currentOffsetMs;
        }
        if (
            this.samples.length > 0 &&
            Math.abs(offsetMs - this.currentOffsetMs) > 2_000 &&
            rttMs < 500
        ) {
            // Wall clock stepped abruptly on a clean low-RTT sample: reset stale history.
            this.samples.length = 0;
        }
        this.samples.push({ offsetMs, rttMs });
        if (this.samples.length > MAX_SAMPLES) {
            this.samples.shift();
        }
        const sorted = [...this.samples].sort((a, b) => a.rttMs - b.rttMs);
        const keep = sorted.slice(0, Math.max(1, Math.ceil(sorted.length / 2)));
        const avg = keep.reduce((acc, s) => acc + s.offsetMs, 0) / keep.length;
        this.currentOffsetMs = avg;
        return avg;
    }

    get offsetMs(): number {
        return this.currentOffsetMs;
    }

    reset(): void {
        this.samples.length = 0;
        this.currentOffsetMs = 0;
    }
}

/** Bars per millisecond at `tempo` quarter notes per minute in `numerator`/`denominator`. */
export function barsPerMsOf(
    tempo: number,
    numerator: number,
    denominator: number,
): number {
    const quartersPerBar =
        (Math.max(1, numerator) * 4) / Math.max(1, denominator);
    return tempo / 60_000 / quartersPerBar;
}

/**
 * The host wall time at which `clock`'s active segment reaches `bar`, before
 * any pending change takes over.
 */
export function hostMsAtBar(clock: SessionClockState, bar: number): number {
    return (
        clock.originHostMs +
        (bar - clock.originBar) /
            barsPerMsOf(clock.tempo, clock.numerator, clock.denominator)
    );
}

function pendingChangeOf(clock: SessionClockState): {
    changeMs: number;
    nextOriginBar: number;
    nextTempo: number;
    nextNumerator: number;
    nextDenominator: number;
    nextResetBar: boolean;
} | null {
    const {
        nextOriginBar,
        nextTempo,
        nextNumerator,
        nextDenominator,
        nextResetBar,
    } = clock;
    if (
        nextOriginBar === undefined ||
        nextTempo === undefined ||
        nextNumerator === undefined ||
        nextDenominator === undefined
    ) {
        return null;
    }
    if (
        !Number.isFinite(nextOriginBar) ||
        nextOriginBar < clock.originBar ||
        !Number.isFinite(nextTempo) ||
        nextTempo < 1 ||
        nextTempo > 999 ||
        nextNumerator < 1 ||
        nextDenominator < 1
    ) {
        return null;
    }
    const oldBarsPerMs = barsPerMsOf(
        clock.tempo,
        clock.numerator,
        clock.denominator,
    );
    if (!Number.isFinite(oldBarsPerMs) || oldBarsPerMs <= 0) {
        return null;
    }
    const changeMs = hostMsAtBar(clock, nextOriginBar);
    if (!Number.isFinite(changeMs)) {
        return null;
    }
    return {
        changeMs,
        nextDenominator,
        nextNumerator,
        nextOriginBar,
        nextResetBar: nextResetBar === true,
        nextTempo,
    };
}

/** Convert a Host-anchored `SessionClockState` to local wall-clock `SessionClockConfig`. */
export function toLocalClockConfig(
    clock: SessionClockState,
    offsetMs: number,
): SessionClockConfig {
    const pending = pendingChangeOf(clock);
    return {
        denominator: clock.denominator,
        ...(pending
            ? {
                  nextDenominator: pending.nextDenominator,
                  nextNumerator: pending.nextNumerator,
                  nextOriginBar: pending.nextOriginBar,
                  ...(pending.nextResetBar ? { nextResetBar: true } : {}),
                  nextTempo: pending.nextTempo,
              }
            : {}),
        numerator: clock.numerator,
        originBar: clock.originBar,
        originMs: clock.originHostMs - offsetMs,
        restartEpoch: clock.restartEpoch,
        tempo: clock.tempo,
    };
}

/**
 * Promote an already-elapsed deferred tempo/time-signature change into the
 * primary segment so subsequent clock calculations and late joiners see a
 * clean active anchor.
 */
export function settleClockAtHostMs(
    clock: SessionClockState,
    hostNowMs: number,
): SessionClockState {
    const pending = pendingChangeOf(clock);
    if (!pending) {
        if (
            clock.nextOriginBar !== undefined ||
            clock.nextTempo !== undefined ||
            clock.nextNumerator !== undefined ||
            clock.nextDenominator !== undefined ||
            clock.nextResetBar !== undefined
        ) {
            return {
                denominator: clock.denominator,
                numerator: clock.numerator,
                originBar: clock.originBar,
                originHostMs: clock.originHostMs,
                playing: clock.playing,
                restartEpoch: clock.restartEpoch,
                tempo: clock.tempo,
            };
        }
        return clock;
    }
    if (hostNowMs >= pending.changeMs) {
        return {
            denominator: pending.nextDenominator,
            numerator: pending.nextNumerator,
            originBar: pending.nextResetBar ? 0 : pending.nextOriginBar,
            originHostMs: pending.changeMs,
            playing: clock.playing,
            restartEpoch: clock.restartEpoch,
            tempo: pending.nextTempo,
        };
    }
    return clock;
}

/** Compute the current bar position on `clock` at `hostNowMs`, honoring any pending change. */
export function barAtHostMs(
    clock: SessionClockState,
    hostNowMs: number,
): number {
    const pending = pendingChangeOf(clock);
    if (pending && hostNowMs >= pending.changeMs) {
        const nextBarsPerMs = barsPerMsOf(
            pending.nextTempo,
            pending.nextNumerator,
            pending.nextDenominator,
        );
        return (
            (pending.nextResetBar ? 0 : pending.nextOriginBar) +
            (hostNowMs - pending.changeMs) * nextBarsPerMs
        );
    }
    const barsPerMs = barsPerMsOf(
        clock.tempo,
        clock.numerator,
        clock.denominator,
    );
    return clock.originBar + (hostNowMs - clock.originHostMs) * barsPerMs;
}
