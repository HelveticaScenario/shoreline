/**
 * Shared type documentation for DSL types.
 * Used by both TypeScript lib generator (JSDoc) and the Docs panel (rendered docs).
 */

import {
    optionsDefinition,
    PIANOROLL_OPTIONS,
    TRACK_OPTIONS,
} from './trackOptions';
import { MIXER_TYPE_DOCS, MIXER_TYPE_NAMES } from './mixerTypeDocs';
import { VALUE_TYPE_DOCS, VALUE_TYPE_NAMES } from './valueTypeDocs';
import { VIDEO_TYPE_DOCS, VIDEO_TYPE_NAMES } from './videoTypeDocs';

export interface TypeMethod {
    name: string;
    signature: string;
    description: string;
    example?: string;
}

export interface TypeDocumentation {
    name: string;
    description: string;
    definition?: string;
    examples: string[];
    seeAlso: string[];
    methods?: TypeMethod[];
}

/**
 * All DSL type names that should be linkified in documentation.
 */
export const DSL_TYPE_NAMES = [
    'Signal',
    'Poly<Signal>',
    'LaneSum<Signal>',
    'Multi-output modules',
    'Pattern',
    'Collection',
    'CollectionWithRange',
    'Note',
    'HZ',
    'Chord',
    'Scale',
    'Track labels',
    'TrackOptions',
    'PianorollConfig',
    ...MIXER_TYPE_NAMES,
    ...VALUE_TYPE_NAMES,
    ...VIDEO_TYPE_NAMES,
] as const;

export type DslTypeName = (typeof DSL_TYPE_NAMES)[number];

/** A type's docs whose see-also names are checked against the DSL types. */
export type CheckedTypeDocumentation = TypeDocumentation & {
    seeAlso: DslTypeName[];
};

/**
 * Comprehensive documentation for all DSL types.
 */
export const TYPE_DOCS: Record<DslTypeName, TypeDocumentation> = {
    ...MIXER_TYPE_DOCS,
    ...VALUE_TYPE_DOCS,
    ...VIDEO_TYPE_DOCS,
    Collection: {
        definition:
            'class extends Iterable<Collection> { length: number; [index]: Collection; ... }',
        description:
            'A signal with chainable DSP methods: what every module returns, one lane per voice. ' +
            'Group signals with the $c() helper function. Supports iteration, indexing, and spreading, each giving one-lane collections. ' +
            'Methods operate on every lane.',
        examples: [
            "const osc = $saw('c3')\nsound: osc.lpf('c5').amp(2.5)   // chain modules",
            "const osc = $saw('c3')\nsound: $lpf(osc, 'c4', 2)   // or use it as an input",
            "const chord = $c($saw('c3'), $saw('eb3'), $saw('g3'))\nmix: chord.amp(2.5)   // all three voices",
            "const chord = $saw('c3:m7')\nfor (const voice of chord) voice.scope()   // one voice at a time",
            "const chord = $saw('c3:m7')\nmix: $c(...chord, $noise()).track({ gain: 4.5 })   // spread its voices",
            "const chord = $saw('c3:m7')\nbass: chord[0].lpf('c4')   // the first voice alone",
        ],
        methods: [
            {
                name: 'scope',
                signature: 'scope(config?: ScopeConfig): this',
                description:
                    "Add scope visualization for all outputs in the collection, overlaid on one scope. Timebase (500 ms by default, or `'bar'` for gates/triggers), voltage range (`[-5, 5]`, or `[0, 5]` for gates/triggers), and Roll/Trig mode stay steady until you change them or click Auto. Click `ROLL` / `TRIG` to toggle triggering (or pass `trigger: true`, a volt threshold, `'single'`, or `['single', volts]`); set `triggerSource` (e.g. `'L'`, `0`, or `[1, 'R']`) to align all traces to one trigger. `split: 'vertical'` stacks one scope per lane; `split: 'horizontal'` fits them side by side; `split: 'stereo'` places L/R sides side by side while stacking poly lanes vertically.",
                example:
                    "mix: $c($saw('c3'), $sine('g3')).scope({ split: 'vertical' })",
            },
            {
                name: 'pianoroll',
                signature: 'pianoroll(config?: PianorollConfig): this',
                description:
                    "Draw the notes this signal plays as a piano roll under the call, naming the chords it plays. A pattern's roll scrolls `history` bars wide (default: one repeat up to 32 bars, else 8) with the playhead in the middle, the notes to come included; any other signal's scrolls through the last `history` bars (8 by default). A sequencer's own gate starts and ends its notes; without one, a note starts whenever the pitch moves to another semitone.",
                example:
                    "chords: $saw($`<c3:M7 a2:m7 d3:m9 g2:7^1>`.pianoroll({ color: 'rainbow' })).track({ gain: 4.5 })",
            },
            {
                name: 'track',
                signature: 'track(options?: TrackOptions): Track',
                description:
                    "How this signal mixes into its track: gain, pan, spread and sends. It goes only on a track's whole value.",
                example:
                    "lead: $c($saw('c3'), $saw('g3')).track({ gain: 3, pan: -2 })",
            },
            {
                name: 'range',
                signature:
                    'range(outMin: Poly<Signal>, outMax: Poly<Signal>, inMin: Poly<Signal>, inMax: Poly<Signal>): CollectionWithRange',
                description:
                    'Remap all outputs from input range to output range. Requires explicit input min/max.',
                example:
                    "tone: $saw('c3').lpf($c($saw('1hz')).range('c3', 'c6', -5, 5))",
            },
            {
                name: 'pipe',
                signature: 'pipe<T>(pipeFn: (self: this) => T): T',
                description:
                    'Pass this collection through a transform function and return the result. ' +
                    'Enables inline transforms and reusable signal-processing helpers.',
                example:
                    "const soft = (sound: Collection) => sound.lpf('c5').amp(2.5)\nmix: $saw('c3:m7').pipe(soft)",
            },
            {
                name: 'pipe',
                signature:
                    'pipe<T, E>(pipeFn: (self: this, item: E) => T, array: readonly E[]): Collection',
                description:
                    'Call pipeFn once for every element in the provided array, ' +
                    'collecting all results into a Collection.',
                example:
                    "mix: $saw('c3').pipe((sound, cutoff) => sound.lpf(cutoff), ['200hz', '800hz', '3200hz'])",
            },
            {
                name: 'pipeMix',
                signature:
                    'pipeMix(pipeFn: (self: this) => Collection | CollectionWithRange, mix?: Poly<Signal>): Collection',
                description:
                    'Pipe this collection through a transform, then crossfade the original against the transformed signal (0 = original, 5 = transformed, default 2.5).',
                example:
                    "mix: $saw('c3').pipeMix((sound) => sound.lpf('1000hz'))",
            },
            {
                name: 'wet',
                signature: 'wet(mix?: Poly<Signal>): Collection',
                description:
                    'Every module whose first argument is a signal is also a method of this collection: `sig.lpf(...)` is `$lpf(sig, ...)`. ' +
                    '`.wet` after one crossfades the signal it was called on against the result: 0 is dry, 5 is wet, and the default 2.5 an equal mix. ' +
                    'After a stereo effect such as `.plate()`, which mixes every voice into one stereo lane, the dry voices are mixed into one too.',
                example: "keys: $saw('c3').lpf('800hz').plate().wet(1.5)",
            },
        ],
        name: 'Collection',
        seeAlso: ['CollectionWithRange', 'Poly<Signal>'],
    },

    CollectionWithRange: {
        definition:
            'class extends Iterable<CollectionWithRange> { length: number; [index]: CollectionWithRange; ... }',
        description:
            'A Collection whose range the engine knows, as LFOs, envelopes, controls, and other modulation sources return. ' +
            'Chains that keep a range, such as add(), mul(), round() and erratic(), return one too. ' +
            'The range() method maps from that range. Group ranged signals with the $r() helper function.',
        examples: [
            "const lfo = $sine('1hz').range(0, 5)\ntone: $saw('c3').amp(lfo)   // swings from 0 to 5",
            "const lfo = $sine('1hz').add(1)\ntone: $saw('c3').lpf(lfo.range('c3', 'c6'))   // reads the range it has after add()",
            "const lfos = $r($sine('1hz'), $saw('2hz'))\ntone: $saw('c3').lpf(lfos.range('c3', 'c6'))   // each from its own range",
        ],
        methods: [
            {
                name: 'range',
                signature:
                    'range(outMin: Poly<Signal>, outMax: Poly<Signal>, inMin?: Poly<Signal>, inMax?: Poly<Signal>): CollectionWithRange',
                description:
                    'Remap all outputs onto a new range, from their own ranges or from inMin–inMax when given.',
                example:
                    "tone: $saw($sine('1hz').range('c3', 'c5'))   // sweeps two octaves",
            },
        ],
        name: 'CollectionWithRange',
        seeAlso: ['Collection'],
    },

    Chord: {
        definition: '`${Note}:${string}`',
        description:
            'A chord string: a note, a colon and a chord symbol, one lane per note, lowest first. ' +
            "The symbol is the one patterns use; see $cycle's Chords section.",
        examples: [
            '"c3:M7"        // C3, E3, G3, B3',
            '"eb:m7^1"      // Eb minor 7, first inversion',
            '"g2:7b9b13sus" // an altered sus dominant',
        ],
        name: 'Chord',
        seeAlso: ['Signal', 'Note'],
    },

    Scale: {
        definition: '`${Note}(${string})`',
        description:
            'A scale string: a note with a scale in parentheses, one lane per note, lowest first. ' +
            'The parentheses hold a scale name, semitones above the root, a tuning (`just`, `pythag`), or a tuning then semitones, as in a pattern.',
        examples: [
            '"d3(dorian)"    // D dorian from D3',
            '"c(0 2 4 7 9)"  // your own scale, in semitones',
            '"a(just)"       // all 12 steps in just intonation',
        ],
        name: 'Scale',
        seeAlso: ['Signal', 'Chord', 'Note'],
    },

    HZ: {
        definition: '`${number}hz` | `${number}Hz`',
        description:
            'A frequency string specifying a value in Hertz. ' +
            'Case-insensitive suffix "hz". Converted to 1V/oct voltage internally.',
        examples: [
            '"440hz"   // A4 concert pitch',
            '"261.63Hz" // Middle C',
            '"1000hz"  // 1 kHz',
        ],
        name: 'HZ',
        seeAlso: ['Signal', 'Note'],
    },

    'Multi-output modules': {
        description:
            'A module with several outputs, such as a sequencer with a pitch, a gate and a trigger, can be used without naming one. ' +
            'Each input takes the output that suits it: a trigger input takes the trigger, a gate input the gate, a pitch or frequency input a V/Oct pitch output, and everything else the main output. ' +
            'When a module has no output of the kind an input wants, a gate stands in for a trigger and a pitch for a plain voltage, and the other way round; failing that, the input takes the main output. ' +
            'The editor shows the output it picked beside the value; double-click that hint to write it into the code. ' +
            'Each output is also there by name behind an underscore, as in `seq._gate`; naming one yourself always uses that output, whatever the input. ' +
            'A pattern from `$` is such a module too: it is the sequencer that plays it.',
        examples: [
            'const seq = $`c e g a`\nmelody: $saw(seq).amp($perc(seq))   // pitch for the saw, triggers for the envelope',
            'const seq = $`c3 ~ g3 ~`\nmelody: $sine(seq).amp(seq.adsr())   // the gate opens the envelope',
            'const seq = $`c e g a`\nmelody: $sine(seq).amp($adsr(seq._gate)).amp(seq._velocity)   // named outputs are used as they are',
            "pad: $saw('c3').lpf($sine($bars(1)).range('400hz', '2000hz'))   // the sine's frequency input takes `_freq`: one sweep a bar",
        ],
        name: 'Multi-output modules',
        seeAlso: ['Pattern', 'Collection', 'Signal'],
    },

    Pattern: {
        description:
            'A mini-notation pattern, made by `$` or `$arrange`. A pattern is the sequencer that plays it: use it wherever a module goes, read its outputs (`_cv`, `_gate`, `_trig`, `_velocity`) and chain any Collection method or module. ' +
            'Every such use of one pattern shares one sequencer, whichever tracks read it. ' +
            'The pattern methods each give a new pattern, but for `.pianoroll` and `.scope`, which draw this one; `.trans` transposes by scale degrees on a `.scale(...)` pattern, or by whole semitones otherwise, and `.shift` adds volts. To change how a pattern plays, use methods like `.groove(...)` and `.ribbon(...)`. To give it a sequencer of its own, pass it to `$cycle` or call `.cycle(...)`.',
        examples: [
            'const seq = $`c e g a`\nmelody: $saw(seq).amp($perc(seq))   // one sequencer: pitch for the saw, triggers for the envelope',
            "melody: $`c3 ~ g3 ~`.fast(2).saw().lpf('800hz')   // pattern methods, then chain modules",
            "melody: $`c4 e4 g4`.trans('<0 7>').saw()   // up a fifth every other cycle",
            "melody: $`0 2 4 7`.scale('c(major)').trans('<0 3>').saw()   // scale degrees, transposed every other cycle",
        ],
        methods: [
            {
                description: 'Speed the pattern up by a factor',
                example: '$`c e g`.fast(2)',
                name: 'fast',
                signature: 'fast(factor: number | string | Pattern): Pattern',
            },
            {
                description: 'Slow the pattern down by a factor',
                example: '$`c e g`.slow(2)',
                name: 'slow',
                signature: 'slow(factor: number | string | Pattern): Pattern',
            },
            {
                description:
                    "Take the rhythm from a boolean pattern, or from another pattern's notes or a kit's hits, sampling this pattern at each onset. Steps that start together play one note",
                example: "$`c e`.struct('x ~ x x')",
                name: 'struct',
                signature:
                    'struct(boolPattern: string | Pattern | KitPattern): Pattern',
            },
            {
                description:
                    'Play this pattern at chosen beats of a divided cycle',
                example: "$`c2`.beat('0,7,10', 16)",
                name: 'beat',
                signature:
                    'beat(t: number | string | Pattern, div: number | string | Pattern): Pattern',
            },
            {
                description: 'Glide into each note over a length in cycles',
                example: '$`c e g`.glide(0.1)',
                name: 'glide',
                signature:
                    'glide(g: number | string | Pattern, curve?: GlideCurve, mode?: GlideMode): Pattern',
            },
            {
                description:
                    "Read this pattern's atoms as degrees of a scale, or change a scale pattern's scale",
                example: "$`0 2 4`.scale('c(major)')",
                name: 'scale',
                signature: 'scale(scale: string): Pattern',
            },
            {
                description:
                    'Transpose a pattern by scale degrees (with `.scale`) or by integer semitones in V/Oct (bare `.trans` aligns as `.trans.in`; `.out`, `.mix`, `.squeeze`, `.squeezeout`, `.reset` and `.restart` also apply)',
                example: "$`c4 e4 g4`.trans('0 7')",
                name: 'trans',
                signature: 'trans(rhs: string | Pattern): Pattern',
            },
            {
                description:
                    'Add volts to each note, where `1` is an octave up and `-1` an octave down. It aligns as `.trans` does, with the same `.shift.squeeze` and other modes',
                example: "$`c4 e4 g4`.shift('0 1')",
                name: 'shift',
                signature: 'shift(volts: number | string | Pattern): Pattern',
            },
            {
                description:
                    'Play the pattern from a playhead position in cycles, in place of the global clock',
                example: '$`c e g b`.playhead($clock._playhead.mul(0.5))',
                name: 'playhead',
                signature: 'playhead(playhead: LaneSum<Signal>): Pattern',
            },
            {
                description:
                    'Loop the stretch of the pattern `length` cycles long from cycle `offset`',
                example: '$`<c e g b>`.ribbon(1, 2)',
                name: 'ribbon',
                signature: 'ribbon(offset: number, length: number): Pattern',
            },
            {
                description:
                    'Give this pattern a groove of its own; `0` plays it straight',
                example: 'const bass = $`c2*4`.groove(0)',
                name: 'groove',
                signature: 'groove(groove: LaneSum<Signal>): Pattern',
            },
            {
                description:
                    'Set how hard each note plays, such as from a groove',
                example:
                    'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })\nconst seq = $`c4 e4 g4 c5`.groove(g).velocity(g._velocity)',
                name: 'velocity',
                signature: 'velocity(velocity: LaneSum<Signal>): Pattern',
            },
            {
                description:
                    'Set how many notes this pattern can play at once, from 1 to 64',
                example: '$`[c4,e4,g4]`.lanes(4)',
                name: 'lanes',
                signature: 'lanes(lanes: number): Pattern',
            },
            {
                description:
                    'Draw this pattern as a piano roll under the call and give back the pattern itself, so other pattern methods still apply. The roll draws the pattern as it stands at the call. Its options are those of `PianorollConfig`',
                example:
                    "$`<c3:M7 a2:m7>`.pianoroll({ color: 'rainbow' }).struct('x ~ x x')",
                name: 'pianoroll',
                signature: 'pianoroll(config?: PianorollConfig): this',
            },
            {
                description:
                    "Draw this pattern's signal on a scope and give back the pattern, so other pattern methods still apply. The scope draws the output the result is first used as. When the result is only changed or read by output, it draws the pitch, or the triggers of a kit; `seq._gate.scope()` picks the output yourself. Its options are those of `ScopeConfig`",
                example: '$`c4 e4 g4`.scope().fast(2)',
                name: 'scope',
                signature: 'scope(config?: ScopeConfig): this',
            },
            {
                description:
                    'Play this pattern through a `$cycle` of its own, with `$cycle` settings',
                example: '$`c e g`.cycle({ ribbon: [0, 2] })',
                name: 'cycle',
                signature: 'cycle(config?: CycleConfig): CycleOutputs',
            },
            {
                description:
                    "Play this pattern's words as the hits of a drum kit, each read by name on `.k` (`.k.bd`, `.k.sd`, etc.). With no symbols the kit is `bd sd ch oh cp rs lt ht`; name your own by passing an array. Each is also a pattern of its own, as in `$`c2`.struct(drums.k.bd)`. A kit has no `.glide`, `.scale`, `.trans` or `.shift`",
                example: "$`kick ~ snare ~`.kit(['kick', 'snare']).k.kick",
                name: 'kit',
                signature: 'kit(symbols?: string[]): KitPattern',
            },
        ],
        name: 'Pattern',
        seeAlso: ['Multi-output modules', 'Collection'],
    },

    'LaneSum<Signal>': {
        definition: 'Signal | Signal[]',
        description:
            'A signal input that accepts polyphonic connections but sums all lanes down to a single mono value. ' +
            'Takes what Poly<Signal> takes except a signal group: the module will not produce per-voice output from this parameter. ' +
            "Used where the whole module needs one value, like a reverb's decay or a sequencer's clock.",
        examples: [
            "const lfos = $sine(['0.2hz', '0.3hz'])\npad: $plate($saw('c3:m7').lpf('c5'), { decay: lfos.range(1, 2) }).track({ gain: 4 })   // the LFOs add up to one decay, from 2 to 4",
            "const hits = $c($`x*3`._trig, $`x*4`._trig)\nmelody: $saw($step(['c3', 'eb3', 'g3'], hits))   // steps on the hits of both rhythms",
        ],
        name: 'LaneSum<Signal>',
        seeAlso: ['Signal', 'Poly<Signal>', 'Collection'],
    },

    Note: {
        definition: '`${NoteName}${Accidental}${Octave}`',
        description:
            'A musical note string in scientific pitch notation. ' +
            'Consists of a note name (A-G or a-g), optional accidental (#/b), and optional octave number. ' +
            'If octave is omitted, defaults to octave 4.',
        examples: [
            '"C4"   // Middle C',
            '"A#3"  // A sharp in octave 3',
            '"Bb5"  // B flat in octave 5',
            '"G"    // G4 (octave 4 is default)',
            '"c#"    // C#4 (octave 4 is default)',
        ],
        name: 'Note',
        seeAlso: ['Signal', 'HZ'],
    },

    'Poly<Signal>': {
        definition: 'Signal | Signal[] | SignalGroup',
        description:
            'A potentially multi-lane signal. Can be an array of Signals for polyphonic patches; ' +
            'every lane of every Collection in it becomes a voice. When used as input to a module, arrays are expanded to create multiple voices.',
        examples: [
            "chord: $saw(['C3', 'E3', 'G3']) // 3-voice chord",
            "chord: $saw([...$sine('1hz'), ...$sine('2hz')]) // Spread lanes into voices",
            "mix: $mix([$saw('c3'), $sine('g3')]) // Several signals",
        ],
        name: 'Poly<Signal>',
        seeAlso: ['Signal', 'LaneSum<Signal>', 'Collection'],
    },

    Signal: {
        definition:
            'number | Note | HZ | Chord | Scale | Collection | CollectionWithRange',
        description:
            'An audio signal value. This is the fundamental type for all audio connections in the modular system. ' +
            'Signals follow the 1V/octave convention where 0V corresponds to C4 (~261.63 Hz).',
        examples: [
            '$sine("C4")           // Note string - converted to 1V/oct',
            '$sine(2)              // Number - constant voltage',
            '$sine("440hz")        // Hz string - converted to voltage',
            '$saw("c3:M7")         // Chord string - one lane per note',
            '$saw("d3(dorian)")    // Scale string - one lane per note',
            "$sine($sine('1hz'))   // Collection from another module",
        ],
        name: 'Signal',
        seeAlso: [
            'Poly<Signal>',
            'LaneSum<Signal>',
            'Collection',
            'Note',
            'HZ',
            'Chord',
            'Scale',
        ],
    },

    'Track labels': {
        definition:
            '[_ | S_ | S__]name[$channel | $channelm | $group | $picture]: signal',
        description:
            'A label in front of a top-level statement makes its value a track of a mixer: a sound in the Audio Mixer, a picture in the Video Mixer. ' +
            "The name is the track's name in its mixer, with underscores shown as spaces, and reads as the track's final signal in the rest of the patch " +
            '(and, for a track whose value is `$bus()`, as the bus other tracks send to). `_name` mutes the track, `S_name` (or `s_name`) solos it, and `S__name` (or `_S_name`) does both, in which case it plays, as a soloed track does; the mute and solo buttons of both mixers rewrite this prefix. ' +
            'Because of the prefix, a name cannot start with `_`, `s_` or `S_`. Format Document writes every prefix as `_`, `S_` or `S__`. ' +
            '`name$2` plays the track in stereo on channels 2 and 3, and `name$2m` in mono on channel 2; without a suffix a track plays in stereo on channels 0 and 1. ' +
            '`name$drums` plays the track into the group track `drums` instead of the output: a group is a track whose value is `$group()`, and it alone reaches the output, through its own suffix. ' +
            'A label on a picture, such as `back: $v.osc(10)`, shows it on the screen: each covers the pictures labelled above it, except where it is transparent. `_`, `S_` and `S__` hide and solo pictures, apart from the sounds. `name$1` to `name$15` play a picture into the picture of that number, which is not on the screen but can be read with `$v.src(1)`, and is transparent where none of its tracks covers it; a solo there hides only the tracks of that number. A picture plays into a group whose value is `$v.group()`, and has no mono. Its `.track()` sets its opacity, blend, place and colors. Its name reads as its picture, empty while the track is muted, and in its own line as its picture one frame ago. ' +
            'Names are unique, and any other label is an error. An unlabelled statement is not heard.',
        examples: [
            "lead: $saw('c3')                 // Stereo on channels 0 and 1",
            "_pad$2: $sine('c4:M7')  // Muted, on channels 2 and 3",
            'S_click$4m: $noise()             // Soloed, mono on channel 4',
            'kick$drums: $tr808.kick($`x ~ x ~`)\nhats$drums: $tr808.hiHat($`x*8`)\ndrums: $group((mix) => mix.comp())  // Both drums through one compressor',
            "kick: $tr808.kick($`x ~ x ~`)\nbass: $saw('c2').amp($motionFollower(kick).range(5, 0))  // Ducks under the kick",
            'back: $v.osc(10, $v.time).hsv()\nshape: $v.hsv(0.6).mask($v.polygon(5))  // Over the stripes',
            'back: $v.osc(10, $v.time).hsv()\nglow: back.blur().mask($v.shape(0.3, 0.2))  // Blurs the track back in a circle',
            'loop$1: $v.src(1).scale(1.03).mult(0.95).add($v.shape(0.1))  // Picture 1, which builds on its last frame\nshow: $v.src(1).hsv()',
            'back: $v.osc(10, $v.time).hsv()\nring$shapes: $v.hsv(0.1).mask($v.polygon(6, 0.3))\ndot$shapes: $v.hsv(0.6).mask($v.shape(0.1)).track({ x: 0.2 })\nshapes: $v.group((mix) => mix.bloom()).track({ opacity: 0.8 })  // Both shapes glow and fade as one picture',
        ],
        name: 'Track labels',
        seeAlso: [
            'TrackOptions',
            'Collection',
            'VideoSignal',
            'VideoTrackOptions',
            'VideoTrackTap',
            'VideoGroup',
        ],
    },

    TrackOptions: {
        definition: optionsDefinition(TRACK_OPTIONS),
        description:
            'Options of `.track()`: how the track of a sound plays into the mix. Its name, mute, solo and channels come from its label. ' +
            "The Audio Mixer's gain and pan controls rewrite these options.",
        examples: [
            "tone: $sine('c').track({ gain: 2.5 })           // 50% gain",
            "tone: $sine('c').track({ pan: -2.5 })           // Pan left",
            "chord: $saw('c3:m7').track({ spread: 5 })  // Lanes fanned edge to edge",
            "tone: $sine('c').track({ gain: $perc($pulse('8hz')), pan: $sine('1hz') })  // Modulated",
            "verb: $bus((mix) => mix.plate())\necho: $bus((mix) => mix.delay(0.3))\ntone: $sine('c').track({ sends: [verb, [echo, 2]] })  // Also feed two buses",
        ],
        name: 'TrackOptions',
        seeAlso: ['Track labels', 'Collection', 'Poly<Signal>'],
    },

    PianorollConfig: {
        definition: optionsDefinition(PIANOROLL_OPTIONS),
        description:
            'Options of `.pianoroll()`: what starts and ends notes, how the roll is coloured, which keys it shows, how many bars it spans, and whether it draws the exact pitch.',
        examples: [
            "lead: $saw($`<c3:M7 a2:m7>`.pianoroll({ color: 'rainbow' }))",
            "lead: $sine($sine('0.3hz').range('c3', 'c5').pianoroll({ trace: true }))",
            "lead: $sine($midiCV().pianoroll({ range: ['c2', 'c6'], history: 4 }))",
        ],
        name: 'PianorollConfig',
        seeAlso: ['Collection', 'Note', 'Signal'],
    },
};

/** Where the docs of a name lie in another entry: a type's helper or
 *  variant, or a helper namespace a type documents. */
export interface DocsAlias {
    symbolType: 'type' | 'module' | 'namespace' | 'global';
    name: string;
}

const type = (name: DslTypeName): DocsAlias => ({ name, symbolType: 'type' });

/** Lib names documented under another entry. */
export const DOCS_ALIASES: Readonly<Record<string, DocsAlias>> = {
    $phase: type('PhaseWarp'),
    '$enosc.scale': type('EnoscScale'),
    Accidental: type('Note'),
    AlignmentMode: type('Pattern'),
    BaseCollection: type('Collection'),
    CaseVariants: type('Scale'),
    ControlGroupParams: { name: '$cGroup', symbolType: 'global' },
    DefaultKit: type('Pattern'),
    ElementsOf: { name: '$cartesian', symbolType: 'global' },
    GlideMode: type('GlideCurve'),
    KitHits: type('Pattern'),
    KitLanes: type('Pattern'),
    KitOutputs: type('Pattern'),
    KitPattern: type('Pattern'),
    LaneSum: type('LaneSum<Signal>'),
    ModeString: type('Scale'),
    ModuleChain: type('Collection'),
    NoteNames: type('Note'),
    OrArray: type('Poly<Signal>'),
    PatternModule: type('Pattern'),
    PhaseWarpDescriptor: type('PhaseWarp'),
    Poly: type('Poly<Signal>'),
    RangedCollection: type('CollectionWithRange'),
    SendLevel: type('Send'),
    Shift: type('Pattern'),
    Transpose: type('Pattern'),
};

/**
 * Check if a string is a known DSL type name.
 */
export function isDslType(name: string): name is DslTypeName {
    return DSL_TYPE_NAMES.includes(name as DslTypeName);
}

/**
 * Get documentation for a DSL type by name.
 */
export function getTypeDoc(name: string): TypeDocumentation | undefined {
    if (isDslType(name)) {
        return TYPE_DOCS[name];
    }
    return undefined;
}
