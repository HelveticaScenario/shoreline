import type { TransportSnapshot } from '@modular/core';
import { engineBar } from '../../shared/song/songBars';

/** The song re-plans its wakeups at least this often. */
export const TICK_MS = 100;

/** Where the engine's transport is, as the song counts it. */
export interface ClockReading {
    /**
     * The engine's bar position: the session bar under a session clock,
     * else completed bars plus phase, which `at_bar` counts too.
     */
    bar: number;
    /** Bars per millisecond at the tempo now. */
    barsPerMs: number;
    beatsPerBar: number;
    playing: boolean;
}

export function readingOf(
    transport: Pick<
        TransportSnapshot,
        | 'bar'
        | 'barPhase'
        | 'bpm'
        | 'isPlaying'
        | 'sessionBar'
        | 'sessionClockActive'
        | 'timeSigDenominator'
        | 'timeSigNumerator'
    >,
): ClockReading {
    const beatsPerBar = Math.max(1, transport.timeSigNumerator);
    const quartersPerBar =
        (beatsPerBar * 4) / Math.max(1, transport.timeSigDenominator);
    return {
        bar: engineBar(transport),
        barsPerMs: transport.bpm / 60_000 / quartersPerBar,
        beatsPerBar,
        playing: transport.isPlaying,
    };
}

/** How long to wait from `reading` for the engine to reach bar `next`. */
export function delayUntil(reading: ClockReading, next: number | null): number {
    if (next === null || !reading.playing || !(reading.barsPerMs > 0)) {
        return TICK_MS;
    }
    const ms = Math.ceil((next - reading.bar) / reading.barsPerMs);
    return Math.min(TICK_MS, Math.max(1, ms));
}

export interface ClockTimers {
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

/** The timers of the process. */
export const realTimers: ClockTimers = {
    clearTimeout: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    setTimeout: (run, ms) => setTimeout(run, ms),
};

/**
 * Wakes the song as the engine's bar position moves. Tempo only moves the
 * wall-clock time of a wakeup, which is planned again on every tick, so a
 * tempo change delays a wakeup by one tick at most.
 */
export class SongClock {
    private timer: unknown = null;
    private generation = 0;

    constructor(
        private readonly read: () => ClockReading,
        private readonly timers: ClockTimers = realTimers,
    ) {}

    /**
     * Calls `tick` now and again whenever the engine may have reached the bar
     * it returns, or within a tick of it when it returns null.
     */
    run(tick: (reading: ClockReading) => number | null): void {
        this.stop();
        const generation = this.generation;
        const step = () => {
            const reading = this.read();
            const next = tick(reading);
            if (generation === this.generation) {
                this.timer = this.timers.setTimeout(
                    step,
                    delayUntil(reading, next),
                );
            }
        };
        step();
    }

    /** The engine's bar position now. */
    now(): ClockReading {
        return this.read();
    }

    stop(): void {
        this.generation++;
        if (this.timer !== null) {
            this.timers.clearTimeout(this.timer);
            this.timer = null;
        }
    }
}
