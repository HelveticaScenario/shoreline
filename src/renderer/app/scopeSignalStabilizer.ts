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
 * Stabilizes the per-scope frequency / note / chord readout so it stays calm
 * and readable instead of flickering at 60 fps:
 * - 5-sample median rejects single-frame octave glitches without smearing note jumps.
 * - Small Hz deadband prevents last-digit oscillation on steady pitches.
 * - ~150 ms display cadence keeps text readable.
 * - ~280 ms dropout hold avoids brief `Freq unknown` flashes on transients.
 */
export class ScopeSignalStabilizer {
    private readonly recentHz: number[] = [];
    private displayedHz: number | null = null;
    private displayed: SignalReadoutDisplay = {
        state: 'unknown',
        text: 'Freq unknown',
        title: '',
    };
    private initialized = false;
    private lastPublishMs = -Infinity;
    private lastDetectedMs = -Infinity;
    private pendingChord: string | null = null;
    private pendingChordCount = 0;

    update(input: SignalReadoutInput, nowMs: number): SignalReadoutDisplay {
        // 1. Chord readout (overlaid multi-lane scopes).
        if (input.chordName) {
            this.lastDetectedMs = nowMs;
            this.recentHz.length = 0;
            this.displayedHz = null;
            if (input.chordName === this.pendingChord) {
                this.pendingChordCount++;
            } else {
                this.pendingChord = input.chordName;
                this.pendingChordCount = 1;
            }
            const shouldPublish =
                !this.initialized ||
                input.immediate ||
                (this.pendingChordCount >= 2 &&
                    nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS);
            if (shouldPublish) {
                this.displayed = {
                    state: 'detected',
                    text: input.chordName,
                    title: `Detected chord: ${input.chordName}`,
                };
                this.initialized = true;
                this.lastPublishMs = nowMs;
            }
            return this.displayed;
        }
        this.pendingChord = null;
        this.pendingChordCount = 0;

        // 2. Single-pitch readout.
        if (
            input.detectedHz !== null &&
            Number.isFinite(input.detectedHz) &&
            input.detectedHz > 0
        ) {
            this.lastDetectedMs = nowMs;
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

/**
 * Stabilizes the split-scope header bar's chord badge against single-frame
 * glitches and rapid transition flicker.
 */
export class ScopeChordStabilizer {
    private displayed: string | null = null;
    private lastPublishMs = -Infinity;
    private lastSeenMs = -Infinity;
    private pending: string | null = null;
    private pendingCount = 0;

    update(chordName: string | null, nowMs: number): string | null {
        if (chordName) {
            this.lastSeenMs = nowMs;
            if (chordName === this.pending) {
                this.pendingCount++;
            } else {
                this.pending = chordName;
                this.pendingCount = 1;
            }
            const immediate = this.displayed === null;
            const settled =
                this.pendingCount >= 2 &&
                nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS;
            if (immediate || settled) {
                this.displayed = chordName;
                this.lastPublishMs = nowMs;
            }
            return this.displayed;
        }

        this.pending = null;
        this.pendingCount = 0;
        if (
            this.displayed !== null &&
            nowMs - this.lastSeenMs < DROPOUT_HOLD_MS
        ) {
            return this.displayed;
        }
        if (
            this.displayed !== null &&
            nowMs - this.lastPublishMs >= DISPLAY_INTERVAL_MS
        ) {
            this.displayed = null;
            this.lastPublishMs = nowMs;
        }
        return this.displayed;
    }
}
