/**
 * Assets bundled with the app. A patch names one by a path starting with
 * `builtin/`, which never collides with a workspace path (those start with
 * `/`). The files live in `assets/builtin`, at the path after the prefix.
 */
export const BUILTIN_PREFIX = 'builtin/';

/** A bundled wavetable, documented on the Docs panel's Built-ins page. */
export interface BuiltinWavetable {
    /** The path a patch writes, starting with `builtin/`. */
    path: string;
    /** How the frames sound and change across the table. */
    description: string;
}

/** Introduces the Mutable Instruments tables on the Built-ins page. */
export const MI_TABLES_INTRO =
    "The wavetables of Mutable Instruments' Plaits, Beads, and Braids by Emilie Gillet";

const MI_TABLES: [name: string, description: string][] = [
    ['harmonics', 'A single sine at each harmonic from 1 to 16 in turn.'],
    [
        'harmonics-wide',
        'A single sine at harmonics 2, 3, 4, 6, 8, 12, 16 and 24 in turn.',
    ],
    [
        'quadra',
        'Four consecutive odd harmonics at levels 1, 1/2, 1, 1/2. The lowest of them climbs from the 5th to the 49th harmonic across the table.',
    ],
    [
        'comb',
        'The first n harmonics at equal level, n running through 2, 3, 5, 8, 13, 21, 34 and 55.',
    ],
    [
        'pair',
        'The first n harmonics, each with a partner two octaves up at half its level, higher harmonics louder. n runs from 2 to 16 in steps of 2.',
    ],
    [
        'triangles',
        'Band-limited triangle waves stacked at neighbouring harmonics, the stack growing larger and reaching higher across the table.',
    ],
    [
        'organ',
        "Sixteen drawbar registrations of a tonewheel organ's nine drawbars, from 16' to 1'.",
    ],
    [
        'tri-saw',
        'A triangle with a saw added at harmonics 1 to 8, then a saw with a triangle added at harmonics 8 back down to 1.',
    ],
    [
        'pulse',
        'A pulse whose width narrows from 1/2 (a square) through 2/5, 1/3, 1/4, 1/5, 1/8 and 1/16 to 1/32.',
    ],
    [
        'bursts',
        'A burst of sine followed by silence. As the burst shortens, the sine inside it rises, from 2 to 32 cycles per frame.',
    ],
    [
        'band-pass',
        'A sine that fades out over the frame, like a ringing band-pass filter struck once per cycle, its pitch rising from 3 to 24 times the fundamental.',
    ],
    [
        'sine-power',
        'A sine with a 16-harmonic saw added, raised to ever higher powers so the wave pinches into sharp peaks.',
    ],
    [
        'formants',
        'Three decaying sine formants per cycle, their frequencies rising across the table.',
    ],
    [
        'digital-formants',
        'Three decaying formants, each driven hard into a soft clipper, their frequencies rising across the table.',
    ],
    ['male', "Braids' male voice waves."],
    ['choir', "Braids' choir waves."],
    ['digital', "Braids' digital waves."],
    ['drone', "Braids' drone waves."],
    ['metal', "Braids' metallic waves."],
    ['fantasy', "Braids' fantasy waves."],
    [
        'braids',
        'Sixteen consecutive Braids waves, kept in their original shape.',
    ],
    [
        'fm-octave',
        'Phase modulation with the carrier an octave above the modulator, the modulation growing from none to its deepest.',
    ],
    [
        'fm-sub',
        'Phase modulation with the modulator an octave below the carrier, the modulation growing from none to its deepest.',
    ],
    [
        'fm-bell',
        'Phase modulation with the modulator at three times the carrier, the modulation growing from none to its deepest.',
    ],
    [
        'fm-bright',
        'Phase modulation with the modulator at eight times the carrier, the modulation growing from none to its deepest.',
    ],
];

/** A bundled line drawing, documented on the Docs panel's Built-ins page. */
export interface BuiltinDrawing {
    /** The path a patch writes, starting with `builtin/`. */
    path: string;
    /** What the drawing shows. */
    description: string;
}

/** Every bundled SVG drawing, each one continuous line. */
export const BUILTIN_DRAWINGS: readonly BuiltinDrawing[] = [
    {
        path: `${BUILTIN_PREFIX}drawings/plover.svg`,
        description:
            'A piping plover standing on one leg, with its eye, collar, wing and tail drawn in.',
    },
    {
        path: `${BUILTIN_PREFIX}drawings/shapes.svg`,
        description:
            'A four-frame animation at one frame a second: a circle, a square, a triangle and a star.',
    },
];

/** Every bundled wavetable WAV. */
export const BUILTIN_WAVETABLES: readonly BuiltinWavetable[] = MI_TABLES.map(
    ([name, description]) => ({
        path: `${BUILTIN_PREFIX}tables/mi/${name}.wav`,
        description,
    }),
);

/** A bundled sample, documented on the Docs panel's Built-ins page. */
export interface BuiltinSample {
    /** The path a patch writes, starting with `builtin/`. */
    path: string;
    /** What the recording is and how it divides. */
    description: string;
}

/** Every bundled sample WAV, for `$sampler` and the granular modules. */
export const BUILTIN_SAMPLES: readonly BuiltinSample[] = [
    {
        path: `${BUILTIN_PREFIX}wavs/amen.wav`,
        description:
            'The Amen break: four bars of drums at about 137.5 BPM, sixteen beats in all.',
    },
];

/** A bundled impulse response, documented on the Docs panel's Built-ins page. */
export interface BuiltinIr {
    /** The path a patch writes, starting with `builtin/`. */
    path: string;
    /** The space or device and how it sounds. */
    description: string;
    /** Who made the recording, where it comes from and its licence. */
    credit: string;
}

/** Introduces the impulse responses on the Built-ins page. */
export const IRS_INTRO =
    'Impulse responses of real spaces, plates and springs for $convolve, trimmed to their tails and levelled.';

const OPENAIR = 'OpenAIR, www.openairlib.net, CC BY 4.0';
const OPENAIR_YORK = `Audiolab, University of York; ${OPENAIR}`;
const FREESOUND_BY = 'freesound.org, CC BY 4.0';
const FREESOUND_CC0 = 'freesound.org, CC0';

const IRS: [name: string, description: string, credit: string][] = [
    [
        'york-minster',
        'York Minster, a vast Gothic cathedral: a long, even wash of about 8 seconds.',
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'hamilton-mausoleum',
        'Hamilton Mausoleum, a stone dome with one of the longest echoes of any building: over 13 seconds of tail.',
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'st-albans-lady-chapel',
        'The Lady Chapel of St Albans Cathedral: a smooth, mid-sized hall of about 3 seconds.',
        `Marcin Gorzel, Gavin Kearney, Aglaia Foteinou, Sorrel Hoare and Simon Shelley, ${OPENAIR_YORK}`,
    ],
    [
        'st-andrews-church',
        "St Andrew's, a small parish church: warm and short, under 2 seconds.",
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'reactor-hall',
        'The concrete hall of a decommissioned research reactor: a bright, metallic 7 seconds.',
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'factory-warehouse',
        "An empty warehouse of Terry's chocolate factory in York: a dark, slow industrial decay.",
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'stairwell',
        'A stairwell at the University of York: hard, fluttering reflections.',
        `Simon Shelley, ${OPENAIR_YORK}`,
    ],
    [
        'maes-howe',
        'Maes Howe, a Neolithic stone tomb in Orkney: a tight, boxy chamber under a second long.',
        `Damian T. Murphy, ${OPENAIR_YORK}`,
    ],
    [
        'railway-tunnel',
        "The middle of Edinburgh's Innocent Railway Tunnel: a long tube with a hollow, ringing tail.",
        OPENAIR,
    ],
    [
        'snowy-forest',
        'A snowy forest in Koli National Park, Finland: sparse, distant echoes over a quiet tail.',
        `Andrew Chadwick and Simon Shelley, ${OPENAIR_YORK}`,
    ],
    [
        'concrete-tunnel',
        'A long underground concrete tunnel: a dark, booming tail of about 6 seconds.',
        `"Concrete Tunnel 05" by recordinghopkins, ${FREESOUND_BY}`,
    ],
    [
        'studio',
        'Studio B at Middle Tennessee State University, heard from the far side of the room: a short, natural live room.',
        `"Studio B Far" by recordinghopkins, ${FREESOUND_BY}`,
    ],
    [
        'bathroom',
        'A small tiled bathroom: bright and close, gone in about a second.',
        `"Bathroom - 1 - Flattened More" by Ligidium, ${FREESOUND_CC0}`,
    ],
    [
        'plate',
        'A large 1950s German analog plate, lightly damped: dense, dark and smooth, about 7 seconds.',
        `"Large Dark Plate 04" by recordinghopkins, ${FREESOUND_BY}`,
    ],
    [
        'plate-quadraverb',
        'The plate of a 1989 Alesis Quadraverb, a classic digital rack reverb: short and glassy.',
        `"QV_Plate_dec10_diff5" by mansardian, ${FREESOUND_BY}`,
    ],
    [
        'spring-fisher',
        'A 1960s Fisher K-10 tube spring reverb: the twangy, splashy drip of surf guitar.',
        `"FISHER K10 STEREO" by derickgtwk, ${FREESOUND_CC0}`,
    ],
    [
        'spring-re301',
        'The spring reverb of a Roland RE-301 Chorus Echo: a long, boingy shimmer, in mono.',
        `"Roland RE-301 Spring Reverb Impulse" by 0e0, ${FREESOUND_CC0}`,
    ],
];

/** Every bundled impulse response WAV. */
export const BUILTIN_IRS: readonly BuiltinIr[] = IRS.map(
    ([name, description, credit]) => ({
        path: `${BUILTIN_PREFIX}irs/${name}.wav`,
        description,
        credit,
    }),
);

/** The path of every bundled WAV. */
export const BUILTIN_WAV_PATHS: readonly string[] = [
    ...BUILTIN_WAVETABLES,
    ...BUILTIN_SAMPLES,
    ...BUILTIN_IRS,
].map((asset) => asset.path);
