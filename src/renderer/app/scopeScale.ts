/** How the scope's timebase and range controls name and read their values. */
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import { SCOPE_RANGE_STEPS, formatTimebase } from './scopeFormat';

export interface ScaleOption {
    value: string;
    label: string;
}

const TIMEBASE_VALUES: readonly ScopeTimebase[] = [
    1,
    2,
    5,
    10,
    20,
    50,
    100,
    200,
    500,
    1000,
    2000,
    'beat',
    'bar',
];

export function timebaseOption(tb: ScopeTimebase): ScaleOption {
    if (typeof tb === 'string') {
        return { label: `1 ${tb}`, value: tb };
    }
    const ms = Math.max(1, Math.round(tb));
    return { label: formatTimebase(ms), value: String(ms) };
}

export function parseTimebaseValue(value: string): ScopeTimebase {
    return value === 'beat' || value === 'bar' ? value : Number(value);
}

/** The timebase the engine reports, or null when it reports none. */
export function statsToTimebase(
    msPerFrame: number,
    label: string | null,
): ScopeTimebase | null {
    if (label === '1 bar') {
        return 'bar';
    }
    if (label === '1 beat') {
        return 'beat';
    }
    if (Number.isFinite(msPerFrame) && msPerFrame > 0) {
        return Math.max(1, Math.round(msPerFrame));
    }
    return null;
}

interface RangeOption extends ScaleOption {
    bipolar: boolean;
    magnitude: number;
}

/**
 * A range's option: its size alone when it is `0..V` or `±V`, both ends
 * otherwise.
 */
export function rangeOption([lo, hi]: [number, number]): RangeOption {
    const isUnipolar = Math.abs(lo) < 1e-6 && hi > 0;
    const isSymmetric = lo < 0 && Math.abs(lo + hi) < 1e-6;
    const round = (volts: number) => Math.round(volts * 100) / 100;
    if (isUnipolar || isSymmetric) {
        // The smallest size the patch can hold, so flipping the polarity
        // always leaves a range.
        const magnitude = Math.max(round(hi), 0.01);
        return {
            bipolar: isSymmetric,
            label: `${magnitude}V`,
            magnitude,
            value: String(magnitude),
        };
    }
    return {
        bipolar: lo < 0,
        label: `${round(lo)}..${round(hi)}V`,
        magnitude: round(Math.max(Math.abs(lo), Math.abs(hi), 0.25)),
        value: `${lo},${hi}`,
    };
}

const TIMEBASE_OPTIONS = TIMEBASE_VALUES.map(timebaseOption);

const RANGE_OPTIONS: readonly ScaleOption[] = SCOPE_RANGE_STEPS.map(
    (volts) => ({ label: `${volts}V`, value: String(volts) }),
);

/** The range a menu value names. A plain size keeps the scope's polarity. */
export function parseRangeValue(
    value: string,
    bipolar: boolean,
): [number, number] {
    const [first, second] = value.split(',').map(Number);
    return second === undefined
        ? [bipolar ? -first : 0, first]
        : [first, second];
}

function isListed(options: readonly ScaleOption[], value: string): boolean {
    return options.some((option) => option.value === value);
}

export function isPresetTimebase(timebase: ScopeTimebase): boolean {
    return isListed(TIMEBASE_OPTIONS, timebaseOption(timebase).value);
}

export function isPresetRange(range: [number, number]): boolean {
    return isListed(RANGE_OPTIONS, rangeOption(range).value);
}

/** The timebase menu, with `custom` listed last. */
export function timebaseOptions(
    custom: ScopeTimebase | null,
): readonly ScaleOption[] {
    return custom === null
        ? TIMEBASE_OPTIONS
        : [...TIMEBASE_OPTIONS, timebaseOption(custom)];
}

/** The range menu, with `custom` listed last. */
export function rangeOptions(
    custom: [number, number] | null,
): readonly ScaleOption[] {
    return custom === null
        ? RANGE_OPTIONS
        : [...RANGE_OPTIONS, rangeOption(custom)];
}
