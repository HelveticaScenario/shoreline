/**
 * TypeScript mirror of the Rust `MiniAST` type family in
 * `crates/modular_pattern/src/mini/ast.rs`.
 *
 * The JSON shape matches serde's default (externally-tagged) representation
 * so the Rust side can `Deserialize` these objects directly from the
 * `$cycle` pattern params carried in the patch graph.
 *
 * Tuple variants like `Pure(Located<AtomValue>)` serialize as
 * `{ "Pure": { "node": ..., "span": ... } }`. Struct variants like
 * `Euclidean { pattern, pulses, steps, rotation }` serialize as
 * `{ "Euclidean": { "pattern": ..., "pulses": ..., ... } }`. Enum variants
 * with multiple positional fields serialize as a tuple (array) payload, so
 * `Fast(Box<MiniAST>, Box<MiniASTF64>)` becomes `{ "Fast": [ast, factor] }`.
 *
 * `Sequence(Vec<(MiniAST, Option<f64>)>)` serializes as
 * `{ "Sequence": [[child, weight | null], ...] }`.
 */

import type { SourceSpan } from '@shoreline/lang';

/** A value with its place in the pattern's text. */
export interface Located<T> {
    node: T;
    span: SourceSpan;
}

/** Atomic value types that survive `$()` parsing. */
export type AtomValue =
    | { Number: number }
    | { Hz: number }
    | {
          Note: {
              /** Single lowercase letter 'a'..'g'. */
              letter: string;
              /** '#' for sharp, 'b' for flat, or null. */
              accidental: string | null;
              /** Octave integer or null when not specified. */
              octave: number | null;
          };
      }
    /**
     * A chord on a root note (`c3:M7`). `chord` is the chord symbol after the
     * colon.
     */
    | {
          Chord: {
              letter: string;
              accidental: string | null;
              octave: number | null;
              chord: string;
          };
      }
    /**
     * A scale on a root note (`d(dorian)`). `scale` is the scale between the
     * parentheses, trimmed.
     */
    | {
          Scale: {
              letter: string;
              accidental: string | null;
              octave: number | null;
              scale: string;
          };
      }
    /**
     * The `x` structure marker (serde unit variant, so a bare string). Only
     * meaningful in `.struct(...)` boolean patterns.
     */
    | 'Truthy'
    /**
     * A number with trailing `+`/`-` marks (`2+`, `4--`): `semitones` is the
     * signed count. Only scale patterns accept it, applying the semitones
     * after the degree resolves through the scale.
     */
    | { Altered: { value: number; semitones: number } };

/**
 * A value atom. `span` covers the value without its velocity, so the
 * playing-note highlight stays on the value.
 */
export interface Atom extends Located<AtomValue> {
    /** The `'` velocity, 0–100; absent plays at full velocity. */
    velocity?: number;
}

/** Top-level AST node. */
export type MiniAST =
    | { Pure: Atom }
    | { Rest: SourceSpan }
    | { List: Located<MiniAST[]> }
    | { Sequence: Array<[MiniAST, number | null]> }
    | { FastCat: Array<[MiniAST, number | null]> }
    | { SlowCat: Array<[MiniAST, number | null]> }
    | { Stack: MiniAST[] }
    | { RandomChoice: [MiniAST[], number] }
    | { Fast: [MiniAST, MiniASTF64] }
    | { Slow: [MiniAST, MiniASTF64] }
    | { Replicate: [MiniAST, number] }
    | { Degrade: [MiniAST, number | null, number] }
    /**
     * `[…]'n` or `<…>'n`: velocity 0–100 for every note inside that its own
     * atom or an inner group doesn't mark.
     */
    | { Velocity: [MiniAST, number] }
    | {
          Euclidean: {
              pattern: MiniAST;
              pulses: MiniASTU32;
              steps: MiniASTU32;
              rotation: MiniASTI32 | null;
          };
      }
    | {
          Polymeter: {
              children: MiniAST[];
              steps_per_cycle: MiniASTF64 | null;
          };
      };

/** AST specialized for `f64`-valued modifier arguments (fast/slow factors). */
export type MiniASTF64 =
    | { Pure: Located<number> }
    | { Rest: SourceSpan }
    | { List: Located<MiniASTF64[]> }
    | { Sequence: Array<[MiniASTF64, number | null]> }
    | { FastCat: Array<[MiniASTF64, number | null]> }
    | { SlowCat: Array<[MiniASTF64, number | null]> }
    | { Stack: MiniASTF64[] }
    | { RandomChoice: [MiniASTF64[], number] }
    | { Fast: [MiniASTF64, MiniASTF64] }
    | { Slow: [MiniASTF64, MiniASTF64] }
    | { Replicate: [MiniASTF64, number] }
    | { Degrade: [MiniASTF64, number | null, number] }
    | {
          Euclidean: {
              pattern: MiniASTF64;
              pulses: MiniASTU32;
              steps: MiniASTU32;
              rotation: MiniASTI32 | null;
          };
      }
    | {
          Polymeter: {
              children: MiniASTF64[];
              steps_per_cycle: MiniASTF64 | null;
          };
      };

/** AST specialized for `u32`-valued modifier arguments (euclidean pulses/steps). */
export type MiniASTU32 =
    | { Pure: Located<number> }
    | { Rest: SourceSpan }
    | { List: Located<MiniASTU32[]> }
    | { Sequence: Array<[MiniASTU32, number | null]> }
    | { FastCat: Array<[MiniASTU32, number | null]> }
    | { SlowCat: Array<[MiniASTU32, number | null]> }
    | { Stack: MiniASTU32[] }
    | { RandomChoice: [MiniASTU32[], number] }
    | { Fast: [MiniASTU32, MiniASTF64] }
    | { Slow: [MiniASTU32, MiniASTF64] }
    | { Replicate: [MiniASTU32, number] }
    | { Degrade: [MiniASTU32, number | null, number] }
    | {
          Euclidean: {
              pattern: MiniASTU32;
              pulses: MiniASTU32;
              steps: MiniASTU32;
              rotation: MiniASTI32 | null;
          };
      }
    | {
          Polymeter: {
              children: MiniASTU32[];
              steps_per_cycle: MiniASTF64 | null;
          };
      };

/** AST specialized for `i32`-valued modifier arguments (euclidean rotation). */
export type MiniASTI32 =
    | { Pure: Located<number> }
    | { Rest: SourceSpan }
    | { List: Located<MiniASTI32[]> }
    | { Sequence: Array<[MiniASTI32, number | null]> }
    | { FastCat: Array<[MiniASTI32, number | null]> }
    | { SlowCat: Array<[MiniASTI32, number | null]> }
    | { Stack: MiniASTI32[] }
    | { RandomChoice: [MiniASTI32[], number] }
    | { Fast: [MiniASTI32, MiniASTF64] }
    | { Slow: [MiniASTI32, MiniASTF64] }
    | { Replicate: [MiniASTI32, number] }
    | { Degrade: [MiniASTI32, number | null, number] }
    | {
          Euclidean: {
              pattern: MiniASTI32;
              pulses: MiniASTU32;
              steps: MiniASTU32;
              rotation: MiniASTI32 | null;
          };
      }
    | {
          Polymeter: {
              children: MiniASTI32[];
              steps_per_cycle: MiniASTF64 | null;
          };
      };

/** `$()` output — a parsed pattern with source + pre-computed leaf spans. */
export interface ParsedPattern {
    __kind: 'ParsedPattern';
    ast: MiniAST;
    source: string;
    all_spans: [number, number][];
    /**
     * Document span of the literal `$()` parsed (outer quotes included).
     * Module factories receiving this `ParsedPattern` use this span as the
     * `argument_spans` entry for whatever param the pattern was passed as,
     * so pattern highlighting stays attached to the original `$(...)` call
     * site regardless of how many `const` indirections sit between the two.
     * `undefined` when `$()` was called outside a tracked DSL source file.
     */
    argument_span?: { start: number; end: number };
}
