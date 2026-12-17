import type { PatchDialect } from '@shoreline/lang';
import {
    KEYFRAME_CURVE_DECLARATION,
    KEYFRAME_DECLARATION,
} from '../keyframeTypes';
import { declared, type LibText } from './libText';

/** The values a module input takes: notes, signals, warps, curves and buffers. */
export function valueTypeDeclarations(
    dialect: PatchDialect = 'sl',
): readonly LibText[] {
    const patternLink =
        dialect === 'sl2' ? '{@link Pattern}' : '{@link $cycle}';
    return [
        declared(
            'NoteNames',
            `type NoteNames = "a" | "A" | "b" | "B" | "c" | "C" | "d" | "D" | "e" | "E" | "f" | "F" | "g" | "G"`,
        ),
        declared('Accidental', `type Accidental = "" | "#" | "b"`),
        declared(
            'Note',
            `type Note = \`\${NoteNames}\${Accidental}\${number | ''}\``,
        ),
        declared('HZ', `type HZ = \`\${number}hz\` | \`\${number}Hz\``),
        declared(
            'Chord',
            `/**
 * A chord: a {@link Note}, a colon and a chord symbol, one lane per note,
 * lowest first. The symbol is the one patterns use (see ${patternLink}).
 * @example chord: $saw("c3:M7")        // four lanes: C3, E3, G3, B3
 * @example chord: $saw("eb:m7^1%")     // first inversion, just intonation
 */
type Chord = \`\${Note}:\${string}\``,
        ),
        declared(
            'Scale',
            `/**
 * A scale: a {@link Note} with a scale in parentheses, one lane per note,
 * lowest first, written as in a pattern (see ${patternLink}).
 * @example scale: $saw("d3(dorian)")       // seven lanes
 * @example scale: $saw("c(0 2 4 7 9)")     // your own scale, in semitones
 */
type Scale = \`\${Note}(\${string})\``,
        ),
        ...VALUE_TYPES_REST,
    ];
}

const VALUE_TYPES_REST: readonly LibText[] = [
    declared(
        'CaseVariants',
        `type CaseVariants<T extends string> = 
  | Lowercase<T>
  | Uppercase<T>
  | Capitalize<T>;`,
    ),
    declared(
        'ModeString',
        `type ModeString =
  | "M"
  | "m"
  | CaseVariants<
      | "major" | "maj" | "ionian"
      | "minor" | "min" | "aeolian"
      | "dorian" | "phrygian" | "lydian" | "mixolydian" | "locrian"
      | "harmonic minor" | "harmonicminor" | "har minor"
      | "melodic minor" | "melodicminor" | "mel minor"
      | "pentatonic major" | "pentatonic maj" | "pent major" | "pent maj"
      | "pentatonic minor" | "pentatonic min" | "pent minor" | "pent min"
      | "blues" | "whole tone" | "wholetone" | "chromatic"
    >;`,
    ),
    declared(
        'ScaleSpec',
        `/**
 * A scale or chord spec for a pattern's \`.scale(...)\`, written as a signal
 * literal is: a root note (optional octave, default 4), then a scale in
 * \`()\` or a colon and a chord symbol.
 *
 * | Form | Example | Meaning |
 * |------|---------|---------|
 * | \`root(scale)\` | \`"C(major)"\`, \`"D3(dorian)"\` | Named scale |
 * | \`root(intervals)\` | \`"C(0 3 7 10)"\` | Semitones from the root, reduced to one octave |
 * | \`root(tuning)\` | \`"C(just)"\`, \`"A(pythag)"\`, \`"c(chromatic)"\` | All 12 steps in a tuning |
 * | \`root(tuning intervals)\` | \`"C(just 0 4 7)"\` | Custom intervals in a non-equal tuning |
 * | \`root:chord\` | \`"c:M7"\`, \`"f#2:m9"\` | Chord; extensions keep their register |
 * | \`root:chord^N\` | \`"c:M7^1"\` | Raises the lowest N notes an octave |
 * | \`root:chord%\` | \`"c:M%"\` | Chord in just intonation |
 *
 * Scale names: major/maj/ionian/M, minor/min/aeolian/m, dorian, phrygian,
 * lydian, mixolydian, locrian, harmonic minor, melodic minor, pentatonic
 * major/minor, blues, whole tone, chromatic.
 *
 * Chords are the chord symbols a pattern takes after a colon (\`M\`, \`m\`,
 * \`dim\`, \`aug\`, \`h7\`, \`7\`, \`M7\`, \`m9\`, \`7b9\`, \`sus4\`, \`add9\`, …).
 */
type ScaleSpec = \`\${string}(\${string})\` | \`\${string}:\${string}\`;`,
    ),
    declared('OrArray', `type OrArray<T> = T | T[];`),
    declared(
        'ElementsOf',
        `/**
 * Extracts the element types from a tuple of arrays.
 * Used as the return type of {@link $cartesian} to enable typed destructuring.
 * @example
 * type T = ElementsOf<[number[], string[]]>; // [number, string]
 */
type ElementsOf<T extends unknown[][]> = { [K in keyof T]: T[K] extends (infer E)[] ? E : never };`,
    ),
    declared(
        'Signal',
        `/**
 * An audio signal value. The fundamental type for all audio connections.
 * 
 * Signals follow the 1V/octave convention where 0V = C4 (~261.63 Hz).
 * 
 * Can be one of:
 * - A **number** (constant voltage)
 * - A **{@link Note}** string like \`"C4"\` or \`"A#3"\`
 * - A **{@link HZ}** string like \`"440hz"\`
 * - A **{@link Chord}** string like \`"c3:M7"\`, one lane per note
 * - A **{@link Scale}** string like \`"d(dorian)"\`, one lane per note
 * - A **{@link Collection}** from another module, one voice per lane
 * 
 * @example tone: $sine("C4")           // Note string
 * @example tone: $sine(2)              // Number
 * @example tone: $sine("440hz")        // Hz string
 * @example tone: $sine($signal('c').add($sine("1hz").amp(0.1)))   // Collection (1Hz vibrato)
 * @see {@link Poly<Signal>} - for multi-lane signals
 * @see {@link Collection} - for module connections
 */
type Signal = number | Note | HZ | Chord | Scale | Collection | CollectionWithRange;`,
    ),
    declared(
        'ConstantSignal',
        `/** A {@link Signal} that holds still: a number, note, frequency, chord or scale. */
type ConstantSignal = number | Note | HZ | Chord | Scale;`,
    ),
    declared(
        'RangedSignal',
        `/** A {@link Signal} whose range the engine knows, or a constant it carries along. */
type RangedSignal = ConstantSignal | CollectionWithRange;`,
    ),
    declared(
        'Poly',
        `/**
 * A potentially multi-lane signal for polyphonic patches.
 *
 * Can be:
 * - A single {@link Signal}
 * - An array of {@link Signal}s (creates multiple voices)
 * - A {@link SignalGroup} from \`$g1\`/\`$g2\`/\`$g3\` (cartesian voice expansion)
 *
 * @example chord: $saw(["C3", "E3", "G3"])                    // 3-voice chord
 * @example chord: $saw([...$sine("1hz"), ...$sine("2hz")])   // Spread lanes into voices
 * @see {@link Signal} - for a single signal
 * @see {@link Collection} - for grouping outputs
 */
type Poly<T extends Signal = Signal> = OrArray<T | Collection | CollectionWithRange> | SignalGroup;`,
    ),
    declared(
        'ScopeSignal',
        `/**
 * What an XY scope draws: signals and collections, or an array mixing
 * them. Every lane is its own trace, its left side x and its right side y.
 */
type ScopeSignal = OrArray<Signal>;`,
    ),
    declared(
        'SignalGroup',
        `/**
 * A param value tagged into a cartesian signal group by {@link $g1}, {@link $g2},
 * or {@link $g3}. Params in different groups multiply within a module — its
 * lane count becomes the product of the group widths — while params in the
 * same group cycle against each other as usual. Untagged params are group 0.
 * Lower-numbered groups vary fastest across the resulting lanes.
 *
 * Opaque: construct only with \`$g1\`/\`$g2\`/\`$g3\`.
 */
interface SignalGroup {
  readonly __kind: "SignalGroup";
  readonly group: 1 | 2 | 3;
}`,
    ),
    declared(
        'LaneSum',
        `/**
 * A signal input that sums all lanes to a single mono value. Takes what
 * {@link Poly} takes except a signal group: the module combines all voices
 * into one control signal rather than preserving polyphony.
 *
 * @example out: $pan($saw("c3"), 0, { spread: 2 })              // Constant spread
 * @example out: $pan($saw("c3"), 0, { spread: $sine("1hz") })   // Oscillating spread
 * @see {@link Poly} - for polyphonic signals that preserve per-voice data
 * @see {@link Signal} - for single-lane signals
 */
type LaneSum<T extends Signal = Signal> = OrArray<T | Collection | CollectionWithRange>;`,
    ),
    declared(
        'PhaseWarpDescriptor',
        `/**
 * A phase warp produced by the \`$phase.*\` helpers.
 *
 * Passed to modules that read a phase through a \`PhaseWarp\`-typed param
 * (the \`phase\` param of \`$wavetable\`, \`$enosc\` and \`$pWarp\`) to
 * reshape the phase before it is used.
 *
 * Create one with a \`$phase.*\` helper — do not construct directly.
 *
 * Warps are composable: \`warp.pipe(fn)\` passes this warp to \`fn\` and
 * returns the result, and the optional second argument to any \`$phase.*\`
 * helper feeds this warp's output phase into that warp.
 */
type PhaseWarpDescriptor =
  | { readonly type: "mirror"; readonly amount: Signal }
  | { readonly type: "bend"; readonly amount: Signal }
  | { readonly type: "sync"; readonly ratio: Signal }
  | { readonly type: "fold"; readonly amount: Signal }
  | { readonly type: "pwm"; readonly width: Signal }
  | { readonly type: "pulsar"; readonly amount: Signal }
  | { readonly type: "crush"; readonly amount: Signal }
  | { readonly type: "feedback"; readonly amount: Signal }
  | { readonly type: "identity" }
  | { readonly type: "pipe"; readonly first: PhaseWarp; readonly second: PhaseWarp };`,
    ),
    declared(
        'PhaseWarp',
        `type PhaseWarp = PhaseWarpDescriptor & {
  /** Pass this warp to \`pipeFn\` and return the result. Mirrors \`Collection.pipe\`. */
  pipe<T>(pipeFn: (self: PhaseWarp) => T): T;
};`,
    ),
    declared('KeyframeCurve', KEYFRAME_CURVE_DECLARATION),
    declared('Keyframe', KEYFRAME_DECLARATION),
    declared(
        'EnoscScale',
        `/**
 * A scale for \`$enosc\`'s \`scale\` param. Create one with a
 * \`$enosc.scale.*\` helper — do not construct directly.
 */
type EnoscScale =
  | { readonly type: Exclude<keyof typeof $enosc.scale, "custom"> }
  | { readonly type: "custom"; readonly notes: readonly number[]; readonly repeatsOctave: boolean };`,
    ),
    declared(
        'BufferOutputRef',
        `/**
 * A buffer output reference — returned by \`$buffer()\`, passed to readers
 * (like \`$bufRead\`, \`$delayRead\`) as their \`buffer\` param.
 */
type BufferOutputRef = {
  readonly type: "buffer_ref";
  readonly module: string;
  readonly port: string;
  readonly lanes: number;
  readonly frameCount: number;
};`,
    ),
];
