/**
 * Range presets and diagnostic formatters for the editor's oscilloscopes.
 */
import { hzToVolts, voltsToNoteName } from '../../shared/dsl/sliderUnits';

export const SCOPE_RANGE_STEPS = [0.25, 0.5, 1, 2, 5, 10, 20, 50] as const;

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

/** Format the scope's active timebase window (e.g. `10 ms`, `1 s`). */
export function formatTimebase(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) {
        return '';
    }
    if (ms >= 1000) {
        const s = ms / 1000;
        return Number.isInteger(s) ? `${s} s` : `${s.toFixed(1)} s`;
    }
    if (ms < 10) {
        return Number.isInteger(ms) ? `${ms} ms` : `${ms.toFixed(1)} ms`;
    }
    return `${Math.round(ms)} ms`;
}

/** Format a trigger level with its sign (`+1.20v`, `-0.50v`, `0.00v`). */
export function formatTriggerLevel(volts: number): string {
    const level = Math.abs(volts) < 0.005 ? 0 : volts;
    return `${level > 0 ? '+' : ''}${level.toFixed(2)}v`;
}

/** Format a legend voltage tick compactly (`5.0v`, `0.5v`, `0.25v`, `0v`). */
export function formatVoltageTick(v: number): string {
    if (Math.abs(v) < 1e-6) {
        return '0v';
    }
    const abs = Math.abs(v);
    if (abs < 0.5) {
        return `${v.toFixed(2)}v`;
    }
    return `${v.toFixed(1)}v`;
}
