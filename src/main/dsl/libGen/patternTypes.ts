import {
    PIANOROLL_OPTIONS,
    renderOptionsJsDocList,
} from '../../../shared/dsl/trackOptions';
import { ALIGNMENT_MODES } from '../alignmentModes';
import { GLIDE_CURVES, GLIDE_MODES, literalUnion } from '../glideCurves';
import { DEFAULT_KIT } from '../miniNotation/kit';
import { SCOPE_PARAMS_JSDOC } from './collectionTypes';
import { declared, documented, extending, page, type LibText } from './libText';

/** Patterns and what their methods take. */
export function patternTypeDeclarations(): readonly LibText[] {
    return [
        extending(
            'CycleOutputs',
            declared(
                'PatternModule',
                `/**
 * The \`$cycle\` sequencer a pattern plays through, as the pattern has it.
 * What a member gives back (a lane, a slice) is that sequencer's signal, not
 * a pattern.
 */
type PatternModule = { [K in keyof CycleOutputs]: CycleOutputs[K] };`,
            ),
        ),
        extending(
            'PatternModule',
            declared(
                'Pattern',
                `/**
 * A mini-notation pattern, as \`$\`, \`$arrange\` and the pattern
 * methods return it. A pattern is the sequencer that
 * plays it: use it wherever a module goes, read its outputs (\`_gate\`,
 * \`_trig\`, \`_velocity\`) and chain any collection method. Every such use
 * of one pattern shares one sequencer, whichever tracks read it.
 * \`.fast\`, \`.slow\`, \`.struct\`, \`.beat\`, \`.glide\`, \`.scale\`, \`.trans\`,
 * \`.shift\`, \`.playhead\`, \`.ribbon\`, \`.groove\`, \`.velocity\`, \`.lanes\` and \`.kit\` each
 * give a new pattern; \`.pianoroll\` and \`.scope\` draw this one and leave
 * its notes and its sequencer as they are. \`$cycle(pattern, …)\` and
 * \`.cycle(…)\` play it through an explicit sequencer of its own with other
 * settings.
 */
interface Pattern extends PatternModule {
  /**
   * Speed this pattern up by \`factor\`, mirroring Strudel's \`fast\`. The factor
   * is a constant (\`2\`) or a pattern of numbers, as mini-notation or a
   * pattern object (\`"2 4"\` → ×2 for the first half of the cycle, ×4 for the
   * second). A non-positive factor
   * (\`fast(0)\` or negative) is silence. Chains and nests with the other
   * pattern builders.
   */
  fast(factor: number | string | Pattern): Pattern;
  /**
   * Slow this pattern down by \`factor\` — the time-inverse of \`fast\`.
   * \`slow(n)\` equals \`fast(1 / n)\`. The factor may be a constant or a
   * pattern of numbers.
   */
  slow(factor: number | string | Pattern): Pattern;
  /**
   * Impose a rhythmic structure on this pattern, mirroring Strudel's
   * \`struct\`: event timing comes from the boolean pattern, and this
   * pattern's value is sampled at each onset slot.
   *
   * | Token | Meaning |
   * |-------|---------|
   * | \`x\`, a note or any nonzero number | Onset — sample this pattern here |
   * | \`~\`, \`-\`, or \`0\` | Rest (silent slot) |
   *
   * The boolean pattern supports the full mini-notation grammar —
   * \`"x ~ <x ~>"\` alternates its third slot per cycle, \`"x(3,8)"\` is a
   * euclidean structure, and so on.
   *
   * It can also be a pattern object, to share a rhythm or take another
   * pattern's: every note of a scale pattern, a transposed, shifted or
   * gliding pattern or a kit is an onset, degree \`0\` included. One symbol of
   * a kit is a pattern too: \`.struct(drums.k.bd)\`.
   *
   * Steps that start together play one note, as long as the shortest of them.
   *
   * \`\`\`js
   * melody: $\`c4 e4\`.struct("x ~ x x").saw()
   * const rhythm = $\`x ~ x x\`.fast(2)
   * bass: $\`c2\`.struct(rhythm).saw()
   * \`\`\`
   */
  struct(boolPattern: string | Pattern | KitPattern<string>): Pattern;
  /**
   * Place this pattern's value at chosen beats of a divided cycle,
   * mirroring Strudel's \`beat\`. \`t\` lists beat indices — a comma stack
   * (\`"0,7,10"\`) plays one onset per index — and \`div\` is the number of
   * beats per cycle. Each onset lasts \`1/div\` of a cycle; \`t\` wraps modulo
   * \`div\` and may be fractional. A slot not fully inside the cycle is
   * silent, as in Strudel: negative beats produce no onset, as does a
   * fractional beat within \`1\` of the cycle end. Both arguments accept a
   * constant number or a pattern of numbers, as mini-notation or a pattern
   * object (\`"<16 8>"\` changes the grid per cycle).
   *
   * \`\`\`js
   * melody: $\`c2\`.beat("0,7,10", 16).saw()
   * \`\`\`
   */
  beat(t: number | string | Pattern, div: number | string | Pattern): Pattern;
  /**
   * Give each note a glide (portamento) of \`g\` cycles. The sequencer ramps
   * its CV from the previous pitch, starting \`g\` cycles before the
   * note's onset and arriving on it. \`g\` is sampled at each onset;
   * \`0\` jumps. It is a constant or a pattern of numbers. With
   * several voices, each gliding note takes the nearest-pitched voice that is
   * free at its onset.
   *
   * \`curve\` shapes the ramp (default \`'linear'\`) and \`mode\` picks
   * which end it eases: \`'in'\` (default), \`'out'\` or \`'inOut'\`.
   * Every curve stays between the two pitches.
   *
   * \`\`\`js
   * melody: $sine($\`c4 e4 g4\`.glide("0 0.1 0.25"))
   * melody2: $sine($\`c3 g3\`.glide(0.25, 'expo', 'out'))
   * \`\`\`
   */
  glide(g: number | string | Pattern, curve?: GlideCurve, mode?: GlideMode): Pattern;
  /**
   * Read this pattern's atoms as **0-indexed degrees** of \`scale\`: \`0\` is
   * the scale's root, \`1\` its second tone, \`2\` its third, and so on.
   * Negative degrees move downward, and degrees past the scale's length wrap
   * into the octaves above and below. Note and Hz atoms are errors under a
   * scale.
   *
   * On a scale pattern, \`.scale\` changes the scale of every note. On an
   * arrangement it scales every section, plain or scaled.
   *
   * \`\`\`js
   * melody: $\`0 2 4 7\`.scale("c(major)").saw()       // C-major arpeggio
   * melody2: $\`-1 0 2 4\`.scale("a3(min)").saw()       // negative degrees wrap below the root
   * melody3: $\`0 1 2 3 4\`.scale("c(0 2 4 7 9)").saw() // custom intervals (pentatonic)
   * melody4: $\`0 4 7\`.scale("c(just)").saw()          // just intonation
   * melody5: $\`0 2 4 4+ 5\`.scale("c(major)").saw()   // 4+ is G#, a passing note outside the scale
   * \`\`\`
   *
   * ### Atoms
   *
   * | Form | Meaning | Example |
   * |------|---------|---------|
   * | Bare integer | Scale degree (0-indexed) | \`0\`, \`2\`, \`-1\` |
   * | Integer then \`+\`s or \`-\`s | That degree, raised or lowered a semitone per mark, so it can leave the scale | \`2+\`, \`4--\`, \`-1+\` |
   * | \`~\` or \`-\` | Rest (gate low, no pitch change) | \`'0 ~ 2 ~'\`, \`'0 - 2 -'\` |
   *
   * ### Scale strings
   *
   * | Form | Example | Meaning |
   * |------|---------|---------|
   * | \`tonic(scale)\` | \`"c(major)"\`, \`"d3(dorian)"\`, \`"c(just)"\` | A scale; degrees step through it |
   * | \`tonic:chord\` | \`"c:M7"\`, \`"c:M^1"\` | A chord; degrees step through its notes |
   *
   * A semitone mark steps to the neighbouring note of the scale's 12-tone
   * tuning, so in \`"c(just)"\` it lands on a just-tuned note.
   *
   * Degrees wrap by an octave for scales. A chord wraps by its span rounded up
   * to whole octaves, so \`"c:9"\` repeats every two octaves. See
   * {@link ScaleSpec} for every form it takes.
   *
   * @param scale scale string, e.g. "c(major)", "D#3(min)", "a(just)"
   */
  scale(scale: string): Pattern;
  /**
   * \`.trans(...)\` transposes this pattern by a pattern of whole numbers, as
   * mini-notation or a pattern object (\`\` seq.trans($\`0 7\`.slow(2)) \`\`).
   *
   * With \`.scale(...)\` (whether \`.trans\` comes before or after \`.scale\`,
   * or on an \`$arrange\` whose sections are all scaled), it adds scale
   * degrees — negative degrees transpose down, each note keeps its own scale
   * and \`+\`/\`-\` semitone marks, and marks on a \`.trans\` degree
   * (\`.trans("0+")\`) raise or lower every note that degree moves.
   *
   * Without \`.scale(...)\`, it interprets the pattern's values as V/Oct pitches
   * and shifts them by integer semitones (\`1/12 V\` per semitone). To move by
   * volts, use {@link Pattern.shift}.
   *
   * Bare \`.trans(x)\` defaults to \`.trans.in(x)\`; explicit
   * mode methods cover all seven Strudel alignments:
   *
   * | Mode | Behaviour |
   * |------|-----------|
   * | \`.in\` (default) | Left pattern's onsets drive timing; right is sampled at each left event. |
   * | \`.out\` | Right pattern's onsets drive timing; left is sampled at each right event. |
   * | \`.mix\` | Output events at every intersection of left + right onsets. |
   * | \`.squeeze\` | Each left event nests a full cycle of the right pattern. |
   * | \`.squeezeout\` | Each right event nests a full cycle of the left pattern. |
   * | \`.reset\` | Right pattern retriggers the left, aligned to cycle position. |
   * | \`.restart\` | Right pattern retriggers the left, aligned to cycle 0. |
   *
   * \`\`\`js
   * melody: $\`c4 e4 g4\`.trans("0 7").saw()   // semitone transposition in V/Oct
   * melody2: $\`0 1 2\`.scale("c(maj)").trans("0 2").saw()   // .trans defaults to .trans.in
   * melody3: $\`0 1 2\`.scale("d#(min)").trans.in("10 20").saw()
   * melody4: $\`0 1 2\`.scale("c(maj)").trans("<0 3>").fast(2).trans.squeeze("0 -1").saw()
   * \`\`\`
   */
  readonly trans: Transpose;
  /**
   * Add volts to each note of this pattern: \`1\` is an octave up, \`-1\` an
   * octave down, and \`0.01\` a slight detune. The volts are a constant or a
   * pattern of numbers, as mini-notation or a pattern object. A rest in them
   * silences the notes it meets.
   *
   * On a scale pattern the volts are added after the scale, so they can leave
   * it. To move by scale degrees or semitones, use {@link Pattern.trans}.
   *
   * The result is a pattern, so the other pattern methods still apply.
   * \`.add(...)\` and \`.sub(...)\` are the collection's: they add to and
   * subtract from the sequencer's output signal, and give back a signal.
   *
   * Bare \`.shift(x)\` reads the volts at the start of each note, as
   * \`.shift.in(x)\` does. The other alignments (\`.shift.out\`, \`.mix\`,
   * \`.squeeze\`, \`.squeezeout\`, \`.reset\` and \`.restart\`) are those of
   * {@link Pattern.trans}.
   *
   * \`\`\`js
   * bass: $\`c2 e2 g2 e2\`.shift("<0 1>").saw()   // up an octave every other cycle
   * const octaves = $\`0 1 0 -1\`.slow(2)
   * lead: $\`0 2 4 7\`.scale("c(major)").shift(octaves).fast(2).saw()
   * \`\`\`
   */
  readonly shift: Shift;
  /**
   * Play this pattern from \`playhead\`, a position in cycles, in place of
   * the global clock: every \`$cycle\` that plays it reads the pattern there,
   * unless given a \`playhead\` of its own. Kept through later pattern
   * methods; a later \`.playhead\` replaces it.
   *
   * \`\`\`js
   * melody: $\`c4 e4 g4 b4\`.playhead($clock._playhead.mul(0.5)).saw() // half speed
   * \`\`\`
   */
  playhead(playhead: LaneSum<Signal>): Pattern;
  /**
   * Loop the stretch of this pattern \`length\` cycles long from cycle
   * \`offset\`: every \`$cycle\` that plays it loops there, unless given a
   * \`ribbon\` of its own. Kept through later pattern methods; a later
   * \`.ribbon\` replaces it.
   *
   * \`\`\`js
   * melody: $\`<c4 e4 g4 b4>\`.ribbon(1, 2).saw() // loops e4 g4
   * \`\`\`
   */
  ribbon(offset: number, length: number): Pattern;
  /**
   * Groove shift of note starts, in cycles, e.g. from \`$groove\`; \`0\` plays
   * straight. Kept through later pattern methods; a later \`.groove\` replaces it.
   */
  groove(groove: LaneSum<Signal>): Pattern;
  /**
   * Velocity held from each note start onto the \`_velocity\` output. Kept
   * through later pattern methods; a later \`.velocity\` replaces it.
   */
  velocity(velocity: LaneSum<Signal>): Pattern;
  /**
   * Number of polyphonic voices for this pattern (1–64); worked out from the
   * pattern when unset. Kept through later pattern methods; a later \`.lanes\`
   * replaces it.
   */
  lanes(lanes: number): Pattern;
  /**
   * Draw the notes of this pattern as a piano roll under the call, with its
   * chords named, and give back the pattern itself, so other pattern methods
   * still apply. The roll draws the pattern as it stands at the call: a
   * \`.fast\` after it leaves the drawing as it was. It scrolls
   * \`history\` bars wide (default: one repeat up to 32 bars, else 8) with
   * the playhead in the middle, the notes to come included.
   *
   * Options:
${renderOptionsJsDocList(PIANOROLL_OPTIONS)}
   *
   * \`\`\`js
   * const chords = $\`<c3:M7 a2:m7>\`.pianoroll()
   * const hits = chords.struct("x ~ x x")
   * pad: $saw(chords).amp(1)
   * stabs: $saw(hits).amp($perc(hits)).amp(1)
   * \`\`\`
   */
  pianoroll(config?: PianorollConfig): this;
  /**
   * Draw this pattern's sequencer on a scope, and give back the pattern, so
   * other pattern methods still apply. The scope draws the output the result
   * is first used as: the trigger in \`$perc(seq.scope())\`. It draws the
   * pitch when the result is only changed (\`seq.scope().fast(2)\`) or read
   * by output (\`seq.scope()._gate\`). To pick the output yourself, scope it:
   * \`seq._gate.scope()\`.
   *
   * \`\`\`js
   * melody: $\`c4 e4 g4\`.scope().fast(2).saw()
   * \`\`\`
${SCOPE_PARAMS_JSDOC}
   */
  scope(config?: ScopeConfig): this;
  /**
   * Play this pattern's words as hits of a kit: each symbol has a lane of
   * its own, in order, read by name through \`.k\` (\`drums.k.sd\`) or
   * by position (\`drums[1]\`). \`drums.k.sd\` is also a pattern of those
   * hits alone. With no symbols, it plays the default kit,
   * \`bd sd ch oh cp rs lt ht\`. A kit has no pitch, so its CV
   * is 0 and it has no \`.glide\`, \`.scale\`, \`.trans\` or \`.shift\`.
   *
   * \`\`\`js
   * const drums = $\`[bd ch oh ch] [sd ch [ch bd'3] oh]\`.kit()
   * kick: $tr909.kick(drums.k.bd).amp(drums.k.bd._velocity)
   * snare: $tr909.snare(drums.k.sd)
   * hats: $tr808.hiHat(drums.k.ch, { open: drums.k.oh._gate })
   * \`\`\`
   */
  kit(): KitPattern<DefaultKit>;
  kit<const S extends readonly string[]>(symbols: S): KitPattern<S[number]>;`,
                documented(
                    'Pattern.cycle',
                    page('module', '$cycle'),
                    `  /**
   * Shorthand for \`$cycle(pattern, config)\`: plays this pattern through
   * a \`$cycle\` of its own, with \`$cycle\` settings.
   *
   * \`\`\`js
   * melody: $\`c4 e4 g4\`.cycle({ ribbon: [0, 2] }).saw()
   * \`\`\`
   */
  cycle(config?: CycleConfig): CycleOutputs;`,
                ),
                `  /**
   * This pattern's sequencer followed by \`other\`'s, as one
   * sequencer signal with each of their outputs joined lane by lane.
   *
   * \`\`\`js
   * const seq = $\`c4 e4\`.concat($\`g3 b3\`)
   * melody: $saw(seq).amp($perc(seq))
   * \`\`\`
   */
  concat(other: Pattern | CycleOutputs): CycleOutputs;
}`,
            ),
        ),
        declared(
            'DefaultKit',
            `/** The symbols of the kit \`.kit()\` plays when given none, in lane order. */
type DefaultKit = ${DEFAULT_KIT.map((symbol) => `'${symbol}'`).join(' | ')};`,
        ),
        declared(
            'KitLanes',
            `/**
 * A kit's lanes by symbol: each the pattern of that symbol's hits, and the
 * sequencer lane that plays them, with every output.
 */
type KitLanes<K extends string> = { readonly [P in K]: KitHits };`,
        ),
        extending(
            'KitPattern',
            declared(
                'KitHits',
                `/** One symbol's hits in a kit, as a pattern: \`drums.k.sd\`. */
interface KitHits extends KitPattern<never> {}`,
            ),
        ),
        declared(
            'KitOutputs',
            `/** The \`$cycle\` playing a kit, with its lanes by symbol as \`.k\`. */
type KitOutputs<K extends string> = CycleOutputs & {
  readonly k: { readonly [P in K]: CycleOutputs };
};`,
        ),
        extending(
            'PatternModule',
            declared(
                'KitPattern',
                `/**
 * A pattern \`.kit\` plays as the hits of a kit with the symbols \`K\`. It
 * keeps the timing methods, and has no pitch for \`.glide\`, \`.scale\`,
 * \`.trans\` or \`.shift\`.
 */
interface KitPattern<K extends string> extends PatternModule {
  /**
   * Each symbol's lane, by name: \`drums.k.sd._trig\`. A lane is a pattern of
   * its own too, so its hits can be changed or lend their rhythm.
   *
   * \`\`\`js
   * const drums = $\`bd ~ [~ bd] sd\`.kit()
   * bass: $\`c2\`.struct(drums.k.bd).saw()   // plays with the kick
   * claps: $tr909.clap(drums.k.sd.fast(2))
   * \`\`\`
   */
  readonly k: KitLanes<K>;
  /** {@link Pattern.fast}, keeping the kit. */
  fast(factor: number | string | Pattern): KitPattern<K>;
  /** {@link Pattern.slow}, keeping the kit. */
  slow(factor: number | string | Pattern): KitPattern<K>;
  /** {@link Pattern.struct}, keeping the kit. */
  struct(boolPattern: string | Pattern | KitPattern<string>): KitPattern<K>;
  /** {@link Pattern.beat}, keeping the kit. */
  beat(t: number | string | Pattern, div: number | string | Pattern): KitPattern<K>;
  /** {@link Pattern.playhead}, keeping the kit. */
  playhead(playhead: LaneSum<Signal>): KitPattern<K>;
  /** {@link Pattern.ribbon}, keeping the kit. */
  ribbon(offset: number, length: number): KitPattern<K>;
  /** {@link Pattern.groove}, keeping the kit. */
  groove(groove: LaneSum<Signal>): KitPattern<K>;
  /** {@link Pattern.velocity}, keeping the kit. */
  velocity(velocity: LaneSum<Signal>): KitPattern<K>;
  /** {@link Pattern.pianoroll}, giving back this kit. */
  pianoroll(config?: PianorollConfig): this;
  /**
   * {@link Pattern.scope}, giving back this kit. A kit has no pitch, so where
   * a pattern's scope would draw it, a kit's draws the triggers.
${SCOPE_PARAMS_JSDOC}
   */
  scope(config?: ScopeConfig): this;`,
                documented(
                    'KitPattern.cycle',
                    page('module', '$cycle'),
                    `  /** {@link Pattern.cycle}: this kit through a \`$cycle\` of its own. */
  cycle(config?: KitCycleConfig): KitOutputs<K>;`,
                ),
                `  /** {@link Pattern.concat}. */
  concat(other: Pattern | CycleOutputs): CycleOutputs;
}`,
            ),
        ),
        declared(
            'AlignmentMode',
            `/**
 * One Strudel-style alignment for \`.trans\` and \`.shift\`.
 */
type AlignmentMode = ${literalUnion(ALIGNMENT_MODES)};`,
        ),
        declared(
            'Transpose',
            `/**
 * \`.trans\` on a {@link Pattern}: callable, with a method for each
 * alignment. Called bare, it is \`.in\`.
 */
type Transpose = ((rhs: string | Pattern) => Pattern) & {
  readonly [M in AlignmentMode]: (rhs: string | Pattern) => Pattern;
};`,
        ),
        declared(
            'Shift',
            `/**
 * \`.shift\` on a {@link Pattern}: callable, with a method for each
 * alignment. Called bare, it is \`.in\`.
 */
type Shift = ((volts: number | string | Pattern) => Pattern) & {
  readonly [M in AlignmentMode]: (volts: number | string | Pattern) => Pattern;
};`,
        ),
        declared(
            'GlideCurve',
            `/** Shape of a glide ramp. See \`$(...).glide\`. */
type GlideCurve = ${literalUnion(GLIDE_CURVES)};`,
        ),
        declared(
            'GlideMode',
            `/** Which end of a glide ramp its curve eases. See \`$(...).glide\`. */
type GlideMode = ${literalUnion(GLIDE_MODES)};`,
        ),
    ];
}
