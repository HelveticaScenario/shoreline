/**
 * Public entry point for the TypeScript mini-notation implementation.
 *
 * `$(source)`, `$arrange(...)` and the pattern methods each build a
 * pattern: a wire payload (`ParsedPattern`, `ScalePattern`, …) that `$cycle`'s `pattern` param takes, where the Rust side dispatches
 * on its `__kind` (`SeqPatternSource`) and lowers it to a runtime
 * `Pattern<SeqValue>`.
 *
 * What a patch script holds is a handle on that payload. The handle is the
 * `$cycle` that plays the pattern: every collection member and `$cycle`
 * output reads through one shared `$cycle`, made on first use.
 */

import type { AtomValue, MiniAST, ParsedPattern, Located } from './ast';
import { collectLeafSpans } from './collectLeafSpans';
import { DEFAULT_KIT, kitSymbols, kitSymbolsArg, resolveKit } from './kit';
import { MiniParseError, parseMini } from './parser';
import { ALIGNMENT_MODES, type AlignmentMode } from '../alignmentModes';
import { captureSourceLocation } from '../captureSourceLocation';
import { lookupArgumentSpan } from '../factories';
import { Collection } from '../GraphBuilder';
import {
    type CycleSettings,
    cycleOf,
    cycleSettings,
    isPatternPayload,
    makeCycle,
    type PAYLOAD,
    patternPayload,
    type PatternSpans,
    patternSpans,
    registerPattern,
} from '../patterns';
import {
    GLIDE_CURVES,
    GLIDE_MODES,
    type GlideCurve,
    type GlideMode,
} from '../glideCurves';

export type { MiniAST, ParsedPattern } from './ast';
export { MiniParseError } from './parser';

/**
 * Parse a mini-notation string into a pattern whose payload is a
 * `ParsedPattern`.
 *
 * Entry point for all mini-notation usage in the DSL: every mini-notation
 * literal flows through `$`, called with a string or as a template tag.
 * Examples:
 *
 * ```js
 * melody: $saw($`c4 e4 g4`)
 * const bass = $("c2 [c2 g2] c2 e2");
 * melody2: $saw(bass).amp($perc(bass))
 * ```
 *
 * A tagged template reads as the untagged template would: its cooked strings
 * with each value interpolated, so `` $`${root} e4` `` and `$(`${root} e4`)`
 * parse the same source.
 *
 * The payload matches the Rust `{ ast, source, all_spans }` shape expected
 * during patch-graph deserialization.
 *
 * Throws `MiniParseError` if `source` is not a string or fails to parse.
 */
function $Impl(
    source: string | TemplateStringsArray,
    ...values: unknown[]
): Pattern<ParsedPattern> {
    if (isTemplateStrings(source) && source.some((s) => s === undefined)) {
        // A tag receives an invalid escape (`\u` with no code) as undefined.
        throw new MiniParseError('$`...` holds an invalid escape sequence');
    }
    const text = isTemplateStrings(source)
        ? source.reduce((acc, str, i) => acc + String(values[i - 1]) + str)
        : source;
    if (typeof text !== 'string') {
        throw new MiniParseError(
            `$() expects a string argument, got ${typeof text}`,
        );
    }
    return patternHandle(
        { __kind: 'ParsedPattern', ...parsePayload(text) },
        sourceSpans(text, 'source'),
    );
}

/** The strings array a tag function receives: an array carrying `raw`. */
function isTemplateStrings(value: unknown): value is TemplateStringsArray {
    return (
        Array.isArray(value) && Array.isArray((value as { raw?: unknown }).raw)
    );
}

/** The mini-notation factory: `$(source)` or `` $`source` ``. */
export const $ = $Impl;

// ─── .scale / .trans ────────────────────────────────────────────────────

/** Discriminator strings the Rust `SeqPatternSource` untagged enum matches. */
const SCALE_KIND = 'ScalePattern' as const;
const TRANS_KIND = 'TransPattern' as const;

/**
 * A parsed mini-notation source: a `ParsedPattern` without its kind. Carried
 * by pattern-method arguments (`.trans` RHS, `.fast` factor, …).
 */
export interface ParsedPatternPayload {
    ast: MiniAST;
    source: string;
    all_spans: Array<[number, number]>;
}

/** `.trans`: callable, with a method for each alignment mode. */
export type Transpose = ((rhs: string) => Pattern<TransPatternPayload>) & {
    [M in AlignmentMode]: (rhs: string) => Pattern<TransPatternPayload>;
};

/**
 * Wire shape for `pattern.scale(scale)`: `pattern`'s atoms read as degrees of
 * `scale`, which replaces any scale an inner `.scale(...)` gave a note.
 */
export interface ScalePatternPayload {
    __kind: typeof SCALE_KIND;
    pattern: PatternPayload;
    scale: string;
}

/**
 * Wire shape for `pattern.trans.<mode>(rhs)`: `rhs`'s offsets added to
 * `pattern` — scale degrees on a scale pattern, or V/Oct semitones otherwise.
 */
export interface TransPatternPayload {
    __kind: typeof TRANS_KIND;
    pattern: PatternPayload;
    rhs: ParsedPatternPayload;
    mode: AlignmentMode;
}

function parsePayload(source: string): ParsedPatternPayload {
    const ast = parseMini(source);
    const all_spans = collectLeafSpans(ast);
    return { ast, source, all_spans };
}

/**
 * Where `arg`, given to the running pattern call as `name`, is written. A
 * number is a constant rather than a source of the pattern, so it has none.
 */
function sourceSpans(arg: number | string, name: string): PatternSpans {
    return typeof arg === 'string'
        ? [lookupArgumentSpan(captureSourceLocation(), name)]
        : [];
}

/** Build a `ScalePatternPayload` around `inner`. */
function makeScale(
    inner: PatternPayload,
    scale: string,
): Pattern<ScalePatternPayload> {
    if (typeof scale !== 'string') {
        throw new MiniParseError(
            `scale() expects a scale string, got ${typeof scale}`,
        );
    }
    return patternHandle(
        { __kind: SCALE_KIND, pattern: inner, scale },
        patternSpans(inner),
    );
}

/** `.trans` on the pattern `inner`. */
function transposer(inner: PatternPayload): Transpose {
    const apply = (
        mode: AlignmentMode,
        rhs: string,
        label: string,
    ): Pattern<TransPatternPayload> => {
        if (typeof rhs !== 'string') {
            throw new MiniParseError(
                `${label}() expects a string RHS, got ${typeof rhs}`,
            );
        }
        return patternHandle(
            {
                __kind: TRANS_KIND,
                pattern: inner,
                rhs: parsePayload(rhs),
                mode,
            },
            [...patternSpans(inner), ...sourceSpans(rhs, 'rhs')],
        );
    };

    // Bare invocation defaults to `.in` (strudel's default alignment).
    const builder = ((rhs: string) => apply('in', rhs, 'trans')) as Transpose;
    for (const mode of ALIGNMENT_MODES) {
        Object.defineProperty(builder, mode, {
            value: (rhs: string) => apply(mode, rhs, `trans.${mode}`),
        });
    }
    return builder;
}

// ─── $arrange ─────────────────────────────────────────────────────────

/** Discriminator string the Rust `SeqPatternSource` untagged enum matches. */
const ARRANGE_KIND = 'ArrangePattern' as const;

/** A pattern usable as an `$arrange` section (and as a `$cycle` argument). */
export type PatternPayload =
    | ParsedPattern
    | ScalePatternPayload
    | TransPatternPayload
    | ArrangePattern
    | FastPattern
    | SlowPattern
    | StructPattern
    | BeatPattern
    | GlidePattern
    | KitPattern;

/** One `[cycles, pattern]` tuple accepted by `$arrange`. */
export type ArrangeSectionArg = readonly [number, Pattern];

/**
 * Wire shape for one arrange section. `cycles` is a positive integer, or the
 * string `'Infinity'` for an infinite tail (JSON can't carry numeric infinity).
 * `pattern` is the embedded section payload — its fields already
 * match the Rust `SeqPatternSource` shape, so the object is embedded verbatim.
 */
export interface ArrangeSectionWire {
    cycles: number | 'Infinity';
    pattern: PatternPayload;
}

/**
 * Wire shape for an arrangement. Recognised by the Rust `SeqPatternSource`
 * untagged enum via `__kind === 'ArrangePattern'`.
 *
 * An `ArrangePattern` is itself a valid `$arrange` section and `$cycle`
 * argument, so arrangements nest.
 */
export interface ArrangePattern {
    __kind: typeof ARRANGE_KIND;
    sections: Array<ArrangeSectionWire>;
}

/**
 * Arrange multiple patterns over multiple cycles, mirroring Strudel's
 * `arrange`. Each argument is a `[cycles, pattern]` tuple: `pattern` (any
 * pattern, including a nested `$arrange(...)`) plays for `cycles` cycles,
 * and the sections play back-to-back, looping with period `Σ cycles`.
 *
 * Each scale-pattern section resolves through its own scale, so an
 * arrangement can switch keys between sections. Cycle counts must be positive
 * integers, except a single trailing section may use `Infinity` to loop forever
 * once reached (later sections would never play and are rejected).
 *
 * The result is a pattern like any other, so arrangements nest as sections
 * of another `$arrange(...)`.
 */
export function $arrange(
    ...sections: ArrangeSectionArg[]
): Pattern<ArrangePattern> {
    if (sections.length === 0) {
        throw new MiniParseError(
            '$arrange() requires at least one [cycles, pattern] section',
        );
    }

    const wireSections: ArrangeSectionWire[] = [];
    const spans: PatternSpans[number][] = [];
    let kit: string | undefined;

    sections.forEach((sectionArg, i) => {
        if (!Array.isArray(sectionArg) || sectionArg.length !== 2) {
            throw new MiniParseError(
                `$arrange() section ${i} must be a [cycles, pattern] tuple`,
            );
        }
        const [cyclesRaw, sectionPattern] = sectionArg;
        const pattern = patternPayload(sectionPattern);
        if (!isPatternPayload(pattern)) {
            throw new MiniParseError(
                `$arrange() section ${i}: pattern must be a $(...) or $arrange(...) value, ` +
                    `or a pattern method's result`,
            );
        }
        if (Object.keys(cycleSettings(pattern)).length > 0) {
            throw new MiniParseError(
                `$arrange() section ${i}: .playhead, .ribbon, .groove, .velocity, and .lanes set the sequencer that plays the whole arrangement, so call them ` +
                    'on the $arrange(...) result',
            );
        }

        const sectionKit = kitSymbols(pattern)?.join(' ') ?? '';
        if (i > 0 && sectionKit !== kit) {
            throw new MiniParseError(
                `$arrange() section ${i}: every section plays the same kit, or none does`,
            );
        }
        kit = sectionKit;

        if (typeof cyclesRaw !== 'number' || Number.isNaN(cyclesRaw)) {
            throw new MiniParseError(
                `$arrange() section ${i}: cycles must be a number, got ${typeof cyclesRaw}`,
            );
        }
        let cycles: number | 'Infinity';
        if (cyclesRaw === Infinity) {
            if (i !== sections.length - 1) {
                throw new MiniParseError(
                    '$arrange(): an Infinity section must be the last section ' +
                        '(sections after it can never play)',
                );
            }
            cycles = 'Infinity';
        } else if (!Number.isInteger(cyclesRaw) || cyclesRaw <= 0) {
            throw new MiniParseError(
                `$arrange() section ${i}: cycles must be a positive integer or Infinity, got ${cyclesRaw}`,
            );
        } else {
            cycles = cyclesRaw;
        }

        spans.push(...patternSpans(pattern));
        wireSections.push({ cycles, pattern });
    });

    return patternHandle(
        { __kind: ARRANGE_KIND, sections: wireSections },
        spans,
    );
}

// ─── .fast / .slow / .struct / .beat / .glide (modifiers on every pattern)

/** Discriminator strings the Rust `SeqPatternSource` untagged enum matches. */
const FAST_KIND = 'FastPattern' as const;
const SLOW_KIND = 'SlowPattern' as const;
const STRUCT_KIND = 'StructPattern' as const;
const BEAT_KIND = 'BeatPattern' as const;
const GLIDE_KIND = 'GlidePattern' as const;
const KIT_KIND = 'KitPattern' as const;

/**
 * What a patch script holds for a pattern whose wire payload is `T`: the
 * pattern methods, with the payload itself out of reach.
 */
export type Pattern<T extends PatternPayload = PatternPayload> =
    PatternMethods & { readonly [PAYLOAD]: T };

/**
 * The `.fast(...)` / `.slow(...)` / `.struct(...)` / `.beat(...)` /
 * `.glide(...)` methods of every pattern, mirroring Strudel.
 *
 * `.fast`/`.slow`: the factor is a constant (`2`) or a mini-notation number
 * pattern (`"2 4"` → ×2 then ×4 across the cycle). A non-positive factor
 * (`0` or negative) yields silence, matching the in-string `*` / `/`
 * operators.
 *
 * `.struct`: takes event timing from a boolean mini-notation pattern
 * (`"x ~ x x"`, `"1 0 1"`), sampling values from the source pattern. Falsy
 * (`0`) and rest (`~`) slots are silent.
 *
 * `.beat`: places the source value at beat `t` of a `div`-beat cycle,
 * silence elsewhere. `t` is typically a comma stack (`"0,7,10"` — one onset
 * per index) and wraps modulo `div`; a slot not fully inside the cycle
 * (negative `t`, or fractional `t` within `1` of the cycle end) is silent,
 * matching Strudel. Both arguments accept a constant number or a
 * mini-notation number pattern.
 *
 * `.glide`: gives each note a glide length in cycles. `$cycle` ramps its CV
 * from the previous pitch, starting that many cycles before the note's onset
 * and arriving on it. Sampled at each onset; `0` jumps. Accepts a constant
 * number or a mini-notation number pattern. An optional curve (default
 * `'linear'`) and mode (`'in'`, `'out'` or `'inOut'`, default `'in'`) shape
 * the ramp.
 *
 * `.scale`: reads the pattern's atoms as degrees of a scale.
 *
 * `.trans`: transposes the pattern — by scale degrees when scaled, or by
 * integer semitones in V/Oct otherwise.
 *
 * `.playhead` / `.ribbon` / `.groove` / `.velocity` / `.lanes`: set that
 * `$cycle` param of every `$cycle` that plays the pattern, unless the
 * `$cycle`'s own config sets it. The settings carry through every later
 * pattern method, and a later call replaces an earlier one.
 *
 * `.kit(symbols)`: plays the pattern's words as hits, each symbol on its own
 * lane. A kit has no pitch, so `.glide`, `.scale` and `.trans` refuse it, and
 * its lane count is fixed by its symbols so `.lanes` refuses it too.
 *
 * `.cycle(...rest)`: shorthand for `$cycle(pattern, ...rest)`, forwarding
 * every argument after the pattern to the `$cycle` factory. The `$cycle` it
 * makes is its own, apart from the one the pattern plays through as a
 * module.
 */
export interface PatternMethods {
    cycle(...rest: unknown[]): unknown;
    scale(scale: string): Pattern<ScalePatternPayload>;
    readonly trans: Transpose;
    fast(factor: number | string): Pattern<FastPattern>;
    slow(factor: number | string): Pattern<SlowPattern>;
    struct(boolPattern: string): Pattern<StructPattern>;
    beat(t: number | string, div: number | string): Pattern<BeatPattern>;
    glide(
        g: number | string,
        curve?: GlideCurve,
        mode?: GlideMode,
    ): Pattern<GlidePattern>;
    playhead(playhead: unknown): Pattern;
    ribbon(offset: number, length: number): Pattern;
    groove(groove: unknown): Pattern;
    velocity(velocity: unknown): Pattern;
    lanes(lanes: number): Pattern;
    kit(symbols?: readonly string[]): Pattern<KitPattern>;
}

/**
 * Wire shape for `pattern.fast(factor)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'FastPattern'`. `pattern` is
 * the wrapped pattern (any `PatternPayload`, so wrappers chain and nest). The
 * bare interface is the JSON wire shape; the builders return it behind a
 * `Pattern` handle.
 */
export interface FastPattern {
    __kind: typeof FAST_KIND;
    pattern: PatternPayload;
    /**
     * The speed factor. A bare `number` is a constant (`.fast(2)`) and is *not*
     * highlightable. A `ParsedPatternPayload` (`.fast("2 4")`) is its own
     * highlightable source whose active value lights up as it drives the speed.
     */
    factor: number | ParsedPatternPayload;
}

/** Wire shape for `pattern.slow(factor)` — the time-inverse of `FastPattern`. */
export interface SlowPattern {
    __kind: typeof SLOW_KIND;
    pattern: PatternPayload;
    /** See {@link FastPattern.factor}. */
    factor: number | ParsedPatternPayload;
}

/**
 * Wire shape for `pattern.struct(boolPattern)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'StructPattern'`.
 * `bool_pattern` is always a parsed mini-notation string and always its own
 * highlightable source.
 */
export interface StructPattern {
    __kind: typeof STRUCT_KIND;
    pattern: PatternPayload;
    bool_pattern: ParsedPatternPayload;
}

/**
 * Wire shape for `pattern.beat(t, div)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'BeatPattern'`. `t` and
 * `div` follow {@link FastPattern.factor}'s const-vs-pattern duality.
 */
export interface BeatPattern {
    __kind: typeof BEAT_KIND;
    pattern: PatternPayload;
    t: number | ParsedPatternPayload;
    div: number | ParsedPatternPayload;
}

/**
 * Wire shape for `pattern.glide(g, curve, mode)`. Recognised by the Rust `SeqPatternSource`
 * untagged enum via `__kind === 'GlidePattern'`. `length` follows
 * {@link FastPattern.factor}'s const-vs-pattern duality.
 */
export interface GlidePattern {
    __kind: typeof GLIDE_KIND;
    pattern: PatternPayload;
    length: number | ParsedPatternPayload;
    curve: GlideCurve;
    mode: GlideMode;
}

/**
 * Wire shape for `pattern.kit(symbols)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'KitPattern'`. `pattern`
 * has every word resolved to its symbol's lane, so the symbols only set how
 * many lanes the kit plays.
 */
export interface KitPattern {
    __kind: typeof KIT_KIND;
    pattern: PatternPayload;
    symbols: string[];
}

/** Build a `KitPattern` around `inner`. */
function makeKit(
    inner: PatternPayload,
    symbolsArg: readonly string[] = DEFAULT_KIT,
): Pattern<KitPattern> {
    const settings = cycleSettings(inner);
    if (settings.lanes !== undefined) {
        throw new MiniParseError(
            "a kit's lane count is fixed by its symbols, so .lanes cannot be used with .kit",
        );
    }
    const symbols = kitSymbolsArg(symbolsArg);
    // The resolved copy of `inner` is unregistered, so its settings come
    // from `inner` itself.
    return patternHandle(
        {
            __kind: KIT_KIND,
            pattern: resolveKit(inner, symbols),
            symbols,
        },
        patternSpans(inner),
        settings,
    );
}

/** Throw if `pattern` is a kit, which has no pitch for `method` to use. */
function pitched(pattern: PatternPayload, method: string): PatternPayload {
    if (kitSymbols(pattern)) {
        throw new MiniParseError(`a kit has no pitch for .${method}`);
    }
    return pattern;
}

/**
 * Build the wire payload for a numeric pattern-method argument (`.fast`/
 * `.slow` factor, `.beat` t/div, `.glide` length). A number is carried as a raw constant (not
 * a highlightable source); a string is parsed as full mini-notation (`"2 4"`,
 * `"<1 2>"`, …) into a `ParsedPatternPayload` that the Rust side lowers to a
 * `Pattern<Fraction>` and highlights.
 */
function factorPayload(
    arg: number | string,
    methodName: string,
): number | ParsedPatternPayload {
    if (typeof arg === 'number') {
        if (!Number.isFinite(arg)) {
            throw new MiniParseError(
                `${methodName}() expects a finite number, got ${arg}`,
            );
        }
        return arg;
    }
    return parsePayload(arg);
}

/** Build a `FastPattern` wrapper around `inner`. */
function makeFast(
    inner: PatternPayload,
    factor: number | string,
): Pattern<FastPattern> {
    return patternHandle(
        {
            __kind: FAST_KIND,
            pattern: inner,
            factor: factorPayload(factor, 'fast'),
        },
        [...patternSpans(inner), ...sourceSpans(factor, 'factor')],
    );
}

/** Build a `SlowPattern` wrapper around `inner`. */
function makeSlow(
    inner: PatternPayload,
    factor: number | string,
): Pattern<SlowPattern> {
    return patternHandle(
        {
            __kind: SLOW_KIND,
            pattern: inner,
            factor: factorPayload(factor, 'slow'),
        },
        [...patternSpans(inner), ...sourceSpans(factor, 'factor')],
    );
}

/** Throw unless `value` is one of `allowed`. */
function expectOneOf<T extends string>(
    value: unknown,
    allowed: ReadonlyArray<T>,
    what: string,
): T {
    if (!allowed.includes(value as T)) {
        throw new MiniParseError(
            `glide() ${what} must be one of ${allowed.map((a) => `'${a}'`).join(', ')}, got ${JSON.stringify(value)}`,
        );
    }
    return value as T;
}

/** Build a `GlidePattern` wrapper around `inner`. */
function makeGlide(
    inner: PatternPayload,
    g: number | string,
    curve: GlideCurve = 'linear',
    mode: GlideMode = 'in',
): Pattern<GlidePattern> {
    return patternHandle(
        {
            __kind: GLIDE_KIND,
            pattern: inner,
            length: factorPayload(g, 'glide'),
            curve: expectOneOf(curve, GLIDE_CURVES, 'curve'),
            mode: expectOneOf(mode, GLIDE_MODES, 'mode'),
        },
        [...patternSpans(inner), ...sourceSpans(g, 'g')],
    );
}

/** Build a `StructPattern` wrapper around `inner`. */
function makeStruct(
    inner: PatternPayload,
    boolPattern: string,
): Pattern<StructPattern> {
    if (typeof boolPattern !== 'string') {
        throw new MiniParseError(
            `struct() expects a mini-notation string, got ${typeof boolPattern}`,
        );
    }
    return patternHandle(
        {
            __kind: STRUCT_KIND,
            pattern: inner,
            bool_pattern: parsePayload(boolPattern),
        },
        [...patternSpans(inner), ...sourceSpans(boolPattern, 'boolPattern')],
    );
}

/** Build a `BeatPattern` wrapper around `inner`. */
function makeBeat(
    inner: PatternPayload,
    t: number | string,
    div: number | string,
): Pattern<BeatPattern> {
    return patternHandle(
        {
            __kind: BEAT_KIND,
            pattern: inner,
            t: factorPayload(t, 'beat'),
            div: factorPayload(div, 'beat'),
        },
        [
            ...patternSpans(inner),
            ...sourceSpans(t, 't'),
            ...sourceSpans(div, 'div'),
        ],
    );
}

/**
 * The pattern methods. No collection member takes one of these names, and all
 * but `groove`, `lanes` and `velocity` are reserved, so no module does either.
 */
export const PATTERN_METHODS = [
    'cycle',
    'fast',
    'slow',
    'struct',
    'beat',
    'glide',
    'scale',
    'trans',
    'playhead',
    'ribbon',
    'kit',
    'groove',
    'lanes',
    'velocity',
] as const;

/** Whether a `$cycle` has `name`, own or inherited, as a collection member. */
function isCollectionMember(name: string): boolean {
    if (name === 'constructor') {
        return false;
    }
    for (
        let proto: object | null = Collection.prototype;
        proto !== null && proto !== Object.prototype;
        proto = Object.getPrototypeOf(proto)
    ) {
        if (Object.hasOwn(proto, name)) {
            return true;
        }
    }
    return false;
}

/**
 * Whether `prop` reads through a pattern's `$cycle`: a collection member, its
 * lanes (`items`), a lane index, a named output (`_gate`) or iteration.
 */
function isCycleMember(prop: string | symbol): boolean {
    if (typeof prop === 'symbol') {
        return prop === Symbol.iterator;
    }
    return (
        prop === 'items' ||
        /^(0|[1-9]\d*)$/.test(prop) ||
        (prop.startsWith('_') && !prop.startsWith('__')) ||
        isCollectionMember(prop)
    );
}

/**
 * The value a patch script holds for the pattern `payload`: a proxy with the
 * pattern methods that otherwise is the pattern's `$cycle`. Reading a
 * collection member, or using the pattern where a signal belongs, makes that
 * `$cycle`. The payload is what crosses to the engine: `patternPayload` gives
 * it to host code, and the script cannot reach it.
 * `spans` are where its sources are written. A pattern method's result keeps
 * the `$cycle` settings of the pattern it wraps.
 */
function patternHandle<T extends PatternPayload>(
    pattern: T,
    spans: PatternSpans,
    settings: CycleSettings = 'pattern' in pattern
        ? cycleSettings(pattern.pattern)
        : {},
): Pattern<T> {
    const isKitLanes = (prop: string | symbol) =>
        prop === 'k' && kitSymbols(pattern) !== undefined;
    // The same wire payload under other settings is a pattern of its own,
    // with a `$cycle` of its own.
    const withSettings = (change: CycleSettings) =>
        patternHandle({ ...pattern }, spans, { ...settings, ...change });
    const methods = {
        beat: (t: number | string, div: number | string) =>
            makeBeat(pattern, t, div),
        cycle: (...rest: unknown[]) => makeCycle(pattern, rest),
        fast: (factor: number | string) => makeFast(pattern, factor),
        glide: (g: number | string, curve?: GlideCurve, mode?: GlideMode) =>
            makeGlide(pitched(pattern, 'glide'), g, curve, mode),
        groove: (groove: unknown) => withSettings({ groove }),
        kit: (symbols?: readonly string[]) => makeKit(pattern, symbols),
        lanes: (lanes: number) => {
            if (kitSymbols(pattern)) {
                throw new MiniParseError(
                    "a kit's lane count is fixed by its symbols, so .lanes cannot be used on a kit",
                );
            }
            return withSettings({ lanes });
        },
        playhead: (playhead: unknown) => withSettings({ playhead }),
        ribbon: (offset: number, length: number) =>
            withSettings({ ribbon: [offset, length] }),
        scale: (scale: string) => makeScale(pitched(pattern, 'scale'), scale),
        slow: (factor: number | string) => makeSlow(pattern, factor),
        struct: (boolPattern: string) => makeStruct(pattern, boolPattern),
        get trans(): Transpose {
            return transposer(pitched(pattern, 'trans'));
        },
        velocity: (velocity: unknown) => withSettings({ velocity }),
    } satisfies Record<(typeof PATTERN_METHODS)[number], unknown>;
    const handle = new Proxy(
        {},
        {
            get: (target, prop) => {
                if (Object.hasOwn(methods, prop)) {
                    return Reflect.get(methods, prop);
                }
                if (isCycleMember(prop) || isKitLanes(prop)) {
                    const cycle = cycleOf(pattern) as object;
                    const value: unknown = Reflect.get(cycle, prop, cycle);
                    return typeof value === 'function'
                        ? value.bind(cycle)
                        : value;
                }
                return Reflect.get(target, prop);
            },
            // Host code tells signals apart with `instanceof`, so a pattern
            // passes wherever a collection does.
            getPrototypeOf: () => Collection.prototype,
            // A pattern takes no properties of the script's.
            set: () => false,
            has: (target, prop) =>
                Object.hasOwn(methods, prop) ||
                isCycleMember(prop) ||
                isKitLanes(prop) ||
                Reflect.has(target, prop),
        },
    ) as Pattern<T>;
    registerPattern(handle, pattern, spans, settings);
    return handle;
}

// `Located` is re-exported for tests that hand-construct ASTs.
export type { AtomValue, Located };
