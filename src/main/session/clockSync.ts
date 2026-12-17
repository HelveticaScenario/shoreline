import type { SessionClockConfig } from '@modular/core';
import type { SessionClockState } from '../../shared/sessionTypes';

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

/** Convert a Host-anchored `SessionClockState` to local wall-clock `SessionClockConfig`. */
export function toLocalClockConfig(
    clock: SessionClockState,
    offsetMs: number,
): SessionClockConfig {
    return {
        denominator: clock.denominator,
        numerator: clock.numerator,
        originBar: clock.originBar,
        originMs: clock.originHostMs - offsetMs,
        tempo: clock.tempo,
    };
}

/** Compute the current bar position on `clock` at `hostNowMs`. */
export function barAtHostMs(
    clock: SessionClockState,
    hostNowMs: number,
): number {
    const quartersPerBar =
        (Math.max(1, clock.numerator) * 4) / Math.max(1, clock.denominator);
    const barsPerMs = clock.tempo / 60_000 / quartersPerBar;
    return clock.originBar + (hostNowMs - clock.originHostMs) * barsPerMs;
}
