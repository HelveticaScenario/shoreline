import { formatFrequencyWithNote } from './scopeAutoRange';

export interface SignalReadoutDisplay {
    text: string;
    state: 'detected' | 'unknown';
    title: string;
}

export interface SignalReadoutInput {
    chordName: string | null;
    detectedHz: number | null;
    /** Forces an immediate publish (e.g. when a `SINGLE` capture locks). */
    immediate?: boolean;
}

/** Minimum interval (ms) between visible readout updates (~6.5 Hz). */
const DISPLAY_INTERVAL_MS = 150;
/** How long (ms) to hold the last valid pitch/chord across transient dropouts. */
const DROPOUT_HOLD_MS = 280;
/** Relative deadband for suppressing single-digit Hz buzz on steady tones. */
const HZ_DEADBAND_RATIO = 0.003;
const HZ_DEADBAND_ABS = 0.15;
const MEDIAN_WINDOW = 5;

function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[mid]
        : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Debounces a chord label against single-frame glitches and holds briefly
 * across transient dropouts. Shared by the split header badge and overlaid
 * per-pane signal readout.
 */
export class ScopeChordStabilizer {
    private displayed: string | null = null;
    private lastPublishMs = -Infinity;
    private lastSeenMs = -Infinity;
    private pending: string | null = null;
    private pendingCount = 0;

    update(
        chordName: string | null,
        nowMs: number,
        immediate = false,
    ): string | null {
        if (chordName) {
            this.lastSeenMs = nowMs;
            if (chordName === this.pending) {
                this.pendingCount++;
            } else {
                this.pending = chordName;
                this.pendingCount = 1;
            }
            const first = this.displayed === null;
            const settled =
                this.pendingCount >= 2 &&
                nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS;
            if (first || immediate || settled) {
                this.displayed = chordName;
                this.lastPublishMs = nowMs;
            }
            return this.displayed;
        }

        this.pending = null;
        this.pendingCount = 0;
        if (
            !immediate &&
            this.displayed !== null &&
            nowMs - this.lastSeenMs < DROPOUT_HOLD_MS
        ) {
            return this.displayed;
        }
        if (
            this.displayed !== null &&
            (immediate || nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS)
        ) {
            this.displayed = null;
            this.lastPublishMs = nowMs;
        }
        return this.displayed;
    }

    reset(): void {
        this.displayed = null;
        this.pending = null;
        this.pendingCount = 0;
        this.lastSeenMs = -Infinity;
    }
}

/**
 * Stabilizes the per-scope frequency / note / chord readout so it stays calm
 * and readable instead of flickering at 60 fps:
 * - 5-sample median rejects single-frame octave glitches without smearing note jumps.
 * - Small Hz deadband prevents last-digit oscillation on steady pitches.
 * - ~150 ms display cadence keeps text readable.
 * - ~280 ms dropout hold avoids brief `Freq unknown` flashes on transients.
 */
export class ScopeSignalStabilizer {
    private readonly recentHz: number[] = [];
    private readonly chord = new ScopeChordStabilizer();
    private displayedHz: number | null = null;
    private displayed: SignalReadoutDisplay = {
        state: 'unknown',
        text: 'Freq unknown',
        title: '',
    };
    private initialized = false;
    private lastPublishMs = -Infinity;
    private lastDetectedMs = -Infinity;

    update(input: SignalReadoutInput, nowMs: number): SignalReadoutDisplay {
        // 1. Chord readout (overlaid multi-lane scopes).
        if (input.chordName) {
            this.lastDetectedMs = nowMs;
            this.recentHz.length = 0;
            this.displayedHz = null;
            const stableChord = this.chord.update(
                input.chordName,
                nowMs,
                Boolean(input.immediate || !this.initialized),
            );
            if (stableChord) {
                this.displayed = {
                    state: 'detected',
                    text: stableChord,
                    title: `Detected chord: ${stableChord}`,
                };
                this.initialized = true;
                this.lastPublishMs = nowMs;
            }
            return this.displayed;
        }
        // 2. Single-pitch readout.
        if (
            input.detectedHz !== null &&
            Number.isFinite(input.detectedHz) &&
            input.detectedHz > 0
        ) {
            this.chord.reset();
            this.lastDetectedMs = nowMs;
            if (input.immediate) {
                this.recentHz.length = 0;
            }
            this.recentHz.push(input.detectedHz);
            if (this.recentHz.length > MEDIAN_WINDOW) {
                this.recentHz.shift();
            }
            const medHz = median(this.recentHz);
            const firstDetection =
                !this.initialized || this.displayed.state !== 'detected';
            const due =
                firstDetection ||
                input.immediate ||
                nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS;

            if (due) {
                const prev = this.displayedHz;
                const withinDeadband =
                    !input.immediate &&
                    prev !== null &&
                    Math.abs(medHz - prev) <=
                        Math.max(HZ_DEADBAND_ABS, prev * HZ_DEADBAND_RATIO);
                const nextHz = withinDeadband ? prev : medHz;
                this.displayedHz = nextHz;
                this.displayed = {
                    state: 'detected',
                    text: formatFrequencyWithNote(nextHz),
                    title: '',
                };
                this.initialized = true;
                this.lastPublishMs = nowMs;
            }
            return this.displayed;
        }

        // 3. No pitch this frame: hold previous pitch/chord briefly to ride out
        //    transient dropouts unless immediately switching on a fresh freeze.
        if (
            this.initialized &&
            !input.immediate &&
            this.displayed.state === 'detected' &&
            nowMs - this.lastDetectedMs < DROPOUT_HOLD_MS
        ) {
            return this.displayed;
        }

        this.chord.reset();
        this.recentHz.length = 0;
        this.displayedHz = null;
        const due =
            !this.initialized ||
            input.immediate ||
            nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS;
        if (due) {
            this.displayed = {
                state: 'unknown',
                text: 'Freq unknown',
                title: '',
            };
            this.initialized = true;
            this.lastPublishMs = nowMs;
        }
        return this.displayed;
    }
}
