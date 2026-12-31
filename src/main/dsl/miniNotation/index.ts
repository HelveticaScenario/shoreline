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

import type { SourceSpan } from '@shoreline/lang';
import type { PianorollConfig } from '../../../shared/dsl/pianorollTypes';
import type { AtomValue, MiniAST, ParsedPattern, Located } from './ast';
import { collectLeafSpans } from './collectLeafSpans';
import {
    DEFAULT_KIT,
    kitLane,
    kitLanes,
    kitSymbols,
    kitSymbolsArg,
    resolveKit,
} from './kit';
import { MiniParseError, parseMini } from './parser';
import { ALIGNMENT_MODES, type AlignmentMode } from '../alignmentModes';
import { captureSourceLocation } from '../captureSourceLocation';
import { lookupArgumentSpan } from '../factories';
import { Collection, type ScopeConfig } from '../GraphBuilder';
import {
    type CycleSettings,
    cycleOf,
    cycleSettings,
    isPatternPayload,
    makeCycle,
    type PAYLOAD,
    patternPayload,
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
 * during patch-graph deserialization. It also embeds an `argument_span`
 * captured from the call site so that editor highlighting follows the
 * pattern through `const` indirections.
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
    const ast: MiniAST = parseMini(text);
    const all_spans = collectLeafSpans(ast);
    const sourceLocation = captureSourceLocation();
    const argument_span = lookupArgumentSpan(sourceLocation, 'source');
    const pattern: ParsedPattern = {
        __kind: 'ParsedPattern',
        ast,
        source: text,
        all_spans,
    };
    if (argument_span) {
        pattern.argument_span = argument_span;
    }
    return patternHandle(pattern);
}

/** The strings array a tag function receives: an array carrying `raw`. */
function isTemplateStrings(value: unknown): value is TemplateStringsArray {
    return (
        Array.isArray(value) && Array.isArray((value as { raw?: unknown }).raw)
    );
}

/** The mini-notation factory: `$(source)` or `` $`source` ``. */
export const $ = $Impl;

// ─── .scale / .trans / .shift ───────────────────────────────────────────

/** Discriminator strings the Rust `SeqPatternSource` untagged enum matches. */
const SCALE_KIND = 'ScalePattern' as const;
const TRANS_KIND = 'TransPattern' as const;
const SHIFT_KIND = 'ShiftPattern' as const;

/**
 * A parsed mini-notation source: a `ParsedPattern` without its kind and
 * call-site span. A string given to a pattern method (`.trans` RHS, `.fast`
 * factor, …) is carried as one.
 */
export interface ParsedPatternPayload {
    ast: MiniAST;
    source: string;
    all_spans: Array<[number, number]>;
}

/** A pattern given to a pattern method: a string's, or a pattern object's own. */
export type PatternArgumentPayload = ParsedPatternPayload | PatternPayload;

/** What a pattern method takes for a pattern: mini-notation or a pattern. */
export type PatternArgument = string | Pattern;

/** What a pattern method takes for a number, constant or patterned. */
export type NumberArgument = number | PatternArgument;

/** A pattern method that is callable, with a method for each alignment mode. */
type Aligned<Arg, P extends PatternPayload> = ((arg: Arg) => Pattern<P>) & {
    [M in AlignmentMode]: (arg: Arg) => Pattern<P>;
};

export type Transpose = Aligned<PatternArgument, TransPatternPayload>;
export type Shift = Aligned<NumberArgument, ShiftPatternPayload>;

/**
 * Wire shape for `pattern.scale(scale)`: `pattern`'s atoms read as degrees of
 * `scale`, which replaces any scale an inner `.scale(...)` gave a note.
 * `argument_spans` is the wrapped pattern's.
 */
export interface ScalePatternPayload {
    __kind: typeof SCALE_KIND;
    pattern: PatternPayload;
    scale: string;
    argument_spans: Array<SourceSpan>;
}

/**
 * Wire shape for `pattern.trans.<mode>(rhs)`: `rhs`'s offsets added to
 * `pattern` — scale degrees on a scale pattern, or V/Oct semitones otherwise.
 * `argument_spans` is the wrapped pattern's, then the RHS's.
 */
export interface TransPatternPayload {
    __kind: typeof TRANS_KIND;
    pattern: PatternPayload;
    rhs: PatternArgumentPayload;
    mode: AlignmentMode;
    argument_spans: Array<SourceSpan>;
}

/**
 * Wire shape for `pattern.shift.<mode>(volts)`: `volts` added to each note of
 * `pattern`. `volts` follows {@link FastPattern.factor}'s const-vs-pattern
 * duality and, as a pattern, appends its spans after the wrapped pattern's.
 */
export interface ShiftPatternPayload {
    __kind: typeof SHIFT_KIND;
    pattern: PatternPayload;
    volts: number | PatternArgumentPayload;
    mode: AlignmentMode;
    argument_spans: Array<SourceSpan>;
}

function parsePayload(source: string): ParsedPatternPayload {
    const ast = parseMini(source);
    const all_spans = collectLeafSpans(ast);
    return { ast, source, all_spans };
}

/** A pattern method's argument on the wire, with the spans of its sources. */
interface WireArgument<T> {
    value: T;
    spans: SourceSpan[];
}

/**
 * The pattern argument `argName` of the running `.method(...)` call. A string
 * is parsed, and its span is the literal's at the call; a pattern object keeps
 * its own payload and spans.
 */
function patternArgument(
    arg: unknown,
    method: string,
    argName: string,
    expected = 'a mini-notation string or a pattern',
): WireArgument<PatternArgumentPayload> {
    if (typeof arg === 'string') {
        const span = lookupArgumentSpan(captureSourceLocation(), argName);
        return {
            value: parsePayload(arg),
            spans: [span ?? { start: 0, end: 0 }],
        };
    }
    const payload = patternPayload(arg);
    if (!isPatternPayload(payload)) {
        throw new MiniParseError(
            `${method}() expects ${expected}, got ${typeof arg}`,
        );
    }
    const [setting] = Object.keys(cycleSettings(payload));
    if (setting !== undefined) {
        throw new MiniParseError(
            `${method}() cannot take a pattern with .${setting}, which sets the sequencer that plays it. ` +
                `Name the pattern, or its kit, before calling .${setting} and give that to .${method}`,
        );
    }
    return { value: payload, spans: patternSpans(payload) };
}

/**
 * The number argument `argName` of the running `.method(...)` call: a
 * constant, which has no source to highlight, or a pattern of numbers.
 */
function numberArgument(
    arg: unknown,
    method: string,
    argName: string,
): WireArgument<number | PatternArgumentPayload> {
    if (typeof arg !== 'number') {
        return patternArgument(
            arg,
            method,
            argName,
            'a number, a mini-notation string or a pattern',
        );
    }
    if (!Number.isFinite(arg)) {
        throw new MiniParseError(
            `${method}() expects a finite number, got ${arg}`,
        );
    }
    return { value: arg, spans: [] };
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
    return patternHandle({
        __kind: SCALE_KIND,
        pattern: inner,
        scale,
        argument_spans: patternSpans(inner),
    });
}

/**
 * The method `name` with its alignment modes, each calling `apply`. Called
 * bare, it is `.in`, Strudel's default alignment.
 */
function aligned<Arg, P extends PatternPayload>(
    name: string,
    apply: (mode: AlignmentMode, arg: Arg, method: string) => Pattern<P>,
): Aligned<Arg, P> {
    const builder = (arg: Arg) => apply('in', arg, name);
    for (const mode of ALIGNMENT_MODES) {
        Object.defineProperty(builder, mode, {
            value: (arg: Arg) => apply(mode, arg, `${name}.${mode}`),
        });
    }
    return builder as Aligned<Arg, P>;
}

/** `.trans` on the pattern `inner`. */
function transposer(inner: PatternPayload): Transpose {
    return aligned('trans', (mode, arg, method) => {
        const rhs = patternArgument(arg, method, 'rhs');
        return patternHandle({
            __kind: TRANS_KIND,
            pattern: inner,
            rhs: rhs.value,
            mode,
            argument_spans: [...patternSpans(inner), ...rhs.spans],
        });
    });
}

/** `.shift` on the pattern `inner`. */
function shifter(inner: PatternPayload): Shift {
    return aligned('shift', (mode, arg, method) => {
        const volts = numberArgument(arg, method, 'volts');
        return patternHandle({
            __kind: SHIFT_KIND,
            pattern: inner,
            volts: volts.value,
            mode,
            argument_spans: [...patternSpans(inner), ...volts.spans],
        });
    });
}

// ─── $arrange ─────────────────────────────────────────────────────────

/** Discriminator string the Rust `SeqPatternSource` untagged enum matches. */
const ARRANGE_KIND = 'ArrangePattern' as const;

/** A pattern usable as an `$arrange` section (and as a `$cycle` argument). */
export type PatternPayload =
    | ParsedPattern
    | ScalePatternPayload
    | TransPatternPayload
    | ShiftPatternPayload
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
 * untagged enum via `__kind === 'ArrangePattern'`. `argument_spans` is the flat
 * per-source span list (sections in order, sources within each section in
 * order) that `$cycle`'s factory maps to `pattern.0`, `pattern.1`, … for editor
 * highlighting — matching the flat `per_source` order the Rust side builds.
 *
 * An `ArrangePattern` is itself a valid `$arrange` section and `$cycle`
 * argument, so arrangements nest.
 */
export interface ArrangePattern {
    __kind: typeof ARRANGE_KIND;
    sections: Array<ArrangeSectionWire>;
    argument_spans: Array<SourceSpan>;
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
    const argument_spans: SourceSpan[] = [];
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

        const sectionKit = kitSymbols(pattern)?.join(' ');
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

        // Collect each section's flat argument spans in order so the factory can
        // map them to `pattern.0`, `pattern.1`, … (mirroring the Rust per_source).
        argument_spans.push(...patternSpans(pattern));
        wireSections.push({ cycles, pattern });
    });

    return patternHandle({
        __kind: ARRANGE_KIND,
        sections: wireSections,
        argument_spans,
    });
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
 * Every pattern argument below is a mini-notation string or a pattern object.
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
 * `.shift`: adds volts to each note, after its scale. The volts are a constant
 * number or a mini-notation number pattern, aligned as `.trans` aligns its own.
 *
 * `.playhead` / `.ribbon` / `.groove` / `.velocity` / `.lanes`: set that
 * `$cycle` param of every `$cycle` that plays the pattern, unless the
 * `$cycle`'s own config sets it. The settings carry through every later
 * pattern method, and a later call replaces an earlier one.
 *
 * `.kit(symbols)`: plays the pattern's words as hits, each symbol on its own
 * lane. A kit has no pitch, so `.glide`, `.scale`, `.trans` and `.shift` refuse
 * it, and its lane count is fixed by its symbols so `.lanes` refuses it too.
 * `.k.bd` is the pattern of one symbol's hits.
 *
 * `.pianoroll(config)`: draws the notes of the pattern as it stands at the
 * call, and gives back the pattern itself.
 *
 * `.scope(config)`: draws the signal of the pattern's `$cycle`, and gives back
 * the pattern, played by that same `$cycle`.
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
    readonly shift: Shift;
    fast(factor: NumberArgument): Pattern<FastPattern>;
    slow(factor: NumberArgument): Pattern<SlowPattern>;
    struct(boolPattern: PatternArgument): Pattern<StructPattern>;
    beat(t: NumberArgument, div: NumberArgument): Pattern<BeatPattern>;
    glide(
        g: NumberArgument,
        curve?: GlideCurve,
        mode?: GlideMode,
    ): Pattern<GlidePattern>;
    playhead(playhead: unknown): Pattern;
    ribbon(offset: number, length: number): Pattern;
    groove(groove: unknown): Pattern;
    velocity(velocity: unknown): Pattern;
    lanes(lanes: number): Pattern;
    kit(symbols?: readonly string[]): Pattern<KitPattern>;
    pianoroll(config?: PianorollConfig): this;
    scope(config?: ScopeConfig): this;
}

/**
 * Wire shape for `pattern.fast(factor)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'FastPattern'`. `pattern` is
 * the wrapped pattern (any `PatternPayload`, so wrappers chain and nest);
 * `argument_spans` is the wrapped pattern's flat per-source span list, then the
 * factor's when the factor is a pattern. The bare interface is the
 * JSON wire shape; the builders return it behind a `Pattern` handle.
 */
export interface FastPattern {
    __kind: typeof FAST_KIND;
    pattern: PatternPayload;
    /**
     * The speed factor. A bare `number` is a constant (`.fast(2)`) and is *not*
     * highlightable. A pattern (`.fast("2 4")`) brings its own highlightable
     * sources, whose active value lights up as it drives the speed.
     */
    factor: number | PatternArgumentPayload;
    argument_spans: Array<SourceSpan>;
}

/** Wire shape for `pattern.slow(factor)` — the time-inverse of `FastPattern`. */
export interface SlowPattern {
    __kind: typeof SLOW_KIND;
    pattern: PatternPayload;
    /** See {@link FastPattern.factor}. */
    factor: number | PatternArgumentPayload;
    argument_spans: Array<SourceSpan>;
}

/**
 * Wire shape for `pattern.struct(boolPattern)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'StructPattern'`.
 * `bool_pattern`'s spans follow the wrapped pattern's.
 */
export interface StructPattern {
    __kind: typeof STRUCT_KIND;
    pattern: PatternPayload;
    bool_pattern: PatternArgumentPayload;
    argument_spans: Array<SourceSpan>;
}

/**
 * Wire shape for `pattern.beat(t, div)`. Recognised by the Rust
 * `SeqPatternSource` untagged enum via `__kind === 'BeatPattern'`. `t` and
 * `div` follow {@link FastPattern.factor}'s const-vs-pattern duality; pattern
 * arguments append their spans after the wrapped pattern's (t first, then
 * div — matching the Rust `per_source` order).
 */
export interface BeatPattern {
    __kind: typeof BEAT_KIND;
    pattern: PatternPayload;
    t: number | PatternArgumentPayload;
    div: number | PatternArgumentPayload;
    argument_spans: Array<SourceSpan>;
}

/**
 * Wire shape for `pattern.glide(g, curve, mode)`. Recognised by the Rust `SeqPatternSource`
 * untagged enum via `__kind === 'GlidePattern'`. `length` follows
 * {@link FastPattern.factor}'s const-vs-pattern duality and, as a pattern,
 * appends its spans after the wrapped pattern's.
 */
export interface GlidePattern {
    __kind: typeof GLIDE_KIND;
    pattern: PatternPayload;
    length: number | PatternArgumentPayload;
    curve: GlideCurve;
    mode: GlideMode;
    argument_spans: Array<SourceSpan>;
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
    argument_spans: Array<SourceSpan>;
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
            argument_spans: patternSpans(inner),
        },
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
 * A pattern's flat per-source argument spans, in the order the Rust side
 * flattens `per_source`: of each `$arrange` section, and of the pattern a
 * pattern method wraps.
 */
function patternSpans(pattern: PatternPayload): SourceSpan[] {
    return 'argument_spans' in pattern
        ? pattern.argument_spans
        : [pattern.argument_span ?? { start: 0, end: 0 }];
}

/** Build a `FastPattern` wrapper around `inner`. */
function makeFast(
    inner: PatternPayload,
    factorArg: NumberArgument,
): Pattern<FastPattern> {
    const factor = numberArgument(factorArg, 'fast', 'factor');
    return patternHandle({
        __kind: FAST_KIND,
        pattern: inner,
        factor: factor.value,
        argument_spans: [...patternSpans(inner), ...factor.spans],
    });
}

/** Build a `SlowPattern` wrapper around `inner`. */
function makeSlow(
    inner: PatternPayload,
    factorArg: NumberArgument,
): Pattern<SlowPattern> {
    const factor = numberArgument(factorArg, 'slow', 'factor');
    return patternHandle({
        __kind: SLOW_KIND,
        pattern: inner,
        factor: factor.value,
        argument_spans: [...patternSpans(inner), ...factor.spans],
    });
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
    g: NumberArgument,
    curve: GlideCurve = 'linear',
    mode: GlideMode = 'in',
): Pattern<GlidePattern> {
    const length = numberArgument(g, 'glide', 'g');
    return patternHandle({
        __kind: GLIDE_KIND,
        pattern: inner,
        length: length.value,
        curve: expectOneOf(curve, GLIDE_CURVES, 'curve'),
        mode: expectOneOf(mode, GLIDE_MODES, 'mode'),
        argument_spans: [...patternSpans(inner), ...length.spans],
    });
}

/** Build a `StructPattern` wrapper around `inner`. */
function makeStruct(
    inner: PatternPayload,
    boolPattern: PatternArgument,
): Pattern<StructPattern> {
    const steps = patternArgument(boolPattern, 'struct', 'boolPattern');
    return patternHandle({
        __kind: STRUCT_KIND,
        pattern: inner,
        bool_pattern: steps.value,
        argument_spans: [...patternSpans(inner), ...steps.spans],
    });
}

/** Build a `BeatPattern` wrapper around `inner`. */
function makeBeat(
    inner: PatternPayload,
    tArg: NumberArgument,
    divArg: NumberArgument,
): Pattern<BeatPattern> {
    const t = numberArgument(tArg, 'beat', 't');
    const div = numberArgument(divArg, 'beat', 'div');
    return patternHandle({
        __kind: BEAT_KIND,
        pattern: inner,
        t: t.value,
        div: div.value,
        // Ordered as the Rust `per_source` is: inner sources, t, then div.
        argument_spans: [...patternSpans(inner), ...t.spans, ...div.spans],
    });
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
    'shift',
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
 * `.pianoroll` draws that `$cycle` and gives back this same handle; `.scope`
 * draws it and gives back a handle on the same notes and the same `$cycle`.
 * A pattern method's result keeps the `$cycle` settings of the pattern it
 * wraps. `playedBy` is as `registerPattern` takes it.
 */
function patternHandle<T extends PatternPayload>(
    pattern: T,
    settings: CycleSettings = 'pattern' in pattern
        ? cycleSettings(pattern.pattern)
        : {},
    playedBy?: () => unknown,
): Pattern<T> {
    const symbols = kitSymbols(pattern);
    /** A kit's `.k`: each symbol's hits, heard on their lane of the kit's `$cycle`. */
    const k =
        symbols &&
        kitLanes(symbols, (lane) =>
            patternHandle(
                kitLane(pattern, lane),
                settings,
                () => (cycleOf(pattern) as Record<number, unknown>)[lane],
            ),
        );
    // The same wire payload under other settings is a pattern of its own,
    // with a `$cycle` of its own.
    const withSettings = (change: CycleSettings) =>
        patternHandle({ ...pattern }, { ...settings, ...change });
    const methods = {
        beat: (t: NumberArgument, div: NumberArgument) =>
            makeBeat(pattern, t, div),
        cycle: (...rest: unknown[]) => makeCycle(pattern, rest),
        fast: (factor: NumberArgument) => makeFast(pattern, factor),
        glide: (g: NumberArgument, curve?: GlideCurve, mode?: GlideMode) =>
            makeGlide(pitched(pattern, 'glide'), g, curve, mode),
        groove: (groove: unknown) => withSettings({ groove }),
        kit: (named?: readonly string[]) => makeKit(pattern, named),
        lanes: (lanes: number) => {
            if (symbols) {
                throw new MiniParseError(
                    "a kit's lane count is fixed by its symbols, so .lanes cannot be used on a kit",
                );
            }
            return withSettings({ lanes });
        },
        // The collection's own hands back the `$cycle`; a pattern stays one.
        pianoroll: (config?: PianorollConfig) => {
            (cycleOf(pattern) as Collection).pianoroll(config);
            return handle;
        },
        playhead: (playhead: unknown) => withSettings({ playhead }),
        ribbon: (offset: number, length: number) =>
            withSettings({ ribbon: [offset, length] }),
        // A scope draws the output its own result is first plugged in as, so
        // that result is a pattern apart, played by the scoped `$cycle`.
        scope: (config?: ScopeConfig) => {
            const scoped = (cycleOf(pattern) as Collection).scope(config);
            return patternHandle({ ...pattern }, settings, () => scoped);
        },
        scale: (scale: string) => makeScale(pitched(pattern, 'scale'), scale),
        get shift(): Shift {
            return shifter(pitched(pattern, 'shift'));
        },
        slow: (factor: NumberArgument) => makeSlow(pattern, factor),
        struct: (boolPattern: PatternArgument) =>
            makeStruct(pattern, boolPattern),
        get trans(): Transpose {
            return transposer(pitched(pattern, 'trans'));
        },
        velocity: (velocity: unknown) => withSettings({ velocity }),
        ...(k && { k }),
    } satisfies Record<
        (typeof PATTERN_METHODS)[number] | 'pianoroll' | 'scope',
        unknown
    >;
    const handle: Pattern<T> = new Proxy(
        {},
        {
            get: (target, prop) => {
                if (Object.hasOwn(methods, prop)) {
                    return Reflect.get(methods, prop);
                }
                if (isCycleMember(prop)) {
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
                Reflect.has(target, prop),
        },
    ) as Pattern<T>;
    registerPattern(handle, pattern, settings, playedBy);
    return handle;
}

// `Located` is re-exported for tests that hand-construct ASTs.
export type { AtomValue, Located };
