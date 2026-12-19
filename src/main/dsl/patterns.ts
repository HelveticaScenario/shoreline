/**
 * Patterns as the DSL runtime handles them. A patch script holds a handle
 * that answers as the `$cycle` playing the pattern; the engine takes the wire
 * payload behind it.
 */

import type { PatchLocation } from '@shoreline/lang';
import {
    captureSourceLocation,
    withSourceLocation,
} from './captureSourceLocation';

/**
 * The wire payload behind each pattern a patch script holds. The script's
 * value is a proxy that answers as the pattern's `$cycle` and keeps the
 * payload's fields out of reach, so host code reads them through here.
 */
const PAYLOADS = new WeakMap<object, object>();

/**
 * Every pattern payload, with where the script built it when that is known.
 */
const BUILT_AT = new WeakMap<object, PatchLocation | undefined>();

/**
 * `$cycle` params a pattern carries from `.playhead`, `.ribbon`, `.groove`,
 * `.velocity`, and `.lanes`. Every `$cycle` that plays the pattern takes them,
 * unless its own config names them too.
 */
export interface CycleSettings {
    playhead?: unknown;
    ribbon?: unknown;
    groove?: unknown;
    velocity?: unknown;
    lanes?: unknown;
}

const CYCLE_SETTINGS = new WeakMap<object, CycleSettings>();

export interface PatternRuntimeHooks {
    currentBinding?: () => string | null;
}

let activeBindingReader: (() => string | null) | null = null;

/**
 * Record `payload` as the wire payload of the pattern `handle`, built by the
 * running script call, with the `$cycle` settings it carries.
 */
export function registerPattern(
    handle: object,
    payload: object,
    settings: CycleSettings,
): void {
    PAYLOADS.set(handle, payload);
    BUILT_AT.set(payload, captureSourceLocation());
    CYCLE_SETTINGS.set(payload, settings);
}

/** The `$cycle` settings a pattern carries; none for anything else. */
export function cycleSettings(pattern: unknown): CycleSettings {
    const payload = patternPayload(pattern);
    return (
        (typeof payload === 'object' &&
            payload !== null &&
            CYCLE_SETTINGS.get(payload)) ||
        {}
    );
}

/** Types a script's handle by the wire payload behind it. */
export declare const PAYLOAD: unique symbol;

type PayloadOf<T> = T extends { readonly [PAYLOAD]: infer P } ? P : T;

/** The wire payload of a pattern: itself unless it is a script's handle. */
export function patternPayload<T>(pattern: T): PayloadOf<T> {
    return (
        typeof pattern === 'object' && pattern !== null
            ? (PAYLOADS.get(pattern) ?? pattern)
            : pattern
    ) as PayloadOf<T>;
}

/** Whether `value` is the wire payload of a pattern. */
export function isPatternPayload(value: unknown): boolean {
    return typeof value === 'object' && value !== null && BUILT_AT.has(value);
}

type CycleFactory = (pattern: unknown, ...rest: unknown[]) => unknown;

/**
 * The `$cycle` factory of the active DSL execution, which plays every
 * pattern. Set by executor.ts before running user code, cleared after.
 */
let activeCycleFactory: CycleFactory | null = null;

/**
 * Patterns are pure blueprints materialized per consuming slot
 * (`consumerBinding -> payload -> $cycle`), so reads inside one slot share one
 * `$cycle` while separate tracks each own their own `$cycle`.
 */
let slotCycles = new Map<string, WeakMap<object, unknown>>();

export function setActiveCycleFactory(
    factory: CycleFactory | null,
    hooks?: PatternRuntimeHooks,
): void {
    activeCycleFactory = factory;
    slotCycles = new Map();
    activeBindingReader = factory ? (hooks?.currentBinding ?? null) : null;
}

/** A new `$cycle` playing `pattern`, given `$cycle`'s remaining arguments. */
export function makeCycle(pattern: object, rest: unknown[]): unknown {
    if (!activeCycleFactory) {
        throw new Error('a pattern can only be played while a patch runs');
    }
    return activeCycleFactory(pattern, ...rest);
}

/**
 * The one `$cycle` a pattern plays through when it is used as a module: read
 * as a signal, or through any collection member. Made on first use inside the
 * consuming slot's active binding (memoized per `(consumerBinding, payload)`),
 * with its source location kept at the call that built the pattern so errors
 * point there.
 */
export function cycleOf(pattern: object): unknown {
    const payload = patternPayload(pattern);
    const consumer = activeBindingReader ? (activeBindingReader() ?? '') : '';
    let slotMap = slotCycles.get(consumer);
    if (!slotMap) {
        slotMap = new WeakMap();
        slotCycles.set(consumer, slotMap);
    }
    let cycle = slotMap.get(payload);
    if (cycle === undefined) {
        cycle = withSourceLocation(BUILT_AT.get(payload), () =>
            makeCycle(payload, []),
        );
        slotMap.set(payload, cycle);
    }
    return cycle;
}

/**
 * `value` as a signal: a script's pattern is its `$cycle`, anything else
 * itself.
 */
export function patternSignal(value: unknown): unknown {
    return typeof value === 'object' && value !== null && PAYLOADS.has(value)
        ? cycleOf(value)
        : value;
}

/**
 * Materialize any pattern handles inside `value` (including arrays) under the
 * active binding so later `toPatch()` wiring reuses the binding's `$cycle`.
 */
export function materializePatterns<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((item) => materializePatterns(item)) as unknown as T;
    }
    return patternSignal(value) as T;
}
