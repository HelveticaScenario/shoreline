/**
 * One-shot vertical range fitting and diagnostic formatters for the editor's
 * oscilloscopes.
 */
import { hzToVolts, voltsToNoteName } from '../../shared/dsl/sliderUnits';

export const SCOPE_RANGE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 20, 50] as const;

const SNAP_RANGE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];

function snapStep(peak: number): number {
    const p = Math.max(0, peak);
    for (const step of SNAP_RANGE_STEPS) {
        if (p <= step * 1.02) {
            return step;
        }
    }
    return Math.ceil(p / 100) * 100;
}

export interface ScopeRangeFitInput {
    min: number;
    max: number;
    bounds?: [number, number] | null;
    isGateOrTrig: boolean;
}

/**
 * Compute a clean snapped `[min, max]` voltage range for the one-shot `Fit`
 * button from the live signal's observed extremes (falling back to settled
 * bounds or standard modular defaults when silent).
 */
export function computeAutoRange(input: ScopeRangeFitInput): [number, number] {
    const { min, max, bounds, isGateOrTrig } = input;
    const finite = Number.isFinite(min) && Number.isFinite(max);
    const obsMin = finite ? min : 0;
    const obsMax = finite ? max : 0;
    const hasSignal =
        Math.abs(obsMin) >= 0.01 ||
        Math.abs(obsMax) >= 0.01 ||
        obsMax - obsMin >= 0.01;

    if (isGateOrTrig) {
        const bipolar = obsMin < -0.05;
        const peak = bipolar
            ? Math.max(5, Math.abs(obsMin), Math.abs(obsMax))
            : Math.max(5, obsMax);
        const step = snapStep(peak);
        return bipolar ? [-step, step] : [0, step];
    }

    if (hasSignal) {
        const bipolar = obsMin < -0.02 * Math.max(Math.abs(obsMax), 0.5);
        const peak = bipolar
            ? Math.max(Math.abs(obsMin), Math.abs(obsMax))
            : Math.max(obsMax, 0.25);
        const step = snapStep(peak);
        return bipolar ? [-step, step] : [0, step];
    }

    if (bounds && Number.isFinite(bounds[0]) && Number.isFinite(bounds[1])) {
        const lo = Math.min(bounds[0], bounds[1]);
        const hi = Math.max(bounds[0], bounds[1]);
        if (hi > lo) {
            if (lo >= -0.01 && hi > 0) {
                return [0, snapStep(hi)];
            }
            const step = snapStep(Math.max(Math.abs(lo), Math.abs(hi)));
            return [-step, step];
        }
    }

    return [-5, 5];
}

/**
 * Format a detected frequency with its nearest musical note (for audio >= 20 Hz),
 * matching `.pianoroll()`'s lowercase sharp mini-notation (`c4`, `f#3`, `a2`).
 */
export function formatFrequencyWithNote(hz: number): string {
    if (!Number.isFinite(hz) || hz <= 0) {
        return '';
    }
    const freqText =
        hz >= 1000
            ? `${(hz / 1000).toFixed(2)} kHz`
            : hz >= 100
              ? `${hz.toFixed(1)} Hz`
              : `${hz.toFixed(2)} Hz`;
    if (hz < 20) {
        return freqText;
    }
    const volts = hzToVolts(hz);
    const midi = Math.round(volts * 12 + 60);
    if (midi < 0 || midi > 127) {
        return freqText;
    }
    return `${freqText} · ${voltsToNoteName(volts)}`;
}

/** Format the scope's active timebase window (e.g. `10 ms`, `1 bar`). */
export function formatTimebase(ms: number, label?: string | null): string {
    if (label) {
        return label;
    }
    if (!Number.isFinite(ms) || ms <= 0) {
        return '';
    }
    if (ms >= 1000) {
        const s = ms / 1000;
        return Number.isInteger(s) ? `${s} s` : `${s.toFixed(1)} s`;
    }
    if (ms < 10) {
        return `${ms.toFixed(1)} ms`;
    }
    return `${Math.round(ms)} ms`;
}

/** Format a legend voltage tick compactly (`5v`, `0.5v`, `0.25v`, `0v`). */
export function formatVoltageTick(v: number): string {
    if (Math.abs(v) < 1e-6) {
        return '0v';
    }
    const abs = Math.abs(v);
    if (abs >= 10 || Math.abs(v - Math.round(v)) < 1e-4) {
        return `${v.toFixed(Math.abs(v - Math.round(v)) < 1e-4 ? 1 : 1)}v`;
    }
    if (abs < 0.5) {
        return `${v.toFixed(2)}v`;
    }
    return `${v.toFixed(1)}v`;
}
