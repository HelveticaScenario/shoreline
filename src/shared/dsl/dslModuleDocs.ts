/**
 * Modules the DSL builds from other modules: their TypeScript declarations
 * and docs, which the generated Monaco typings and the Docs panel's Modules
 * page both read.
 */
import type { ModuleSchema } from '@modular/core';

import { CLOCK_GLOBAL, CLOCK_MODULE } from './libTypeNames';
import {
    functionToReferenceEntry,
    moduleToReferenceEntry,
    type FunctionDoc,
    type ReferenceEntry,
} from './referenceDocs';
import type { Schemas } from './schemaTypeResolver';
import { superDefaults } from './superDefaults';

const DELAY: FunctionDoc = {
    chainable: true,
    declarations: [
        '$delay(input: Collection | CollectionWithRange, time: Poly<Signal>, opts?: { feedback?: Poly<Signal>; feedbackCb?: (mixed: Collection) => Collection | CollectionWithRange; maxTime?: number }): Collection',
    ],
    docs: {
        categories: ['effect'],
        description:
            'A delay line whose echoes feed back into it. It returns only the echoes, so mix the dry signal back in for a classic echo.',
        examples: [
            {
                code: "echo: $mix([\n  src := $saw('c3'),\n  $delay(src, 0.25, { feedback: 3 }),\n])",
                title: 'Echoes beside the dry signal',
            },
            {
                code: "dark: $saw('c3').delay(0.5, {\n  feedbackCb: (m) => m.lpf('800hz'),\n})",
                title: 'Darker with every repeat',
            },
        ],
        sections: [],
        summary: 'Delay with feedback',
    },
    params: {
        input: 'The signal to echo',
        opts: '`feedback`: how much of each echo returns, clamped to 0–5 with 5 unity (default 2.5; at 0 you still hear one echo); `feedbackCb`: processes the input and returning echoes before each pass, so a filter there darkens every repeat; `maxTime`: the longest `time` in seconds, which sizes the buffer (default 5)',
        time: 'Seconds from the input to its first echo, up to `maxTime`',
    },
    returns: { description: 'The echoes, without the dry signal' },
};

const GRID: FunctionDoc = {
    declarations: [
        "$grid(steps?: string, options?: { mode?: 'note'; lanes?: number; scale?: string; struct?: string }): CycleOutputs",
        "$grid(steps: string, options: { mode: 'kit' }): KitOutputs<DefaultKit>",
    ],
    docs: {
        categories: ['sequencer'],
        description:
            "A step sequencer for a grid controller, playing mini-notation written as `<steps>*N`: N steps to a cycle, so it plays exactly as it would in `` $`…` ``. A step written on the grid is written back into the patch. In `mode: 'kit'` each comma voice plays one hit of the default kit, read through `.k` (`drums.k.bd`), and loops at its own length.",
        examples: [
            {
                code: "const seq = $grid('<c3 - e3 _ g3 - <b3 c4> ->*8')\nlead: $saw(seq).amp($perc(seq))",
                title: 'A melody',
            },
            {
                code: "const drums = $grid(\n  `<\n  bd - - -,\n  -  - sd -,\n  ch ch? ch*2\n>*16`,\n  { mode: 'kit' },\n)\nkick: $tr909.kick(drums.k.bd)\nsnare: $tr909.snare(drums.k.sd)\nhats: $tr808.hiHat(drums.k.ch)",
                title: 'A drum kit',
            },
        ],
        sections: [
            {
                body: "The steps sit between `<` and `>*N`. Each step is a note (`c3`, `c3:M7`, `x`), notes played together (`[c3,e3]`) or a rest (`-`, `~`); `_` holds the step before it. A step takes a velocity (`c3'4`), a ratchet (`c3*2`, `*3`, `*4`) and a chance (`c3?`, `c3?0.3`), and `<c3 e3>` plays one of its steps per loop. N is 1 to 256, 16 when the grid writes the first steps. Anything else is refused with the way to write it as steps.",
                examples: [],
                title: 'Steps',
            },
        ],
        summary: 'Step sequencer for a grid',
    },
    experimental: true,
    params: {
        options:
            "`mode`: `'note'` or `'kit'` (default `'note'`); `lanes`: how many notes can sound at once in note mode, 1 to 64 (default 1); `scale`: in note mode, a scale (`'c(minor)'`) whose degrees the steps are, as in `.scale(...)`, so changing it moves every step into the new scale; `struct`: in note mode, steps of `x` and rests written as `<steps>*N` (`'<x - x x>*8'`) that play the note sounding at each `x`, as in `.struct(...)`",
        steps: 'The steps, as `<steps>*N`: a string the grid can write back',
    },
    returns: {
        description:
            "The `$cycle` playing the steps, with each hit's lane as `.k` in kit mode",
    },
};

/** Every DSL-built module, in name order. `$super` states its defaults, read
 *  from the modules it stands in for, so it is listed only beside them. */
export function dslModules(schemas: readonly ModuleSchema[]): FunctionDoc[] {
    const docs = [DELAY, GRID];
    const defaults = superDefaults(schemas);
    if (defaults) {
        const { unison, detune, width } = defaults;
        docs.push({
            chainable: true,
            declarations: [
                '$super(freq: Poly<Signal>, cb: (freq: UnisonOutputs, options: { phaseOffset: CollectionWithRange }) => Collection | CollectionWithRange, options?: { unison?: number; detune?: Poly<Signal>; width?: Poly<Signal> }): Collection',
            ],
            docs: {
                categories: ['oscillator'],
                description:
                    'A detuned, stereo-spread unison stack of any voice: the copies are folded into one stereo lane per note the way `$supersaw` spreads its saws. Pass `phaseOffset` on to the oscillator so the copies never all line up.',
                examples: [
                    {
                        code: "lead: $super('c3', (freq, { phaseOffset }) =>\n  $saw(freq, { phaseOffset }),\n)",
                        title: 'A super saw',
                    },
                    {
                        code: "pad: $super(\n  'c3:m9',\n  (freq, { phaseOffset }) =>\n    $pulse(freq, { phaseOffset }).lpf('c6'),\n  { unison: 3, detune: 0.3 },\n).track({ gain: 4 })",
                        title: 'A filtered pulse chord',
                    },
                    {
                        code: 'lead: $`c3 e3 g3 b3`.super((freq, { phaseOffset }) =>\n  $saw(freq, { phaseOffset }),\n)',
                        title: 'A melody through the stack',
                    },
                ],
                sections: [],
                summary: 'Unison stack of any voice',
            },
            params: {
                cb: "Builds one voice from the copies' pitches",
                freq: "The note's pitch",
                options: `\`unison\`: copies per note (default ${unison}); \`detune\`: semitones between the lowest and highest copy (default ${detune}); \`width\`: how far the copies fan out, 0 centred to 5 hard left and right (default ${width})`,
            },
            returns: { description: 'One stereo lane per note' },
        });
    }
    return docs;
}

/** Every module the docs list. One named with a leading `_` is internal, and
 *  the clock is read as `$clock`. */
export function moduleEntries(schemas: Schemas): ReferenceEntry[] {
    const clock = schemas.find(({ name }) => name === CLOCK_MODULE);
    return [
        ...schemas
            .filter(({ name }) => !name.startsWith('_'))
            .map(moduleToReferenceEntry),
        ...(clock
            ? [
                  {
                      ...moduleToReferenceEntry(clock),
                      name: CLOCK_GLOBAL,
                      signature: CLOCK_GLOBAL,
                  },
              ]
            : []),
        ...dslModules(schemas).map(functionToReferenceEntry),
    ];
}
