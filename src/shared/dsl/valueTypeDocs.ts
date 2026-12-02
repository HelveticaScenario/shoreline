/**
 * Docs of the DSL types of particular values: signal kinds, module param
 * values such as keyframes and phase warps, and the options of helpers.
 */
import type { CheckedTypeDocumentation } from './typeDocs';

export const VALUE_TYPE_NAMES = [
    'ConstantSignal',
    'RangedSignal',
    'SignalGroup',
    'DeferredCollection',
    'ScalePattern',
    'ScaleSpec',
    'GlideCurve',
    'GrooveTemplate',
    'Keyframe',
    'KeyframeCurve',
    'PhaseWarp',
    'EnoscScale',
    'BufferOutputRef',
    'WavMeta',
    'ControlGroup',
    'ScopeConfig',
    'ScopeSignal',
] as const;

type ValueTypeName = (typeof VALUE_TYPE_NAMES)[number];

export const VALUE_TYPE_DOCS: Record<ValueTypeName, CheckedTypeDocumentation> =
    {
        BufferOutputRef: {
            definition:
                '{ type: "buffer_ref"; module; port; lanes; frameCount }',
            description:
                'A recording buffer, returned by `$buffer()` and passed to readers such as `$bufRead` and `$delayRead` as their `buffer` param.',
            examples: [
                'const phrase = $buffer($saw($`c3 e3 g3 b3`), 2)\nlead: $bufRead(phrase, $ramp(0.5).range(0, 2))',
            ],
            name: 'BufferOutputRef',
            seeAlso: ['Collection'],
        },
        ConstantSignal: {
            definition: 'number | Note | HZ | Chord | Scale',
            description:
                'A `Signal` that holds still: a number, note, frequency, chord or scale, as opposed to a module output.',
            examples: ["$sine('c4')", '$sine(2)', "$saw('c3:M7')"],
            name: 'ConstantSignal',
            seeAlso: ['Signal', 'RangedSignal'],
        },
        ControlGroup: {
            definition: '{ readonly label: string }',
            description:
                "A group of controls in the Control panel, from `$cGroup(label, { collapsed, group })`. Pass it as a control's `group` argument, or as another group's `group`, to place the control or group inside it.",
            examples: [
                "const voice = $cGroup('Voice')\ntone: $sine($slider('Pitch', 'c4', 'c2', 'c6', voice))",
            ],
            name: 'ControlGroup',
            seeAlso: ['Collection'],
        },
        DeferredCollection: {
            definition: 'class extends Collection { set(signal): void }',
            description:
                'Placeholder lanes from `$deferred()` for a signal assigned later: use it as a signal now and `.set()` it before the end of the script. ' +
                'It makes feedback loops and forward references; a loop needs a delay in it to play.',
            examples: [
                "const fb = $deferred()\nconst echo = $saw('c3').add(fb.amp(0.5)).delay(0.25)\nfb.set(echo)\nout: echo",
            ],
            name: 'DeferredCollection',
            seeAlso: ['Collection'],
        },
        EnoscScale: {
            definition:
                '{ type: "major" | "minor" | … } | { type: "custom"; notes; repeatsOctave }',
            description:
                "A scale for `$enosc`'s `scale` param, from a `$enosc.scale.*` preset such as `octaveFifth` (the default), `major`, `minor`, `quartal`, `harm4to7` or `chromatic`, " +
                "or `$enosc.scale.custom(notes, repeatsOctave)` with semitones such as `'0 2 3 7 9'`. Build one with these helpers, not by hand.",
            examples: [
                "keys: $enosc('c3', $enosc.scale.minor)",
                "keys: $enosc('c3', $enosc.scale.custom('0 2 3 7 9', true))",
            ],
            name: 'EnoscScale',
            seeAlso: ['Scale'],
        },
        GlideCurve: {
            definition:
                "'linear' | 'sine' | 'quad' | 'cubic' | 'quart' | 'quint' | 'expo' | 'circ' | 'bounce'",
            description:
                "The shape of a pattern's `.glide()` ramp between notes. A `GlideMode` of `'in'`, `'out'` or `'inOut'` picks which end of the ramp the shape eases.",
            examples: ["melody: $sine($`c3 g3`.glide(0.25, 'expo', 'out'))"],
            name: 'GlideCurve',
            seeAlso: ['Pattern'],
        },
        GrooveTemplate: {
            definition:
                '{ timing: number[]; velocity?: number[]; grid?; amount?; velocityAmount?; random?; seed? }',
            description:
                'A groove for `$setGroove`: per-step timing offsets and velocities over a grid. Offsets are in grid steps, positive late, and the template repeats every `timing.length` steps. ' +
                '`$swing()` makes one.',
            examples: [
                '$setGroove($swing(0.6))\nhats: $tr808.hiHat($`c*16`)',
                '$setGroove({\n  timing: [0, 0.2, 0, 0.15],\n  velocity: [1, 0.6, 0.8, 0.5],\n})\nhats: $tr808.hiHat($`c*16`)',
            ],
            name: 'GrooveTemplate',
            seeAlso: ['Pattern'],
        },
        Keyframe: {
            definition:
                '[value, position?, curve?] | [value, null, curve] | Signal',
            description:
                'One `$keyframes` keyframe. A bare value is spaced evenly between its timed neighbours; `[value, position]` sits at a position from 0 to 1; a third element shapes the segment after it. ' +
                '`null` or `undefined` in the position spaces a keyframe evenly but keeps its curve. Wrap a value per lane in its own array: `[[0, 3]]`.',
            examples: [
                "level: $sine('c4').amp($keyframes([0, 5, 2, 0]))",
                "cutoff: $saw('c2').lpf($keyframes([['c3', 0, 3], ['c6', 0.75], ['c3', 1]]), 3)",
            ],
            name: 'Keyframe',
            seeAlso: ['KeyframeCurve', 'Poly<Signal>'],
        },
        KeyframeCurve: {
            definition:
                'Signal | [bend] | [length, angle] | [length1, angle1, length2, angle2]',
            description:
                'The curve a `$keyframes` segment takes to the next keyframe, which is straight without one. A number from -5 to 5 bends it, an even parabola that starts slowly when positive and fast when negative; `[bend]` takes a bend per lane. ' +
                '`[length1, angle1, length2, angle2]` is a cubic bezier whose handles hang from each keyframe: length 0 to 5 reaches across the whole segment flat, or 10 V straight up or down, and angle -5 to 5 points from straight down through along the segment (0) to straight up. ' +
                '`[length, angle]` is a quadratic whose one control point hangs from the middle of the line between the keyframes, angle 0 straight up, positive leaning later and 5 straight down. ' +
                'Any number in a curve can be a signal. For a jump, put two keyframes at the same position.',
            examples: [
                '$keyframes([[0, 0, 3], [5, 1]])            // Bend',
                '$keyframes([[0, 0, [2.1, 0, 2.1, 0]], [5, 1]])  // Ease in and out',
                '$keyframes([[2, 0, [4, 5, 4, 5]], [2, 1]])  // A bump on a flat line',
                '$keyframes([[0, 0], [0, 0.5], [5, 0.5], [5, 1]])  // Jump halfway',
            ],
            name: 'KeyframeCurve',
            seeAlso: ['Keyframe'],
        },
        PhaseWarp: {
            definition:
                'from $phase.mirror | bend | sync | fold | pwm | pulsar | crush | feedback',
            description:
                "A reshaping of an oscillator's phase, for the `phase` param of `$wavetable`, `$enosc` and `$pWarp`. Make one with a `$phase.*` helper; " +
                'each takes an amount, mostly 0 to 5, and an optional next warp to feed its phase into. `warp.pipe(fn)` passes a warp to `fn`.',
            examples: [
                "lead: $wavetable('c3', 'builtin/tables/mi/formants.wav', 2, {\n  phase: $phase.mirror(3, $phase.sync(1)),\n})",
            ],
            methods: [
                {
                    description: 'Reflect the phase around its midpoint (0–5).',
                    name: 'mirror',
                    signature: 'mirror(amount, next?)',
                },
                {
                    description: 'Bend the phase curve (-5..5; 0 is straight).',
                    name: 'bend',
                    signature: 'bend(amount, next?)',
                },
                {
                    description:
                        'Hard-sync: run the phase 1× to 16× faster, restarting each cycle (0–5).',
                    name: 'sync',
                    signature: 'sync(ratio, next?)',
                },
                {
                    description: 'Fold the phase back on itself (0–5).',
                    name: 'fold',
                    signature: 'fold(amount, next?)',
                },
                {
                    description:
                        'Pulse-width warp with duty cycle `width` (0–5; 2.5 is even).',
                    name: 'pwm',
                    signature: 'pwm(width, next?)',
                },
                {
                    description:
                        'Play each cycle up to 64× faster, then rest (0–5).',
                    name: 'pulsar',
                    signature: 'pulsar(amount, next?)',
                },
                {
                    description:
                        'XOR the phase with scaled copies of itself (0–5).',
                    name: 'crush',
                    signature: 'crush(amount, next?)',
                },
                {
                    description:
                        'Offset the phase by a lowpassed sine of its own output (0–5).',
                    name: 'feedback',
                    signature: 'feedback(amount, next?)',
                },
            ],
            name: 'PhaseWarp',
            seeAlso: ['Poly<Signal>'],
        },
        RangedSignal: {
            definition: 'ConstantSignal | CollectionWithRange',
            description:
                'A `Signal` whose range the engine knows, or a constant it carries along. Params that read a range, such as the bounds of `.range()`, take one.',
            examples: ["$sine('1hz').range(0, 5)"],
            name: 'RangedSignal',
            seeAlso: ['ConstantSignal', 'CollectionWithRange', 'Signal'],
        },
        ScalePattern: {
            definition: 'Pattern & { trans: Transpose }',
            description:
                'A scale-degree pattern, from `.scale(...)`: a `Pattern` whose `.trans` transposes it by scale degrees. Bare `.trans(x)` aligns as `.trans.in(x)`; `.trans.out`, `.mix`, `.squeeze`, `.squeezeout`, `.reset` and `.restart` align the other ways, as in Strudel. ' +
                'It stays a scale pattern through every pattern method.',
            examples: ["melody: $`0 1 2`.scale('c(maj)').trans('0 2').saw()"],
            name: 'ScalePattern',
            seeAlso: ['Pattern', 'ScaleSpec'],
        },
        ScaleSpec: {
            definition: '`root(scale)` | `root[chord]` | "chromatic"',
            description:
                "The scale or chord of a pattern's `.scale(...)`: a root note with an optional octave (default 4), then a scale in `()` or a chord in `[]`. " +
                'A scale is a name (`major`, `dorian`, `pentatonic minor`, …), semitones such as `(0 3 7 10)`, or a tuning such as `(just)`; a chord is a name (`maj7`, `m9`, …) or semitones such as `[0 7 16]`, with `invN` to invert it.',
            examples: [
                "melody: $`0 2 4 7`.scale('d3(dorian)').saw()",
                "pad: $`0 1 2 3`.scale('c[maj7 inv1]').saw()",
            ],
            name: 'ScaleSpec',
            seeAlso: ['ScalePattern', 'Scale', 'Chord'],
        },
        ScopeConfig: {
            definition:
                "{ timebase?: number | 'beat' | 'bar'; range?: [number, number]; trigger?: number | boolean | 'single' | ['single', number]; triggerSource?: number | 'L' | 'R' | [number, 'L' | 'R']; split?: 'vertical' | 'horizontal' | 'stereo'; height?: number }",
            description:
                "Options of `.scope()`: time window (`ms`, `'beat'`, or `'bar'`; defaults to `500 ms`, or `'bar'` for gates/triggers), voltage range, trigger mode/threshold and optional alignment lane (`triggerSource`), vertical height in pixels, and split layout.",
            examples: [
                "lfo: $sine('2hz').scope({ range: [-5, 5], timebase: 'bar' })",
                "osc: $saw('c3').scope({ timebase: 20, trigger: false, height: 140 })",
            ],
            name: 'ScopeConfig',
            seeAlso: ['Collection'],
        },
        ScopeSignal: {
            definition: 'Signal | Signal[]',
            description:
                'What `$scopeXY` draws: signals and collections, or an array mixing them. Every lane is its own trace, its left side x and its right side y.',
            examples: ["$scopeXY($stereo($sine('c3'), $sine('g3')))"],
            name: 'ScopeSignal',
            seeAlso: ['Signal'],
        },
        SignalGroup: {
            definition: 'from $g1 | $g2 | $g3',
            description:
                "A param value tagged into a group by `$g1`, `$g2` or `$g3`. Params in different groups multiply within a module, so its lane count is the product of the groups' widths; params in one group cycle against each other as usual, and untagged params are group 0. " +
                'Lower-numbered groups vary fastest across the lanes.',
            examples: [
                "tone: $sine($g1(['c3', 'e3', 'g3'])).amp($g2([1, 5]))  // 3 pitches × 2 levels = 6 voices",
            ],
            name: 'SignalGroup',
            seeAlso: ['Poly<Signal>'],
        },
        WavMeta: {
            definition:
                '{ path; lanes; sampleRate; frameCount; duration; bitDepth; pitch?; bpm?; beats?; loops; cuePoints; … }',
            description:
                'What `$wavMeta` reads from a WAV file: its lanes, length and format, and the tempo, pitch, loops and cue points it carries. Times are in seconds.',
            examples: [
                "const loop = '/wavs/loop.wav'\n$setTempo($wavMeta(loop).bpm ?? 120)",
            ],
            name: 'WavMeta',
            seeAlso: ['BufferOutputRef'],
        },
    };
