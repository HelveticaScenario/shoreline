import { MIN_PIANOROLL_HISTORY } from '@modular/core';
import type {
    PianorollColor,
    PianorollConfig,
} from '../../shared/dsl/pianorollTypes';
import { parseSliderValue } from '../../shared/dsl/sliderUnits';
import { PIANOROLL_OPTIONS } from '../../shared/dsl/trackOptions';

/** The settings of a `.pianoroll()` config, checked where it is called. */
export interface PianorollSettings {
    color: PianorollColor;
    range: [number, number] | null;
    /** Bars the roll spans; null picks the roll's default width. */
    history: number | null;
    trace: boolean;
}

const CONFIG_KEYS = PIANOROLL_OPTIONS.map((option) => option.name);

/** The options, listed for an error. */
const TAKES = `${CONFIG_KEYS.slice(0, -1).join(', ')} and ${CONFIG_KEYS.at(-1)}`;

const RANGE_ORDER = "pianoroll range is two notes, lowest first: ['c3', 'c5']";

/** Semitones from `c4` a roll shows, matching the engine's bounds. */
const MIN_SEMITONE = -128;
const MAX_SEMITONE = 127;

function semitoneOf(value: unknown): number {
    const wrong = new Error(
        `pianoroll range takes notes like 'c3' or V/Oct volts, got ${JSON.stringify(value)}`,
    );
    if (typeof value !== 'number' && typeof value !== 'string') {
        throw wrong;
    }
    let parsed: ReturnType<typeof parseSliderValue>;
    try {
        parsed = parseSliderValue(value);
    } catch {
        throw wrong;
    }
    if (parsed.unit === 'hz') {
        throw wrong;
    }
    const semitone = Math.round(parsed.volts * 12);
    if (
        !isFinite(semitone) ||
        semitone < MIN_SEMITONE ||
        semitone > MAX_SEMITONE
    ) {
        throw new Error(
            `pianoroll range must stay within ${MIN_SEMITONE}..${MAX_SEMITONE} semitones from c4, got ${JSON.stringify(value)}`,
        );
    }
    return semitone;
}

/** Check a `.pianoroll()` config, throwing on anything it does not take. */
export function pianorollSettings(config: PianorollConfig): PianorollSettings {
    if (
        typeof config !== 'object' ||
        config === null ||
        Array.isArray(config)
    ) {
        throw new Error(
            `.pianoroll takes an options object: { ${CONFIG_KEYS.join(', ')} }`,
        );
    }
    for (const key of Object.keys(config)) {
        if (!CONFIG_KEYS.includes(key)) {
            throw new Error(
                `.pianoroll has no \`${key}\` option: it takes ${TAKES}`,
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
            throw new Error(RANGE_ORDER);
        }
        const low = semitoneOf(config.range[0]);
        const high = semitoneOf(config.range[1]);
        if (high <= low) {
            throw new Error(RANGE_ORDER);
        }
        range = [low, high];
    }
    let history: number | null = null;
    if (config.history !== undefined) {
        if (
            typeof config.history !== 'number' ||
            !(config.history >= MIN_PIANOROLL_HISTORY) ||
            !isFinite(config.history)
        ) {
            throw new Error(
                `pianoroll history is a number of bars, at least 1/${1 / MIN_PIANOROLL_HISTORY}, got ${JSON.stringify(config.history)}`,
            );
        }
        history = config.history;
    }
    const trace = config.trace ?? false;
    if (typeof trace !== 'boolean') {
        throw new Error(
            `pianoroll trace is true or false, got ${JSON.stringify(trace)}`,
        );
    }
    return { color, history, range, trace };
}
