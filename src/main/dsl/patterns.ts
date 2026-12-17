/**
 * Patterns as the DSL runtime handles them. A patch script holds a handle
 * that answers as the `$cycle` playing the pattern; the engine takes the wire
 * payload behind it.
 */

import type { PatchDialect, PatchLocation } from '@shoreline/lang';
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
 * Every pattern payload, with the top-level `.sl2` binding active when it was built.
 */
const BUILT_IN_BINDING = new WeakMap<object, string | null>();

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
    dialect?: PatchDialect;
    currentBinding?: () => string | null;
    withBinding?: <T>(binding: string | null, fn: () => T) => T;
}

let activeDialect: PatchDialect = 'sl';
let activeBindingReader: (() => string | null) | null = null;
let activeBindingRunner:
    (<T>(binding: string | null, fn: () => T) => T) | null = null;

/** Whether the active DSL execution is running a `.sl2` patch. */
export function isSl2PatternRuntime(): boolean {
    return activeDialect === 'sl2';
}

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
    BUILT_IN_BINDING.set(
        payload,
        activeBindingReader ? activeBindingReader() : null,
    );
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

/** The `$cycle` each pattern plays through in `.sl` execution. */
let sharedCycles = new WeakMap<object, unknown>();

/**
 * In `.sl2`, patterns are pure blueprints materialized per consuming slot
 * (`consumerBinding -> payload -> $cycle`), so reads inside one slot share one
 * `$cycle` while separate tracks each own their own `$cycle`.
 */
let sl2SlotCycles = new Map<string, WeakMap<object, unknown>>();

export function setActiveCycleFactory(
    factory: CycleFactory | null,
    hooks?: PatternRuntimeHooks,
): void {
    activeCycleFactory = factory;
    sharedCycles = new WeakMap();
    sl2SlotCycles = new Map();
    activeDialect = factory ? (hooks?.dialect ?? 'sl') : 'sl';
    activeBindingReader = factory ? (hooks?.currentBinding ?? null) : null;
    activeBindingRunner = factory ? (hooks?.withBinding ?? null) : null;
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
 * as a signal, or through any collection member. Made on first use, with its
 * source location kept at the call that built the pattern so errors point
 * there.
 *
 * In `.sl2`, patterns are pure blueprints materialized inside the consuming
 * slot's active binding (memoized per `(consumerBinding, payload)`), so a
 * `const` pattern never leaks modules across tracks.
 */
export function cycleOf(pattern: object): unknown {
    const payload = patternPayload(pattern);
    if (activeDialect === 'sl2') {
        const consumer = activeBindingReader ? (activeBindingReader() ?? '') : '';
        let slotMap = sl2SlotCycles.get(consumer);
        if (!slotMap) {
            slotMap = new WeakMap();
            sl2SlotCycles.set(consumer, slotMap);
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
    let cycle = sharedCycles.get(payload);
    if (cycle === undefined) {
        const binding = BUILT_IN_BINDING.get(payload) ?? null;
        const build = () => makeCycle(payload, []);
        cycle = withSourceLocation(BUILT_AT.get(payload), () =>
            activeBindingRunner ? activeBindingRunner(binding, build) : build(),
        );
        sharedCycles.set(payload, cycle);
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
