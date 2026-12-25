import type { SessionClockState } from '../../shared/sessionTypes';
import { ClockSyncFilter, toLocalClockConfig } from './clockSync';
import type { SessionChannels } from './protocol';

const CLOCK_PING_INTERVAL_MS = 2_500;

/**
 * Guest-side wall-clock synchronization against the Host.
 * Runs an initial ping burst after admission followed by periodic pings,
 * feeding RTT-filtered samples into `ClockSyncFilter`.
 */
export class GuestClockSync {
    private readonly filter = new ClockSyncFilter();
    private lastReportedOffsetMs = 0;
    private pingTimer: ReturnType<typeof setInterval> | null = null;
    private readonly burstPingTimers = new Set<ReturnType<typeof setTimeout>>();
    private readonly pingPerfStart = new Map<number, number>();
    private helloPerfStart = 0;
    private pingSeq = 0;

    get offsetMs(): number {
        return this.filter.offsetMs;
    }

    get roundedOffsetMs(): number {
        return Math.round(this.filter.offsetMs);
    }

    markHelloSent(): void {
        this.helloPerfStart = performance.now();
    }

    recordWelcomeSample(t0: number, t1: number): void {
        this.filter.recordSample(
            t0,
            t1,
            Date.now(),
            performance.now() - this.helloPerfStart,
        );
        this.lastReportedOffsetMs = this.roundedOffsetMs;
    }

    syncReportedOffset(): void {
        this.lastReportedOffsetMs = this.roundedOffsetMs;
    }

    /** Record a pong reply; returns `true` when the rounded ms offset changed. */
    recordPong(id: number, t0: number, t1: number): boolean {
        const startPerf = this.pingPerfStart.get(id);
        this.pingPerfStart.delete(id);
        const rtt =
            startPerf !== undefined ? performance.now() - startPerf : undefined;
        this.filter.recordSample(t0, t1, Date.now(), rtt);
        const rounded = this.roundedOffsetMs;
        if (rounded !== this.lastReportedOffsetMs) {
            this.lastReportedOffsetMs = rounded;
            return true;
        }
        return false;
    }

    toLocalConfig(clock: SessionClockState) {
        return toLocalClockConfig(clock, this.filter.offsetMs);
    }

    start(getChannels: () => SessionChannels | null): void {
        const sendPing = () => {
            const ch = getChannels();
            if (!ch) {
                return;
            }
            const id = ++this.pingSeq;
            this.pingPerfStart.set(id, performance.now());
            if (this.pingPerfStart.size > 32) {
                const oldest = this.pingPerfStart.keys().next().value;
                if (oldest !== undefined) {
                    this.pingPerfStart.delete(oldest);
                }
            }
            ch.sendControl({
                id,
                t0: Date.now(),
                type: 'ping',
            });
        };
        sendPing();
        for (const delay of [120, 350]) {
            const t = setTimeout(() => {
                this.burstPingTimers.delete(t);
                sendPing();
            }, delay);
            this.burstPingTimers.add(t);
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
        }
        this.pingTimer = setInterval(sendPing, CLOCK_PING_INTERVAL_MS);
    }

    dispose(): void {
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        for (const t of this.burstPingTimers) {
            clearTimeout(t);
        }
        this.burstPingTimers.clear();
        this.pingPerfStart.clear();
    }
}
