import {
    MIN_PIANOROLL_HISTORY,
    type PianorollColor,
    type PianorollConfig,
} from '../../shared/dsl/pianorollTypes';
import { parseSliderValue } from '../../shared/dsl/sliderUnits';

/** Bars a signal's roll looks back when `history` is unset. */
export const DEFAULT_PIANOROLL_HISTORY = 8;

/** The settings of a `.pianoroll()` config, checked where it is called. */
export interface PianorollSettings {
    color: PianorollColor;
    range: [number, number] | null;
    history: number;
    trace: boolean;
}

const CONFIG_KEYS = new Set(['gate', 'color', 'range', 'history', 'trace']);

function semitoneOf(value: unknown): number {
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw new Error(
            `pianoroll range takes notes like 'c3' or V/Oct volts, got ${JSON.stringify(value)}`,
        );
    }
    try {
        return Math.round(parseSliderValue(value).volts * 12);
    } catch {
        throw new Error(
            `pianoroll range takes notes like 'c3' or V/Oct volts, got ${JSON.stringify(value)}`,
        );
    }
}

/** Check a `.pianoroll()` config, throwing on anything it does not take. */
export function pianorollSettings(config: PianorollConfig): PianorollSettings {
    if (
        typeof config !== 'object' ||
        config === null ||
        Array.isArray(config)
    ) {
        throw new Error(
            '.pianoroll takes an options object: { gate, color, range, history, trace }',
        );
    }
    for (const key of Object.keys(config)) {
        if (!CONFIG_KEYS.has(key)) {
            throw new Error(
                `.pianoroll has no \`${key}\` option: it takes gate, color, range, history and trace`,
            );
        }
    }
    const color = config.color ?? 'single';
    if (color !== 'single' && color !== 'rainbow') {
        throw new Error(
            `pianoroll color must be 'single' or 'rainbow', got ${JSON.stringify(color)}`,
        );
    }
    let range: [number, number] | null = null;
    if (config.range !== undefined) {
        if (!Array.isArray(config.range) || config.range.length !== 2) {
            throw new Error(
                "pianoroll range is two notes, lowest first: ['c3', 'c5']",
            );
        }
        const low = semitoneOf(config.range[0]);
        const high = semitoneOf(config.range[1]);
        if (high <= low) {
            throw new Error(
                "pianoroll range is two notes, lowest first: ['c3', 'c5']",
            );
        }
        range = [low, high];
    }
    const history = config.history ?? DEFAULT_PIANOROLL_HISTORY;
    if (
        typeof history !== 'number' ||
        !(history >= MIN_PIANOROLL_HISTORY) ||
        !isFinite(history)
    ) {
        throw new Error(
            `pianoroll history is a number of bars, at least 1/64, got ${JSON.stringify(history)}`,
        );
    }
    const trace = config.trace ?? false;
    if (typeof trace !== 'boolean') {
        throw new Error(
            `pianoroll trace is true or false, got ${JSON.stringify(trace)}`,
        );
    }
    return { color, history, range, trace };
}
