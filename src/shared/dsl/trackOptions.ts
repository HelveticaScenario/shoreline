import { VIDEO_LEVEL_RANGES, type VideoLevel } from '../video/videoMix';

/**
 * Fields of the option objects taken by `.track()` and `.pianoroll()`. The
 * generated DSL lib declares each interface from these and lists them in the
 * method's own JSDoc, and the Docs panel renders the same fields.
 */

export interface OptionField {
    name: string;
    type: string;
    doc: string;
}

export const TRACK_OPTIONS: readonly OptionField[] = [
    {
        doc: 'Gain on the `.gain()` scale (5 = unity, 12 dB per step of 1), applied after the mixdown',
        name: 'gain',
        type: 'Poly<Signal>',
    },
    {
        doc: 'Pan position (-5 = left, 0 = center, +5 = right). Default 0. Stereo tracks only',
        name: 'pan',
        type: 'Poly<Signal>',
    },
    {
        doc: 'How far the lanes fan out across the stereo field (0 = none, 5 = edge to edge). Default 0. Stereo tracks only',
        name: 'spread',
        type: 'LaneSum<Signal>',
    },
    {
        doc: "Buses this track also feeds with its final signal, after its gain, pan, mute and solo and those of each group it plays into: a bus track's name, a `[name, level]` pair, where level is linear (5 = full, 0 = none), or an array of them",
        name: 'sends',
        type: 'Send | Send[]',
    },
];

/** The option that sets `name`, documented as `what`, then its range and default. */
const levelOption = (name: VideoLevel, what: string): OptionField => {
    const { default: unset, max, min } = VIDEO_LEVEL_RANGES[name];
    return {
        doc: `${what}, ${min}..${max} (default ${unset})`,
        name,
        type: 'VideoLevel',
    };
};

export const VIDEO_TRACK_OPTIONS: readonly OptionField[] = [
    levelOption('opacity', 'How much the picture covers what is under it'),
    {
        doc: "How its colors combine with those under it (default `'normal'`, which covers them)",
        name: 'blend',
        type: 'VideoBlend',
    },
    levelOption('x', 'Moves the picture right by that much of the frame'),
    levelOption('y', 'Moves the picture up by that much of the frame'),
    levelOption('zoom', 'Size of the picture about its center'),
    levelOption('hue', 'Turns added to every hue'),
    levelOption('saturation', 'Strength of the colors, from gray up'),
];

export const PIANOROLL_OPTIONS: readonly OptionField[] = [
    {
        doc: "High while a note sounds. A sequencer's own gate by default; without one, a note starts whenever the pitch moves to another semitone. Setting it on a pattern draws what plays rather than the pattern",
        name: 'gate',
        type: 'Signal | Signal[]',
    },
    {
        doc: "'single' draws every voice in the accent colour, 'rainbow' gives each voice its own hue (default 'single')",
        name: 'color',
        type: "'single' | 'rainbow'",
    },
    {
        doc: 'Lowest and highest note shown, lowest first (default: fits the notes played)',
        name: 'range',
        type: '[Note | number, Note | number]',
    },
    {
        doc: "Bars the roll spans: how far back a signal's roll looks (default 8), or how wide a pattern's roll is (default: one repeat up to 32 bars, else 8)",
        name: 'history',
        type: 'number',
    },
    {
        doc: 'Draw the exact pitch as a line over the notes: centred on a key when in tune, below it when flat (default false)',
        name: 'trace',
        type: 'boolean',
    },
];

/** The fields a bus's own track takes: a bus cannot send to another bus. */
export const BUS_TRACK_OPTIONS: readonly OptionField[] = TRACK_OPTIONS.filter(
    (f) => f.name !== 'sends',
);

/** One-line type expression, e.g. `interface { gain?: Poly<Signal>; ... }`. */
export function optionsDefinition(fields: readonly OptionField[]): string {
    return `interface { ${fields.map((f) => `${f.name}?: ${f.type};`).join(' ')} }`;
}

/** Interface members with JSDoc, indented for the generated lib. */
export function renderOptionMembers(fields: readonly OptionField[]): string {
    return fields
        .map((f) => `  /** ${f.doc} */\n  ${f.name}?: ${f.type};`)
        .join('\n');
}

/**
 * Markdown list of the fields as JSDoc body lines, for a method whose hover
 * should show the options without following the interface.
 */
export function renderOptionsJsDocList(fields: readonly OptionField[]): string {
    return fields
        .map((f) => `   * - \`${f.name}\` (\`${f.type}\`): ${f.doc}`)
        .join('\n');
}
