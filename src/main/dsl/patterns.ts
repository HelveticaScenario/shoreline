/**
 * Patterns as the DSL runtime handles them. A patch script holds a handle
 * that answers as the `$cycle` playing the pattern; the engine takes the wire
 * payload behind it.
 */

import type { PatchLocation, SourceSpan } from '@shoreline/lang';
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

/** Every pattern payload, with the top-level binding active when it was built. */
const BUILT_IN_BINDING = new WeakMap<object, string | null>();

/**
 * Where a pattern's sources are written in the patch, in the order the engine
 * numbers them: each `$arrange` section's, and those of the pattern a method
 * wraps before the method's own. Undefined for a source whose text is not
 * written out at the call.
 */
export type PatternSpans = readonly (SourceSpan | undefined)[];

const SOURCE_SPANS = new WeakMap<object, PatternSpans>();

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

/** The top-level bindings of the active DSL execution. */
export interface PatternBindings {
    readonly currentBinding: string | null;
    withBinding<T>(binding: string | null, fn: () => T): T;
}

let activeBindings: PatternBindings | null = null;

/**
 * Record `payload` as the wire payload of the pattern `handle`, built by the
 * running script call, with where its sources are written and the `$cycle`
 * settings it carries.
 */
export function registerPattern(
    handle: object,
    payload: object,
    spans: PatternSpans,
    settings: CycleSettings,
): void {
    PAYLOADS.set(handle, payload);
    BUILT_AT.set(payload, captureSourceLocation());
    BUILT_IN_BINDING.set(payload, activeBindings?.currentBinding ?? null);
    SOURCE_SPANS.set(payload, spans);
    CYCLE_SETTINGS.set(payload, settings);
}

/** Where a pattern's sources are written; none for anything else. */
export function patternSpans(pattern: unknown): PatternSpans {
    return SOURCE_SPANS.get(patternPayload(pattern) as object) ?? [];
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

/** The `$cycle` each pattern plays through in the active DSL execution. */
let sharedCycles = new WeakMap<object, unknown>();

export function setActiveCycleFactory(
    factory: CycleFactory | null,
    bindings: PatternBindings | null = null,
): void {
    activeCycleFactory = factory;
    sharedCycles = new WeakMap();
    activeBindings = factory ? bindings : null;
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
 * as a signal, or through any collection member. Made on first use, as a
 * module of the call that built the pattern: its errors point there, and it
 * belongs to the track or `const` line that call is in, whichever track reads
 * it first.
 */
export function cycleOf(pattern: object): unknown {
    const payload = patternPayload(pattern);
    let cycle = sharedCycles.get(payload);
    if (cycle === undefined) {
        const build = () => makeCycle(payload, []);
        const binding = BUILT_IN_BINDING.get(payload) ?? null;
        cycle = withSourceLocation(BUILT_AT.get(payload), () =>
            activeBindings
                ? activeBindings.withBinding(binding, build)
                : build(),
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
