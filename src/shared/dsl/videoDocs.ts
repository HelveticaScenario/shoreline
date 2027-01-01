/**
 * Documentation for the `$v` video namespace. One table feeds both the
 * generated Monaco typings (JSDoc plus declarations) and the Docs panel's
 * Video page, so the two cannot drift.
 */

import { MAX_PICTURE } from '../video/videoMix';
import { VIDEO_TRACK_OPTIONS } from './trackOptions';

export interface VideoDocParam {
    name: string;
    description: string;
}

export interface VideoDoc {
    /** Member of `$v`, e.g. `ramp` for `$v.ramp`. */
    name: string;
    group: string;
    /** Paragraphs separated by a blank line. */
    description: string;
    params: VideoDocParam[];
    /** Complete patches; each must run as written. */
    examples: string[];
    /** TypeScript member declarations, one per overload. */
    declarations: string[];
}

/** Section order on the Video help page. */
export const VIDEO_GROUPS = [
    'Generators',
    'Warping',
    'Filters',
    'Color',
    'Post',
    'Math',
    'Shaping',
    'Compositing',
    'Memory',
    'Output',
];

export const VIDEO_INTRO = {
    description:
        "Video synthesis. Patches build a graph of signals that is drawn per pixel behind the code in the editor when a patch labels one, as in `back: $v.osc(10)`. View, Toggle Performance Window (Control+Shift+V on macOS, Ctrl+Shift+Y elsewhere) opens a second window for an audience that shows the same picture with the code laid over it, in a font, size and opacity of its own, set in the Perform tab of the sidebar; View, Toggle Performance Code (Control+Shift+H) fades that code in and out. While the window is open, the picture behind the code takes the shape and resolution of that window, and a copy of the window shows in the corner of the editor. Video signals cannot be connected to audio inputs.\n\nEvery video signal is a color with an alpha at each pixel. A number, such as the frequency of an oscillator or a mix amount, can be given a signal too, and reads its brightness; a gray signal, such as an oscillator or a ramp, gives the same value in every channel. The generators draw at the position of each pixel, so `$v.osc(10)` already varies across the frame; their config takes other coordinates when you want them. As in Hydra, channels may go below 0 or above 1 from one function to the next; they are clipped to 0..1 only where the picture is shown, where a frame is stored for the next, and where a track is read by its name.\n\nLabelled pictures are layers over black: each covers those on the lines above it by its alpha, so an opaque one hides them and `.mask` or `.luma` lets them through. As on a sound, `_` in front of the label hides a picture, and `S_` hides the other pictures. The Video Mixer, opened from the bar at the foot of the window, does both with buttons. The name of a label reads as its picture anywhere in the patch, empty while the picture is muted, so `glow: back.blur()` builds on `back`. A picture held in a `const` keeps what a name clips: values outside 0..1, and the pattern past the frame border.\n\nIn its own line, a label's name is its picture one frame ago, before its `.track()` options and its mute, so `trail: trail.scale(1.02).mult(0.95).layer($v.hsv(0.6).mask($v.shape(0.1)))` builds on itself.\n\nA label that ends in `$` and a number from 1 to 15, as in `loop$1: $v.osc(10)`, plays its picture into that number and not onto the screen. `$v.src(1)` reads the last finished frame of picture 1 anywhere in the patch, so several tracks can build on one picture, and `$v.src(0)` reads the screen. Where nothing covers picture 1 it is transparent, so a track that shows `$v.src(1)` lets those under it through there. `S_` hides only the others of the same number.\n\nA label that ends in `$` and the name of a group, as in `dot$shapes: $v.hsv(0.6).mask($v.shape(0.1))`, plays its picture into the track `shapes: $v.group((mix) => mix.bloom())`, which processes its tracks as one picture. `S_` on a track in a group hides the group's other tracks and those outside it.\n\nEnd a labelled picture with `.track({ ... })` to set how it mixes: `opacity` fades it, `blend` picks how its colors combine with those under it, and `hue` and `saturation` change its colors. `x`, `y` and `zoom` place the finished picture as a frame, so the tracks under it show around it, where `.scroll` and `.scale` move the pattern within the frame. Each but `blend` takes a number, a slider or an audio signal. In other lines, the name of the label reads the picture after all of these but `blend`, so it fades with its track.\n\n`$v.setEndOfChainCb((mix) => mix.blur())` processes the finished screen, and `$v.setMainOpacity(0.5)` fades it.\n\nSliders, buttons and audio signals can be passed anywhere a number is accepted, and the picture follows them live. A pattern is an audio signal like any other, and its values are used as they are, so `` $`0 0.25 0.5 0.75` `` steps through four hues a cycle. Audio signals are sampled about 60 times a second and used in volts as the audio graph produces them, so scale them to the range an input expects, for example `.range(0, 1)`; `.range(min, max)` on a video signal sets any other range, such as `.range(1, 3)` for a zoom of one to three times. A signal of several lanes, such as a chord or a stereo pair, is summed to one.",
    examples: [
        'back: $v.osc(10).kaleid(6).hsv()',
        'back: $v.osc(10, $v.time).hsv()\nshape: $v.hsv(0.6).mask($v.polygon(5))',
        "back: $v.osc(10, $v.time).hsv()\nglow: $v.noise(3, $v.time)\n  .hsv()\n  .track({\n    opacity: $sine('0.2hz').range(0.2, 1),\n    blend: 'screen',\n    zoom: 0.5,\n    x: 0.2,\n  })",
        'back: $v.osc(10, $v.time).hsv()\ntrail: trail\n  .scale(1.03)\n  .mult(0.95)\n  .layer($v.hsv($v.time).mask($v.shape(0.1)))',
        "back: $v.hsv(\n  $slider('Hue', 0.3, 0, 1),\n  1,\n  $slider('Level', 1, 0, 1),\n)",
        'back: $v.hsv(\n  $`0 0.25 0.5 0.75`,\n  1,\n  $arrange([2, $`1 0.5`], [1, $`1`]),\n)',
        "shape: $v.hsv(\n  $sine('0.2hz').range(0, 1),\n  1,\n  $v.shape($sine('1hz').range(0.1, 0.4)),\n)",
        "back: $v.hsv($sine(['0.1hz', '0.13hz']).range(0, 0.5))",
    ],
};

/** The type of the numbers a picture can have. */
const PICTURE_NUMBERS = Array.from(
    { length: MAX_PICTURE + 1 },
    (_, picture) => picture,
).join(' | ');

export const VIDEO_DOCS: VideoDoc[] = [
    {
        name: 'time',
        group: 'Generators',
        description:
            'Seconds since the patch started. It stands still while the patch is stopped and starts again from 0 when the patch is restarted. Use it as a phase to animate an oscillator.',
        params: [],
        examples: ['back: $v.solid($v.osc(4, $v.time), 0, 0)'],
        declarations: ['readonly time: VideoSignal;'],
    },
    {
        name: 'ramp',
        group: 'Generators',
        description:
            'Scan ramp over the frame. Oscillators, shapes and the other modules turn ramps into patterns, so moving or turning a ramp moves or turns everything built from it.',
        params: [
            {
                name: 'axis',
                description:
                    "`'horizontal'` 0..1 across (default), `'vertical'` 0..1 up, `'radial'` distance from the center (0.5 at the top and bottom edges), `'angular'` angle around the center, 0..1 once around",
            },
            {
                name: 'config.zoom',
                description:
                    'Magnification about the center; above 1 enlarges the pattern (default 1)',
            },
            {
                name: 'config.rotate',
                description:
                    'Turns; positive turns the pattern clockwise (default 0)',
            },
            {
                name: 'config.shiftX',
                description:
                    'Horizontal move as a fraction of the width; positive moves right (default 0)',
            },
            {
                name: 'config.shiftY',
                description:
                    'Vertical move as a fraction of the height; positive moves up (default 0)',
            },
        ],
        examples: [
            "back: $v.solid($v.ramp(), $v.ramp('vertical'), 0.5)",
            "back: $v.hsv(\n  $v.osc(6, $v.time, 0, { input: $v.ramp('radial') }),\n)",
            "back: $v.hsv(\n  $v.ramp('angular', { rotate: $v.time.osc(0.1) }),\n)",
            "back: $v.solid(\n  $v.osc(8, 0, 0, {\n    input: $v.ramp('horizontal', {\n      rotate: 0.125,\n      zoom: 2,\n    }),\n  }),\n  0.2,\n  0.5,\n)",
        ],
        declarations: [
            "ramp(\n    axis?: 'horizontal' | 'vertical' | 'radial' | 'angular',\n    config?: {\n        zoom?: VideoValue;\n        rotate?: VideoValue;\n        shiftX?: VideoValue;\n        shiftY?: VideoValue;\n    },\n): VideoSignal;",
        ],
    },
    {
        name: 'osc',
        group: 'Generators',
        description:
            'A wave: `freq` cycles across the frame, offset by `phase` cycles. `config.input` runs it along another signal instead, `freq` cycles per unit of that signal, such as a radial ramp for rings or `$v.time` for a pulse that changes over time. The wave is gray unless `offset` splits it into color: as in Hydra, red runs that far behind green and blue that far ahead, though here the offset is in cycles rather than radians. Where a number is wanted, a split wave gives its brightness, as any color does.',
        params: [
            {
                name: 'freq',
                description:
                    'Cycles across the frame, or per unit of `config.input` (default 10)',
            },
            { name: 'phase', description: 'Offset in cycles (default 0)' },
            {
                name: 'offset',
                description:
                    'Cycles red runs behind green and blue ahead of it (default 0, a gray wave)',
            },
            {
                name: 'config.shape',
                description:
                    "`'sine'` (default), `'triangle'`, `'saw'` or `'square'`",
            },
            {
                name: 'config.input',
                description:
                    'What the wave runs along (default the horizontal ramp, 0 to 1 across the frame)',
            },
        ],
        examples: [
            'back: $v.solid($v.osc(8), 0, 0)',
            'back: $v.osc(10, $v.time.mult(0.1), 0.2)',
            "back: $v.solid(\n  $v.osc(3, $v.time, 0, { shape: 'saw' }),\n  $v.osc(5, 0, 0, { input: $v.ramp('vertical') }),\n  0.3,\n)",
        ],
        declarations: [
            "osc(\n    freq?: VideoValue,\n    phase?: VideoValue,\n    offset?: VideoValue,\n    config?: { shape?: 'sine' | 'triangle' | 'saw' | 'square'; input?: VideoValue },\n): VideoSignal;",
        ],
    },
    {
        name: 'fromAudio',
        group: 'Generators',
        description:
            'The recent audio-rate samples of an audio signal, laid along `position`: 0 is the oldest sample in the window and 1 the newest. Values are in volts, as the audio graph produces them, interpolated between samples. With the default horizontal ramp for `position` this is a scope: compare it with the vertical ramp to draw the wave. Unlike an audio signal used directly as an input, which is read once per frame, this shows every sample.',
        params: [
            {
                name: 'signal',
                description:
                    'An audio signal, such as an oscillator, an envelope or a pattern; several lanes are summed to one',
            },
            {
                name: 'position',
                description:
                    'Where along the window to read, 0 to 1 (default the horizontal ramp)',
            },
            {
                name: 'config.samples',
                description:
                    'Samples the window spans, 2 to 4096 (default 512; at 48 kHz, 48 samples are 1 ms)',
            },
            {
                name: 'config.trigger',
                description:
                    'Start the window at a rising zero crossing so a periodic wave holds still (default true)',
            },
        ],
        examples: [
            "wave: $v.hsv(\n  0.35,\n  1,\n  $v.invert(\n    $v.comparator(\n      $v.diff(\n        $v.ramp('vertical'),\n        $v.add(\n          0.5,\n          $v.mult($v.fromAudio($sine('110hz')), 0.08),\n        ),\n      ),\n      0.01,\n      0.01,\n    ),\n  ),\n)",
            "wave: $v.hsv(\n  $v.fromAudio($saw('55hz'), $v.ramp('radial'), {\n    samples: 1024,\n  }),\n  1,\n  1,\n)",
        ],
        declarations: [
            'fromAudio(signal: Collection | CollectionWithRange, position?: VideoValue, config?: { samples?: number; trigger?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'scopeXY',
        group: 'Generators',
        description:
            'An XY oscilloscope of a stereo signal: its left side moves a glowing beam across the frame and its right side moves it up, drawn from every audio sample, so `$stereo` of two sines a fifth apart traces a Lissajous figure, and a stereo wav holding a drawing in its two channels draws it. The beam is white, its opacity its brightness, on a transparent background, so laid over black it shows as a gray beam with a soft glow, laid over other signals it adds light, multiplying it by a color tints it, and `.a` reads its brightness as a gray. It can be warped and blurred like any video signal. Each frame the trail fades by `persistence` and the newest samples are drawn over it. `intensity`, `persistence` and `lineWidth` take sliders and audio signals as well as numbers, read once a frame and held within their ranges; they have one value for the whole beam, so they do not take video signals.\n\nEach lane draws its own trace. A mono lane is both sides at once, so it draws a diagonal line.',
        params: [
            {
                name: 'signal',
                description:
                    'A stereo audio signal, or an array of them: left is horizontal, right is vertical, and each lane is a trace',
            },
            {
                name: 'config.fit',
                description:
                    "How the scope's voltage box fills the frame, matching `$v.video`: `'cover'` fills it and crops the overflow, `'contain'` fits the whole box inside the frame, `'stretch'` ignores the aspect ratio (default `'cover'` for `$svg`, `'stretch'` otherwise)",
            },
            {
                name: 'config.xRange',
                description:
                    "Volts at the left and right edges, `[min, max]` (default [-5, 5], or the drawing's fitted X span for `$svg`)",
            },
            {
                name: 'config.yRange',
                description:
                    "Volts at the bottom and top edges, `[min, max]` (default [-5, 5], or the drawing's fitted Y span for `$svg`)",
            },
            {
                name: 'config.samples',
                description:
                    'Samples of each signal drawn per frame, 2 to 4096 (default 2048)',
            },
            {
                name: 'config.intensity',
                description:
                    'Brightness of the beam, 0 to 1 (default 0.6); a number, slider or audio signal',
            },
            {
                name: 'config.persistence',
                description:
                    'How much of the trail survives each frame, 0 to 1 (default 0.6); a number, slider or audio signal',
            },
            {
                name: 'config.lineWidth',
                description:
                    'Thickness of the beam: 1 is the standard width, 2 twice as thick, 0.5 half as thick; 0.1 to 5 (default 1); a number, slider or audio signal. The width is measured against the frame height, so the beam looks the same at any resolution',
            },
            {
                name: 'config.upsample',
                description:
                    'Draw a smooth curve between samples instead of straight segments (default false)',
            },
        ],
        examples: [
            "beam: $v.scopeXY($stereo($sine('c3'), $sine('g3')))",
            "beam: $v.mult(\n  $v.scopeXY($stereo($sine(['c3', 'e3']), $sine('g2')), {\n    persistence: 0.9,\n  }),\n  $v.hsv(0.4, 0.8, 1),\n)",
            "beam: $v.scopeXY($stereo($sine('110hz'), $sine('165hz')), {\n  lineWidth: 1.5,\n})",
            "beam: $v.scopeXY($stereo($sine('c3'), $sine('g3')), {\n  intensity: $slider('Beam', 0.6, 0, 1),\n  lineWidth: $sine('0.25hz').range(0.5, 3),\n})",
        ],
        declarations: [
            "scopeXY(signal: ScopeSignal, config?: { fit?: 'cover' | 'contain' | 'stretch'; xRange?: [number, number]; yRange?: [number, number]; samples?: number; intensity?: number | Collection | CollectionWithRange; persistence?: number | Collection | CollectionWithRange; lineWidth?: number | Collection | CollectionWithRange; upsample?: boolean }): VideoSignal;",
        ],
    },
    {
        name: 'noise',
        group: 'Generators',
        description:
            'Smooth gray noise between 0 and 1, simplex noise unless `config.type` names another algorithm, with about `scale` features up the frame. Its features keep their proportions in any window, and resizing the window shows more or less of the noise around the center rather than stretching it. `z` moves through the noise, which animates it when fed `$v.time`. With `config.mapX` or `config.mapY` it is read at those coordinates times `scale` instead.',
        params: [
            {
                name: 'scale',
                description:
                    'Features up the frame, or per unit of `config.mapX` and `config.mapY` (default 5)',
            },
            {
                name: 'z',
                description:
                    'Position through the noise, such as time (default 0)',
            },
            {
                name: 'config.type',
                description:
                    "`'simplex'` (default) smooth gradient noise without grid artifacts, `'perlin'` classic gradient noise, `'value'` blended random values, blockier and aligned to the grid, `'fbm'` four octaves of simplex noise for detail at several scales, like clouds, `'ridged'` four octaves of sharp creases, like mountain ridges or marble veins",
            },
            {
                name: 'config.mapX',
                description:
                    'Horizontal coordinate (default the horizontal ramp, 0 to 1 across the frame)',
            },
            {
                name: 'config.mapY',
                description:
                    'Vertical coordinate (default the vertical ramp, 0 to 1 up the frame)',
            },
        ],
        examples: [
            'clouds: $v.hsv($v.noise(6, $v.mult($v.time, 0.5)))',
            "clouds: $v.noise(3, $v.mult($v.time, 0.2), { type: 'fbm' })",
            "clouds: $v.hsv(\n  0.08,\n  0.6,\n  $v.noise(4, $v.mult($v.time, 0.1), { type: 'ridged' }),\n)",
            "clouds: $v.hsv(\n  0.6,\n  1,\n  $v.comparator(\n    $v.noise(1, $v.time, {\n      mapX: $v.mult($v.ramp('radial'), 10),\n      mapY: $v.mult($v.ramp('angular'), 6),\n    }),\n    0.5,\n    0.05,\n  ),\n)",
        ],
        declarations: [
            "noise(\n    scale?: VideoValue,\n    z?: VideoValue,\n    config?: { type?: 'simplex' | 'perlin' | 'value' | 'fbm' | 'ridged'; mapX?: VideoValue; mapY?: VideoValue },\n): VideoSignal;",
        ],
    },
    {
        name: 'voronoi',
        group: 'Generators',
        description:
            'Gray cellular noise: the distance to the nearest of a scatter of points, about `scale` cells up the frame, between 0 (on a point) and about 1. Its cells keep their proportions in any window, as for `$v.noise`. `z` moves the points, which animates the cells when fed `$v.time`. With `config.mapX` or `config.mapY` it is read at those coordinates times `scale` instead.',
        params: [
            {
                name: 'scale',
                description:
                    'Cells up the frame, or per unit of `config.mapX` and `config.mapY` (default 5)',
            },
            {
                name: 'z',
                description: 'Moves the points, such as time (default 0)',
            },
            {
                name: 'config.mapX',
                description:
                    'Horizontal coordinate (default the horizontal ramp, 0 to 1 across the frame)',
            },
            {
                name: 'config.mapY',
                description:
                    'Vertical coordinate (default the vertical ramp, 0 to 1 up the frame)',
            },
        ],
        examples: [
            "cells: $v.hsv(\n  0.55,\n  0.8,\n  $v.voronoi(1, $v.mult($v.time, 2), {\n    mapX: $v.mult($v.ramp(), 8),\n    mapY: $v.mult($v.ramp('vertical'), 5),\n  }),\n)",
            'cells: $v.voronoi(6, $v.time).invert().tint(0.1)',
        ],
        declarations: [
            'voronoi(scale?: VideoValue, z?: VideoValue, config?: { mapX?: VideoValue; mapY?: VideoValue }): VideoSignal;',
        ],
    },
    {
        name: 'polygon',
        group: 'Generators',
        description:
            'A gray mask: 1 inside a regular polygon centered on the frame, 0 outside, with a soft edge. With `config.mapX` and `config.mapY` it is centered where they are both 0.5, so adding to a ramp moves it. The bottom is always a flat side, so a polygon with an odd number of sides has a point up and one with an even number a flat side up.',
        params: [
            {
                name: 'sides',
                description: 'Number of sides, at least 3 (default 3)',
            },
            {
                name: 'size',
                description:
                    'Distance from the center to the middle of a side, as a fraction of the frame height (default 0.25)',
            },
            {
                name: 'softness',
                description:
                    'Width of the edge in the same units (default 0.01)',
            },
            {
                name: 'config.falloff',
                description:
                    "The curve the edge follows across `softness`: `'linear'` (default), `'smooth'` an S-curve that meets the inside and outside without a crease, `'smoother'` the same with flatter ends, `'in'` low for longer and rising sharply at the inside, `'out'` falling sharply at the outside",
            },
            {
                name: 'config.mapX',
                description:
                    'Horizontal coordinate (default the horizontal ramp, 0 to 1 across the frame)',
            },
            {
                name: 'config.mapY',
                description:
                    'Vertical coordinate (default the vertical ramp, 0 to 1 up the frame)',
            },
        ],
        examples: [
            'shape: $v.hsv(0.12, 1, $v.polygon(5, 0.3, 0.02))',
            'shape: $v.polygon(6, 0.2)\n  .rotate($v.mult($v.time, 0.1))\n  .tint(0.6)',
        ],
        declarations: [
            "polygon(\n    sides?: VideoValue,\n    size?: VideoValue,\n    softness?: VideoValue,\n    config?: {\n        falloff?: 'linear' | 'smooth' | 'smoother' | 'in' | 'out';\n        mapX?: VideoValue;\n        mapY?: VideoValue;\n    },\n): VideoSignal;",
        ],
    },
    {
        name: 'blur',
        group: 'Filters',
        description:
            "Averages `input` over a disk of `radius`, softening it. The input's whole sub-patch is read at sixteen nearby coordinates, so its cost is paid sixteen times: blur cheap things, or blur late. Adding a blurred copy back on top of the original is a glow.",
        params: [
            {
                name: 'radius',
                description:
                    'Radius of the disk as a fraction of the frame height (default 0.01)',
            },
        ],
        examples: [
            'shape: $v.hsv(\n  0.6,\n  1,\n  $v.blur($v.polygon(5, 0.2, 0.001), 0.04),\n)',
            'shape: $v.polygon(6, 0.18, 0.002)\n  .tint(0.12)\n  .pipe((c) => c.add(c.blur(0.04).mult(2)))',
        ],
        declarations: [
            'blur(input: VideoSignal, radius?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'bloom',
        group: 'Filters',
        description:
            'Adds a blurred copy of `input` back on top of it, so bright areas glow. It costs one blur.',
        params: [
            {
                name: 'radius',
                description:
                    'Radius of the blur as a fraction of the frame height (default 0.04)',
            },
            {
                name: 'amount',
                description:
                    'How strongly the blurred copy is added back (default 1)',
            },
        ],
        examples: [
            'shape: $v.bloom(\n  $v.hsv(0.1, 1, $v.polygon(5, 0.15, 0.002)),\n  0.05,\n  2,\n)',
            'shape: $v.polygon(6, 0.15, 0.002)\n  .tint(0.55)\n  .bloom(0.06, 2.5)',
        ],
        declarations: [
            'bloom(input: VideoSignal, radius?: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'edges',
        group: 'Filters',
        description:
            'Brightness of the steepest change around each pixel (a Sobel filter): 0 on flat areas, rising along edges. It reads `input` at the eight neighbors one pixel away, so it sees the same pixel grid at any window size. It works on the brightness of `input`.',
        params: [
            {
                name: 'amount',
                description:
                    'Gain on the result, which is clipped to 0..1 (default 1)',
            },
        ],
        examples: ['lines: $v.hsv(0.4, 1, $v.edges($v.noise(6, $v.time), 4))'],
        declarations: [
            'edges(input: VideoSignal, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'image',
        group: 'Generators',
        description:
            'A picture from the workspace folder (`.png`, `.jpg`, `.gif`, `.webp`, `.bmp` or `.avif`) as a color. It is read at the coordinate being drawn, so warps and kaleidoscopes move it like any other pattern. Paths start with `/`, the workspace folder, and cannot leave it.',
        params: [
            {
                name: 'path',
                description:
                    "File to draw, from the workspace folder: `'/pictures/photo.png'`",
            },
            {
                name: 'config.fit',
                description:
                    "How a picture of another shape fills the frame: `'cover'` (default) fills it and crops the overflow, `'contain'` fits the whole picture and leaves transparent bars, `'stretch'` ignores the aspect ratio",
            },
        ],
        examples: [
            "photo: $v.image('/pictures/photo.png')",
            "photo: $v.image('/pictures/photo.png', { fit: 'contain' })\n  .kaleid(6)\n  .hue($v.time.osc(0.05))",
        ],
        declarations: [
            "image(path: string, config?: { fit?: 'cover' | 'contain' | 'stretch' }): VideoSignal;",
        ],
    },
    {
        name: 'video',
        group: 'Generators',
        description:
            "A recording from the workspace folder (`.mp4`, `.webm`, `.mov`, `.m4v` or `.ogv`) as a color, played in a loop. The picture is muted; the video's sound is its `.audio` property, an audio signal you route like any other, such as `soundtrack: $v.video('/clips/loop.mp4').audio`. The sound plays at the same `speed` between the same `loop` points, starting when the patch starts, and has no sound at speed 0. Reading `.audio` of a file without sound is an error. Sound is read from AAC, ALAC, FLAC, MP3, Opus, Vorbis and PCM tracks of up to ten minutes. Its `._playhead` property is an audio signal giving the video's current playback position in seconds, updated each frame. Like `$v.image`, it is read at the coordinate being drawn. It plays while the patch plays, holds its frame when the patch is stopped, and starts over from its loop start when the patch starts. Changing `speed` or `loop` and running the patch again keeps the video playing from where it is. Which formats play depends on the codecs the app's browser engine includes (H.264, HEVC, VP8/VP9 and AV1); `speed` and `loop` are fixed numbers, and video cannot play backwards.",
        params: [
            {
                name: 'path',
                description:
                    "File to play, from the workspace folder: `'/clips/loop.mp4'`",
            },
            {
                name: 'config.fit',
                description:
                    "How a picture of another shape fills the frame: `'cover'` (default) fills it and crops the overflow, `'contain'` fits the whole picture and leaves transparent bars, `'stretch'` ignores the aspect ratio",
            },
            {
                name: 'config.speed',
                description:
                    'Playback rate from 0 to 16: 1 is normal speed, 0.5 half speed, 0 holds the current frame (default 1)',
            },
            {
                name: 'config.loop',
                description:
                    'Loop points in seconds as `[start, end]`; playback returns to `start` on reaching `end`. `end` defaults to the end of the file, so `[2]` loops the part from 2 seconds on',
            },
        ],
        examples: [
            "clip: $v.video('/clips/loop.mp4')",
            "clip: $v.video('/clips/loop.mp4')\n  .mult($v.hsv($v.ramp(), 0.5, 1))\n  .warp({ rotate: 0.02 })",
            "clip: $v.video('/clips/loop.mp4', {\n  speed: 0.5,\n  loop: [1, 2.5],\n})",
            "const clip = $v.video('/clips/loop.mp4')\npicture: clip\nsoundtrack: clip.audio",
            "const clip = $v.video('/clips/loop.mp4')\npicture: clip.hue(clip._playhead.mul(0.2))",
        ],
        declarations: [
            "video(\n    path: string,\n    config?: {\n        fit?: 'cover' | 'contain' | 'stretch';\n        speed?: number;\n        loop?: [start: number, end?: number];\n    },\n): VideoFile;",
        ],
    },
    {
        name: 'videoPlaylist',
        group: 'Generators',
        description:
            "Recordings from the workspace folder as one color, played one after another; after the last, the first plays again. The files are of the kinds `$v.video` plays and can differ in size. The next one loads while the current one plays. The picture is muted; the sound of the files, in the same order, is its `.audio` property, an audio signal you route like any other. Reading `.audio` when one of the files has no sound is an error. While the picture plays, the sound keeps to it: a file's sound starts with its picture, after a short silence while the picture changes. When nothing draws the picture, the sound plays by itself, with no gap between files. Its `._playhead` property is an audio signal giving the playback position in seconds within the file that is playing.\n\nThe playlist plays while the patch plays, holds its frame when the patch is stopped, and starts over from the first file when the patch starts. Changing `speed` and running the patch again keeps it playing from where it is; changing the files starts it over. A file whose format the app can't play is reported and passed over.",
        params: [
            {
                name: 'paths',
                description:
                    "Files to play in order, from the workspace folder: `['/clips/a.mp4', '/clips/b.mp4']`. A file can appear more than once",
            },
            {
                name: 'config.fit',
                description:
                    "How a picture of another shape fills the frame: `'cover'` (default), `'contain'` or `'stretch'`, as for `$v.video`",
            },
            {
                name: 'config.speed',
                description:
                    'Playback rate of every file from 0 to 16: 1 is normal speed, 0.5 half speed, 0 holds the current frame (default 1)',
            },
        ],
        examples: [
            "clip: $v.videoPlaylist([\n  '/clips/intro.mp4',\n  '/clips/loop.mp4',\n])",
            "const clips = $v.videoPlaylist(\n  ['/clips/intro.mp4', '/clips/loop.mp4'],\n  { speed: 0.5 },\n)\npicture: clips.kaleid(6)\nsoundtrack: clips.audio",
        ],
        declarations: [
            "videoPlaylist(\n    paths: readonly string[],\n    config?: { fit?: 'cover' | 'contain' | 'stretch'; speed?: number },\n): VideoFile;",
        ],
    },
    {
        name: 'camera',
        group: 'Generators',
        description:
            'The live picture of a camera as a color. It is read at the coordinate being drawn, so warps and kaleidoscopes move it like any other pattern. The first time a patch uses it the system asks whether Shoreline may use the camera; if that is refused, allow it under System Settings, Privacy & Security, Camera, and restart Shoreline.',
        params: [
            {
                name: 'config.device',
                description:
                    "Part of the camera's name, matched without regard to case, such as `'FaceTime'`; the first camera by default",
            },
            {
                name: 'config.fit',
                description:
                    "How a picture of another shape fills the frame: `'cover'` (default) fills it and crops the overflow, `'contain'` fits the whole picture and leaves transparent bars, `'stretch'` ignores the aspect ratio",
            },
        ],
        examples: [
            'camera: $v.camera()',
            "camera: $v.camera({ fit: 'contain' })\n  .kaleid(6)\n  .hue($v.time.osc(0.05))",
        ],
        declarations: [
            "camera(config?: { device?: string; fit?: 'cover' | 'contain' | 'stretch' }): VideoSignal;",
        ],
    },
    {
        name: 'screen',
        group: 'Generators',
        description:
            'The live picture of a display as a color, read at the coordinate being drawn like `$v.camera`. The first time a patch uses it the system must allow Shoreline to record the screen, under System Settings, Privacy & Security, Screen Recording; after allowing it, restart Shoreline. Showing the display Shoreline itself is on draws the picture into itself, which makes a tunnel.',
        params: [
            {
                name: 'config.display',
                description: 'Which display, counting from 1 (default 1)',
            },
            {
                name: 'config.fit',
                description:
                    "How a picture of another shape fills the frame: `'cover'` (default), `'contain'` or `'stretch'`, as for `$v.camera`",
            },
        ],
        examples: [
            'screen: $v.screen()',
            "screen: $v.screen({ display: 2, fit: 'contain' }).hue(\n  $v.time.osc(0.05),\n)",
        ],
        declarations: [
            "screen(config?: { display?: number; fit?: 'cover' | 'contain' | 'stretch' }): VideoSignal;",
        ],
    },
    {
        name: 'shape',
        group: 'Generators',
        description:
            'A gray mask: 1 inside a shape centered on the frame and 0 outside, with a soft edge. With `config.mapX` and `config.mapY` it is centered where they are both 0.5, so adding to a ramp moves it. Circles stay round at any window aspect.',
        params: [
            {
                name: 'size',
                description:
                    'Half-extent as a fraction of frame height (default 0.25)',
            },
            {
                name: 'softness',
                description:
                    'Width of the edge in the same units (default 0.01)',
            },
            {
                name: 'config.shape',
                description: "`'circle'` (default), `'box'` or `'diamond'`",
            },
            {
                name: 'config.falloff',
                description:
                    "The curve the edge follows across `softness`: `'linear'` (default), `'smooth'` an S-curve that meets the inside and outside without a crease, `'smoother'` the same with flatter ends, `'in'` low for longer and rising sharply at the inside, `'out'` falling sharply at the outside",
            },
            {
                name: 'config.mapX',
                description:
                    'Horizontal coordinate (default the horizontal ramp, 0 to 1 across the frame)',
            },
            {
                name: 'config.mapY',
                description:
                    'Vertical coordinate (default the vertical ramp, 0 to 1 up the frame)',
            },
        ],
        examples: [
            'shape: $v.hsv(0.6, 1, $v.shape(0.3, 0.05))',
            'shape: $v.hsv(\n  0.1,\n  1,\n  $v.shape(0.15, 0.01, {\n    mapX: $v.add(\n      $v.ramp(),\n      $v.time.osc(0.25).range(-0.3, 0.3),\n    ),\n  }),\n)',
            "shape: $v.hsv(\n  $v.time,\n  1,\n  $v.shape(0.2, 0, { shape: 'diamond' }),\n)",
            "shape: $v.shape(0.3, 0.3, { falloff: 'smooth' })",
        ],
        declarations: [
            "shape(\n    size?: VideoValue,\n    softness?: VideoValue,\n    config?: {\n        shape?: 'circle' | 'box' | 'diamond';\n        falloff?: 'linear' | 'smooth' | 'smoother' | 'in' | 'out';\n        mapX?: VideoValue;\n        mapY?: VideoValue;\n    },\n): VideoSignal;",
        ],
    },
    {
        name: 'solid',
        group: 'Color',
        description:
            "A color from red, green, blue and alpha levels, as Hydra's `solid`. Levels outside 0..1 are kept until the color is shown or stored in a frame. With no arguments it is opaque black.",
        params: [
            { name: 'r', description: 'Red (default 0)' },
            { name: 'g', description: 'Green (default 0)' },
            { name: 'b', description: 'Blue (default 0)' },
            { name: 'a', description: 'Alpha (default 1, opaque)' },
        ],
        examples: ["back: $v.solid($v.ramp(), $v.ramp('vertical'), 1)"],
        declarations: [
            'solid(r?: VideoValue, g?: VideoValue, b?: VideoValue, a?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'hsv',
        group: 'Color',
        description: 'An opaque color from hue, saturation and value.',
        params: [
            {
                name: 'hue',
                description:
                    'Position round the color wheel, wrapping every 1: 0 red, 1/3 green, 2/3 blue',
            },
            {
                name: 'saturation',
                description:
                    'From 0 gray to 1 the pure hue, clipped to 0..1 (default 1)',
            },
            {
                name: 'value',
                description:
                    'Brightness, from 0 black to 1 full, clipped to 0..1 (default 1)',
            },
        ],
        examples: [
            'back: $v.hsv($v.ramp(), 1, 1)',
            "back: $v.hsv($v.osc(2, $v.time), 0.8, $v.ramp('vertical'))",
        ],
        declarations: [
            'hsv(hue: VideoValue, saturation?: VideoValue, value?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'procAmp',
        group: 'Color',
        description:
            'Saturation, then gain and bias, clipped to the displayable range.',
        params: [
            {
                name: 'input',
                description: 'The signal to adjust',
            },
            { name: 'gain', description: 'Multiplier (default 1)' },
            {
                name: 'bias',
                description: 'Offset added after gain (default 0)',
            },
            {
                name: 'saturation',
                description: '0 is gray, 1 is unchanged (default 1)',
            },
        ],
        examples: ['back: $v.procAmp($v.hsv($v.ramp()), 1.5, -0.2, 0.5)'],
        declarations: [
            'procAmp(\n    input: VideoValue,\n    gain?: VideoValue,\n    bias?: VideoValue,\n    saturation?: VideoValue,\n): VideoSignal;',
        ],
    },
    {
        name: 'add',
        group: 'Math',
        description:
            "Sum of each channel, alpha included, as Hydra's `add`. Nothing is clipped until it is shown, stored in a frame or read by a track's name, so a sum past 1 still counts in whatever is chained on it.",
        params: [],
        examples: [
            "back: $v.hsv(\n  $v.add(\n    $v.ramp(),\n    $v.osc(3, 0, 0, { input: $v.ramp('vertical') }),\n  ),\n)",
        ],
        declarations: ['add(a: VideoValue, b: VideoValue): VideoSignal;'],
    },
    {
        name: 'mult',
        group: 'Math',
        description:
            'Product of each channel, alpha included. Multiplying by a gray darkens.',
        params: [],
        examples: ["back: $v.mult($v.hsv($v.ramp()), $v.ramp('vertical'))"],
        declarations: ['mult(a: VideoValue, b: VideoValue): VideoSignal;'],
    },
    {
        name: 'diff',
        group: 'Math',
        description:
            'Absolute difference of each channel. The alpha is the larger of the two.',
        params: [],
        examples: ["back: $v.hsv($v.diff($v.ramp(), $v.ramp('vertical')))"],
        declarations: ['diff(a: VideoValue, b: VideoValue): VideoSignal;'],
    },
    {
        name: 'max',
        group: 'Math',
        description:
            'The larger of each channel. With shapes this is their union.',
        params: [],
        examples: [
            'shape: $v.hsv(\n  0.1,\n  1,\n  $v.max(\n    $v.shape(0.2),\n    $v.shape(0.2, 0.01, { mapX: $v.add($v.ramp(), 0.2) }),\n  ),\n)',
        ],
        declarations: ['max(a: VideoValue, b: VideoValue): VideoSignal;'],
    },
    {
        name: 'min',
        group: 'Math',
        description:
            'The smaller of each channel. With shapes this is their intersection.',
        params: [],
        examples: [
            'shape: $v.hsv(\n  0.5,\n  1,\n  $v.min(\n    $v.shape(0.3),\n    $v.shape(0.3, 0.01, { mapX: $v.add($v.ramp(), 0.2) }),\n  ),\n)',
        ],
        declarations: ['min(a: VideoValue, b: VideoValue): VideoSignal;'],
    },
    {
        name: 'invert',
        group: 'Math',
        description:
            "Crossfades the red, green and blue of `input` toward their complement, 1 minus each, by `amount`, as Hydra's `invert` does: 1 inverts fully and 0.5 meets at gray. The alpha is kept, and nothing is clipped until it is shown.",
        params: [
            {
                name: 'amount',
                description: 'How far to invert, 0 to 1 (default 1)',
            },
        ],
        examples: [
            'back: $v.invert($v.hsv($v.ramp()))',
            "back: $v.invert(\n  $v.hsv($v.ramp()),\n  $sine('0.25hz').range(0, 1),\n)",
        ],
        declarations: [
            'invert(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'mix',
        group: 'Math',
        description: 'Crossfade from `a` (amount 0) to `b` (amount 1).',
        params: [
            {
                name: 'amount',
                description: 'Mix position, clipped to 0..1 (default 0.5)',
            },
        ],
        examples: [
            "back: $v.mix(\n  $v.hsv($v.ramp()),\n  $v.hsv($v.ramp('vertical')),\n  $v.time.osc(0.25),\n)",
        ],
        declarations: [
            'mix(a: VideoValue, b: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'blend',
        group: 'Math',
        description:
            "Hydra's `blend`: a crossfade from `a` (amount 0) to `b` (amount 1), alpha included. Unlike `mix`, `amount` is not clipped, so an amount above 1 pushes past `b` away from `a`, and below 0 past `a` away from `b`.",
        params: [
            {
                name: 'amount',
                description: 'Mix position, unclipped (default 0.5)',
            },
        ],
        examples: [
            "back: $v.blend(\n  $v.hsv($v.ramp()),\n  $v.hsv($v.ramp('vertical')),\n  $v.time.osc(0.25).range(-0.5, 1.5),\n)",
            'trail: $v.blend(\n  $v.hsv(\n    $v.time.osc(0.1),\n    1,\n    $v.shape(0.15, 0.1, {\n      mapX: $v.add(\n        $v.ramp(),\n        $v.time.osc(0.2).range(-0.3, 0.3),\n      ),\n    }),\n  ),\n  $v.src(0),\n  0.9,\n)',
        ],
        declarations: [
            'blend(a: VideoValue, b: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'range',
        group: 'Shaping',
        description:
            "Maps each channel's 0 to 1 onto `min` to `max`, as `.range` does for an audio signal; the alpha is kept. Use it to give an input that has its own units, such as a zoom factor, a frequency or a count, the span you want. It is also called on the signal itself, as `signal.range(min, max)`.",
        params: [
            { name: 'min', description: 'The value 0 becomes (default 0)' },
            { name: 'max', description: 'The value 1 becomes (default 1)' },
        ],
        examples: [
            "back: $v.hsv(\n  $v.ramp('angular', {\n    zoom: $v.range($v.time.osc(0.1), 1, 3),\n  }),\n)",
            'back: $v.hsv($v.ramp().range(0, 0.5))',
        ],
        declarations: [
            'range(input: VideoValue, min?: VideoValue, max?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'wrap',
        group: 'Shaping',
        description:
            'Multiplies by `gain`, then keeps the fractional part: a sawtooth of the input that repeats `gain` times as the input goes from 0 to 1.',
        params: [
            {
                name: 'gain',
                description:
                    'Repeats as the input goes from 0 to 1 (default 1)',
            },
        ],
        examples: ['back: $v.hsv($v.wrap($v.ramp(), 4))'],
        declarations: [
            'wrap(input: VideoValue, gain?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'fold',
        group: 'Shaping',
        description:
            'Multiplies by `gain`, then reflects whatever passes 1 back down: a triangle of the input that matches `input × gain` where the input stays under 1 / gain.',
        params: [
            {
                name: 'gain',
                description: 'Scale before the fold (default 1)',
            },
        ],
        examples: ['back: $v.hsv($v.fold($v.ramp(), 3))'],
        declarations: [
            'fold(input: VideoValue, gain?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'comparator',
        group: 'Shaping',
        description:
            'Threshold of each channel: 0 below `threshold`, 1 above, with a linear ramp `softness` wide centered on it (a hard edge when 0). `config.invert` swaps the sides: 1 below and 0 above.',
        params: [
            {
                name: 'threshold',
                description:
                    'Level at which the output crosses 0.5 (default 0.5)',
            },
            {
                name: 'softness',
                description:
                    'Width of the ramp centered on `threshold`; 0 is a hard edge (default 0)',
            },
            {
                name: 'config.invert',
                description:
                    'Give 1 below the threshold and 0 above (default false)',
            },
        ],
        examples: [
            'back: $v.hsv(0.1, 1, $v.comparator($v.osc(4), 0.5, 0.1))',
            'back: $v.hsv(\n  0.6,\n  1,\n  $v.comparator($v.ramp(), 0.3, 0, { invert: true }),\n)',
        ],
        declarations: [
            'comparator(\n    input: VideoValue,\n    threshold?: VideoValue,\n    softness?: VideoValue,\n    config?: { invert?: boolean },\n): VideoSignal;',
        ],
    },
    {
        name: 'thresh',
        group: 'Shaping',
        description:
            "Hydra's `thresh`: the brightness of `input` as a gray, 0 below `threshold` and 1 above, with a smooth edge `tolerance` wide on each side. Unlike `comparator`, which thresholds each channel, it reads the overall brightness. The alpha is kept.",
        params: [
            {
                name: 'threshold',
                description:
                    'Brightness at the middle of the edge (default 0.5)',
            },
            {
                name: 'tolerance',
                description:
                    'Half the width of the edge, on each side of `threshold` (default 0.04)',
            },
        ],
        examples: ['back: $v.thresh($v.noise(4, $v.time), 0.5, 0.1)'],
        declarations: [
            'thresh(input: VideoValue, threshold?: VideoValue, tolerance?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'posterize',
        group: 'Shaping',
        description:
            "Hydra's `posterize`: each channel is raised to the power `gamma`, cut into `bins` equal steps, and raised back by `1 / gamma`, so the steps are spaced along that curve and never quite reach 1. Negative channels count as 0, and the alpha is kept.",
        params: [
            {
                name: 'bins',
                description: 'Number of steps (default 3)',
            },
            {
                name: 'gamma',
                description:
                    'The curve the steps are spaced along; below 1 crowds them toward the bright end (default 0.6)',
            },
        ],
        examples: ['back: $v.hsv($v.posterize($v.ramp(), 5, 1))'],
        declarations: [
            'posterize(input: VideoValue, bins?: VideoValue, gamma?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'key',
        group: 'Compositing',
        description: 'Shows `fg` where `mask` is 1 and `bg` where it is 0.',
        params: [],
        examples: [
            'back: $v.key(\n  $v.hsv(0.9),\n  $v.hsv($v.ramp(), 1, 0.5),\n  $v.shape(0.3),\n)',
        ],
        declarations: [
            'key(fg: VideoValue, bg: VideoValue, mask: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'layer',
        group: 'Compositing',
        description:
            'Lays `top` over `base` by the alpha of `top`: where `top` is opaque it covers `base`, and where it is transparent `base` shows through. The soft edge of a shape cut out with `mask` or `luma` blends into `base`. The alphas of the two add, except with a picture from `mask`, `luma`, `$v.src(1)`, the name of a track or the mix of a `$v.group`: there `top` covers its share of what `base` leaves open, so a soft edge stays clean in a loop.',
        params: [
            { name: 'base', description: 'The signal underneath' },
            { name: 'top', description: 'The signal laid over it' },
        ],
        examples: [
            'back: $v.layer(\n  $v.osc(8).hsv(),\n  $v.noise(4, $v.time).luma(0.5, 0.05),\n)',
            'back: $v.osc(20, $v.time)\n  .tint(0.6)\n  .layer($v.hsv(0.1, 1, $v.shape(0.2)).mask($v.shape(0.2)))',
        ],
        declarations: [
            'layer(base: VideoValue, top: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'mask',
        group: 'Compositing',
        description:
            '`input` seen through `mask`, by its brightness: opaque where the mask is white and transparent where it is black, as in Hydra. Where the mask is gray, `input` blends into what it is laid over, as a track or with `layer`. What is masked out is black for good: it adds nothing to `add`, `diff`, `mix` and the like, and `invert` or `brightness` after the mask change the shape alone. `config.keepColor` scales only the alpha, so the color stays for whatever reads the signal as a number, such as the amount of `hue` or a modulator. It cannot keep the color of a picture that already went through a `mask` or `luma` without it, or that is read with `$v.src(1)`, by the name of a track or from the mix of a `$v.group`.',
        params: [
            { name: 'mask', description: 'Where `input` shows, by brightness' },
            {
                name: 'config.keepColor',
                description:
                    'Scale only the alpha and keep the color (default false)',
            },
        ],
        examples: [
            'back: $v.hsv(0.6)\nshape: $v.osc(10).hsv().mask($v.shape(0.3, 0.05))',
        ],
        declarations: [
            'mask(input: VideoValue, mask: VideoValue, config?: { keepColor?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'luma',
        group: 'Compositing',
        description:
            "Keys `input` by its own brightness, as Hydra's `luma` does: parts brighter than `threshold + tolerance` stay opaque, parts darker than `threshold - tolerance` turn transparent, and the alpha rises smoothly in between, crossing half at `threshold`. `config.invert` keeps the dark side instead. As with `mask`, the soft edge blends into what the result is laid over, what is keyed out is black for good and adds nothing to `add`, `diff`, `mix` and the like, and `config.keepColor` scales only the alpha.",
        params: [
            {
                name: 'threshold',
                description:
                    'Brightness at the middle of the edge, where the alpha is half (default 0.5)',
            },
            {
                name: 'tolerance',
                description:
                    'Half the width of the edge, on each side of `threshold` (default 0.1)',
            },
            {
                name: 'config.invert',
                description:
                    'Keep the dark side instead: opaque below `threshold - tolerance`, transparent above `threshold + tolerance` (default false)',
            },
            {
                name: 'config.keepColor',
                description:
                    'Scale only the alpha and keep the color (default false)',
            },
        ],
        examples: [
            'back: $v.hsv(0.7, 0.6, 0.4)\ncells: $v.voronoi(6, $v.time).luma(0.4, 0.02)',
            'back: $v.osc(8).hsv()\nclouds: $v.noise(4, $v.time).luma(0.4, 0.05, {\n  invert: true,\n})',
        ],
        declarations: [
            'luma(input: VideoValue, threshold?: VideoValue, tolerance?: VideoValue, config?: { invert?: boolean; keepColor?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'group',
        group: 'Compositing',
        description:
            "A group of pictures: the mix of every track whose label ends in `$` and this group's track name, laid over one another in line order and transparent where none covers it. Those tracks show only through the group, together at its line, so grouping can move them over or under other tracks. A `blend` in one reaches only the tracks under it in the group. Label the group to show it.\n\nA track that fills the frame, as `$v.osc` and `$v.shape` do, covers what is under the group, its black parts too: cut it out with `.mask()` or `.luma()`, or give the group's track the `'add'` or `'screen'` blend.\n\nThe group's track mixes with its own `.track()`. It can play into another group or, as in `shapes$1: $v.group()`, into a numbered picture. A group has one track.",
        params: [
            {
                name: 'process',
                description:
                    "What the group's track shows, from the mix of its tracks; the mix as it is when left out",
            },
        ],
        examples: [
            'back: $v.osc(10, $v.time).hsv()\nring$shapes: $v.hsv(0.1).mask($v.polygon(6, 0.3))\ndot$shapes: $v.hsv(0.6)\n  .mask($v.shape(0.1))\n  .track({ x: 0.2 })\nshapes: $v.group((mix) => mix.bloom()).track({\n  opacity: 0.8,\n})',
            'dot$pair: $v.hsv(0.6).mask($v.shape(0.1))\npair$all: $v.group((mix) => mix.blur(0.02))\nring$all: $v.hsv(0.1)\n  .mask($v.polygon(6, 0.2))\n  .track({ x: 0.2 })\nall: $v.group((mix) => mix.kaleid(4))',
            'dot$shapes: $v.hsv($v.time).mask($v.shape(0.1))\nshapes$1: $v.group((mix) =>\n  $v.src(1).scale(1.03).mult(0.95).layer(mix),\n)\nshow: $v.src(1)',
        ],
        declarations: [
            'group(process?: (mix: VideoSignal) => VideoSignal): VideoGroup;',
        ],
    },
    {
        name: 'src',
        group: 'Memory',
        description:
            "The last finished frame of a picture, by its number, for loops, echoes and tunnels. A label that ends in `$` and a number from 1 to 15 plays its track into that picture, which is not on the screen, and `$v.src` reads it on any line. A picture can read its own number, so each frame builds on the one before, and two pictures can read each other. A track that builds on itself alone needs no number: in its own line, its name is its last frame. `$v.src(0)` is the last frame of the screen, before `$v.setEndOfChainCb` and `$v.setMainOpacity`.\n\nA numbered picture is transparent where none of its tracks covers it, so a track that shows `$v.src(1)` lets those under it through there. A track that fills the frame covers them all, its black parts too, as `$v.osc` and `$v.shape` do: cut the shape out with `.mask()`, key out the dark parts with `.luma()`, or show the picture with the `'add'` or `'screen'` blend.\n\nDarkening the last frame of a numbered picture, or of a track in its own line, with `.mult()`, `.brightness()`, `.color()`, `.procAmp()`, `.range()`, `.min()`, `.scanlines()` or `.vignette()` also makes it more transparent, so with `.mult(0.95)` a trail fades out to nothing and not to black. So does darkening the mix of a group that holds it. Other ways to darken it, such as `.contrast()`, `.posterize()` or a `.mix()` with `$v.solid(0, 0, 0)`, leave it covering what is under it: `.mix($v.solid(0, 0, 0, 0), 0.05)` fades it out. The options and mutes of its tracks count: a fader turned down weakens a loop, and muting its tracks empties the picture. Some track must play into the number, muted or not. Running the patch again keeps the pictures, as does a new shape or size of the frame.",
        params: [
            {
                name: 'picture',
                description:
                    "The picture's number, written in place: 1 to 15, or 0 for the screen",
            },
            {
                name: 'config.edge',
                description:
                    "What lies beyond the frame border: `'clamp'` (default), `'repeat'` or `'mirror'`",
            },
        ],
        examples: [
            'loop$1: $v.src(1)\n  .scale(1.03)\n  .mult(0.95)\n  .add($v.hsv($v.time, 1, $v.shape(0.1)))\nshow: $v.src(1)',
            'back: $v.osc(10, $v.time).hsv()\ntrail$1: $v.src(1).scale(1.03).mult(0.95)\nball$1: $v.hsv($v.time.mult(0.2)).mask(\n  $v.shape(0.1, 0.01, {\n    mapX: $v.add(\n      $v.ramp(),\n      $v.time.osc(0.3).range(-0.3, 0.3),\n    ),\n  }),\n)\nover: $v.src(1)',
            "drift$1: $v.src(1, { edge: 'repeat' })\n  .scroll(0.01)\n  .mult(0.97)\n  .max($v.polygon(5, 0.1).tint(0.6))\nback: $v.osc(10, $v.time).hsv()\nover: $v.src(1).track({ blend: 'screen' })",
            'back: $v.osc(6, $v.time).hsv()\ntunnel: $v.src(0)\n  .scale(0.9)\n  .rotate(0.01)\n  .mask($v.shape(0.4))',
            'trail: $v.osc(8, $v.time)\n  .hsv()\n  .mult(0.04)\n  .add($v.src(0).scale(1.01).rotate(0.002).mult(0.96))',
            'loop$1: $v.src(1)\n  .rotate(0.01)\n  .mult(0.96)\n  .add(\n    $v.hsv(\n      $v.time.osc(0.2),\n      1,\n      $v.shape(0.05, 0.01, {\n        mapX: $v.add($v.ramp(), -0.2),\n      }),\n    ),\n  )\nshow: $v.src(1)',
            'dot$1: $v.src(2)\n  .rotate(0.03)\n  .mult(0.95)\n  .add(\n    $v.hsv(\n      $v.time.osc(0.2),\n      1,\n      $v.shape(0.05, 0.01, {\n        mapX: $v.add($v.ramp(), -0.1),\n      }),\n    ),\n  )\nzoom$2: $v.src(1).scale(1.03).mult(0.98)\nshow: $v.src(1)',
        ],
        declarations: [
            `src(\n    picture: ${PICTURE_NUMBERS},\n    config?: { edge?: 'clamp' | 'repeat' | 'mirror' },\n): VideoSignal;`,
        ],
    },
    {
        name: 'frameDelay',
        group: 'Memory',
        description:
            '`input` as it was `frames` frames ago; until that many frames have passed it is transparent black. Add it back to the live picture for echoes. For an endless trail, read a track by its name in its own line. Each frame held back is one of the seven a track can store. Frames that only previews and `$v.toCV` read are counted apart, up to seven more.',
        params: [
            {
                name: 'frames',
                description:
                    'Whole number of frames to hold back, 1 to 7 (default 1)',
            },
        ],
        examples: [
            'const dot = $v.hsv(\n  0.3,\n  1,\n  $v.shape(0.12, 0.01, {\n    mapX: $v.add(\n      $v.ramp(),\n      $v.time.osc(0.5).range(-0.3, 0.3),\n    ),\n  }),\n)\necho: $v.add(dot, $v.frameDelay(dot, 6).mult(0.5))',
        ],
        declarations: [
            'frameDelay(input: VideoSignal, frames?: number): VideoSignal;',
        ],
    },
    {
        name: 'setEndOfChainCb',
        group: 'Output',
        description:
            'Processes the finished screen: `cb` receives all of its tracks as one picture and returns the picture to show. `$v.setMainOpacity` fades the result. `$v.src(0)` and the names of tracks read the picture before it. It runs while any track plays into the screen, and the last call wins.',
        params: [
            {
                name: 'cb',
                description: 'Takes the screen and returns the picture to show',
            },
        ],
        examples: [
            "back: $v.osc(10, $v.time).hsv()\nshape: $v.polygon(5).track({ blend: 'difference' })\n$v.setEndOfChainCb((mix) => mix.kaleid(6).vignette())",
            "back: $v.osc(10, $v.time).hsv()\n$v.setEndOfChainCb((mix) =>\n  mix.hue($slider('Hue', 0, 0, 1)),\n)",
        ],
        declarations: [
            'setEndOfChainCb(cb: (mix: VideoSignal) => VideoSignal): void;',
        ],
    },
    {
        name: 'setMainOpacity',
        group: 'Output',
        description:
            'Fades the finished screen to black, after `$v.setEndOfChainCb`. It is one value for the whole screen, so it takes a number, a slider or an audio signal, but no picture. `$v.src(0)` and the names of tracks do not fade with it. The Video Mixer’s Main fader rewrites the number. The last call wins.',
        params: [
            {
                name: 'opacity',
                description: '0..1, where 0 is black (default 1)',
            },
        ],
        examples: [
            "back: $v.osc(10, $v.time).hsv()\n$v.setMainOpacity($slider('Fade', 1, 0, 1))",
            "back: $v.osc(10, $v.time).hsv()\n$v.setMainOpacity($sine('0.2hz').range(0.2, 1))",
        ],
        declarations: ['setMainOpacity(opacity: VideoLevel): void;'],
    },
    {
        name: 'preview',
        group: 'Output',
        description:
            'Shows a signal in a panel under this call, in the editor and the Performance Window, and returns it unchanged so a preview can sit inside an expression. The panel is drawn from the same frame the picture shows, loops included.',
        params: [
            {
                name: 'config.view',
                description:
                    "How the panel draws the signal: `'image'` (default) shows it as a picture, with transparent parts over a checkerboard, `'waveform'` plots brightness against horizontal position like a waveform monitor, `'vectorscope'` plots every pixel's color by hue and saturation",
            },
        ],
        examples: [
            'back: $v.hsv($v.preview($v.osc(4)))',
            "back: $v.preview($v.hsv($v.ramp('radial')), {\n  view: 'waveform',\n})",
            "back: $v.preview($v.hsv($v.ramp('angular')), {\n  view: 'vectorscope',\n})",
        ],
        declarations: [
            "preview<T extends VideoSignal>(signal: T, config?: { view?: 'image' | 'waveform' | 'vectorscope' }): T;",
        ],
    },
    {
        name: 'toCV',
        group: 'Output',
        description:
            'Averages a region of a signal each frame into an audio control signal between 0 and 1, so the picture can modulate the sound: the brightness of the region as the picture shows it, over black. The value is read from the picture about 30 times a second. Scale the result with `.range(min, max)` like any ranged signal.',
        params: [
            {
                name: 'config.x',
                description:
                    'Center of the region as a fraction of the frame width (default 0.5)',
            },
            {
                name: 'config.y',
                description:
                    'Center of the region as a fraction of the frame height, 0 at the bottom (default 0.5)',
            },
            {
                name: 'config.size',
                description:
                    "Half the region's width and height as a fraction of the frame; 0.5, the default, is the whole frame",
            },
        ],
        examples: [
            'tone: $sine(\n  $v.toCV($v.shape(0.3), { size: 0.1 }).range(-1, 1),\n)',
        ],
        declarations: [
            'toCV(signal: VideoSignal, config?: { x?: number; y?: number; size?: number }): CollectionWithRange;',
        ],
    },
    {
        name: 'warp',
        group: 'Warping',
        description:
            'Zooms about the center, turns and shifts everything `input` draws: not just its output but the whole sub-patch behind it, which is evaluated again at the moved coordinates.',
        params: [
            {
                name: 'config.zoom',
                description:
                    'Magnification about the center; above 1 enlarges, and a negative zoom mirrors through the center (default 1)',
            },
            {
                name: 'config.rotate',
                description: 'Turns; positive turns clockwise (default 0)',
            },
            {
                name: 'config.shiftX',
                description:
                    'Horizontal move as a fraction of the width; positive moves right (default 0)',
            },
            {
                name: 'config.shiftY',
                description:
                    'Vertical move as a fraction of the height; positive moves up (default 0)',
            },
        ],
        examples: [
            'back: $v.hsv(\n  $v.warp($v.noise(4), {\n    rotate: $v.mult($v.time, 0.05),\n    zoom: 2,\n  }),\n)',
            'back: $v.warp($v.hsv($v.shape(0.15)), {\n  shiftX: $v.time.osc(0.25).range(-0.3, 0.3),\n  rotate: 0.1,\n})',
        ],
        declarations: [
            'warp(input: VideoSignal, config?: { zoom?: VideoValue; rotate?: VideoValue; shiftX?: VideoValue; shiftY?: VideoValue }): VideoSignal;',
        ],
    },
    {
        name: 'displace',
        group: 'Warping',
        description:
            'Reads `input` at positions pushed by `dx` and `dy`, so a moving or noisy push wobbles whatever `input` draws. 0.5 means no push in that direction. The picture moves opposite to the push: pushing the read position right moves the picture left.',
        params: [
            {
                name: 'dx',
                description:
                    'Horizontal push of the read position; below 0.5 reads further left, above further right',
            },
            {
                name: 'dy',
                description: 'Vertical push, the same way (default 0.5)',
            },
            {
                name: 'amount',
                description:
                    'Push as a fraction of the frame for each unit `dx` or `dy` is away from 0.5, so a push of 0 or 1 moves by half of it (default 0.1)',
            },
        ],
        examples: [
            'back: $v.hsv(\n  $v.displace($v.osc(8), $v.noise(3, $v.time), 0.5, 0.2),\n)',
        ],
        declarations: [
            'displace(input: VideoSignal, dx: VideoValue, dy?: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulate',
        group: 'Warping',
        description:
            "Pushes `input` around by another signal: `input` is read `amount` of the frame further right for each unit of the modulator's red channel and further up for each unit of its green, so the picture moves left and down. A black modulator leaves `input` in place, and a gray one moves it diagonally.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that pushes `input`',
            },
            {
                name: 'amount',
                description:
                    'Push as a fraction of the frame for each unit of the channel (default 0.1)',
            },
        ],
        examples: [
            'back: $v.hsv(\n  $v.modulate($v.osc(10), $v.noise(3, $v.time), 0.3),\n)',
            "back: $v.modulate(\n  $v.hsv($v.ramp('radial')),\n  $v.hsv($v.noise(4, 0)),\n  0.2,\n)",
        ],
        declarations: [
            'modulate(input: VideoSignal, modulator: VideoSignal, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScale',
        group: 'Warping',
        description:
            "Scales `input` about the center by `offset + multiple * channel`, the modulator's red channel setting the horizontal factor and its green the vertical. Where the modulator is 0 the factor is `offset`, and where it is full it is `offset + multiple`; a negative factor mirrors through the center.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'multiple',
                description:
                    'How much the modulator adds to the scale factor (default 1)',
            },
            {
                name: 'offset',
                description:
                    'The scale factor where the modulator is 0 (default 1)',
            },
        ],
        examples: [
            "back: $v.modulateScale(\n  $v.hsv($v.osc(10, 0, 0, { input: $v.ramp('radial') })),\n  $v.noise(3, $v.time),\n  1.5,\n  1,\n)",
        ],
        declarations: [
            'modulateScale(input: VideoSignal, modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRotate',
        group: 'Warping',
        description:
            'Turns `input` about the center by `offset + multiple * red`, so the brighter parts of the modulator turn the picture further. Angles are in turns: 1 is a full turn.',
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'multiple',
                description: 'Turn at a full modulator, in turns (default 1)',
            },
            {
                name: 'offset',
                description: 'Turn where the modulator is 0 (default 0)',
            },
        ],
        examples: [
            "back: $v.modulateRotate(\n  $v.hsv($v.osc(8)),\n  $v.osc(3, $v.time, 0, { input: $v.ramp('radial') }),\n  0.5,\n)",
        ],
        declarations: [
            'modulateRotate(input: VideoSignal, modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulatePixelate',
        group: 'Warping',
        description:
            'Holds `input` constant over a grid of `offset + multiple * channel` cells, red setting the cells across and green the cells up, so the pixels grow large where the modulator is dark.',
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'multiple',
                description: 'Cells the modulator adds when full (default 10)',
            },
            {
                name: 'offset',
                description: 'Cells where the modulator is 0 (default 3)',
            },
        ],
        examples: [
            'back: $v.modulatePixelate(\n  $v.hsv($v.noise(4, $v.time)),\n  $v.ramp(),\n  30,\n  4,\n)',
        ],
        declarations: [
            'modulatePixelate(input: VideoSignal, modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateKaleid',
        group: 'Warping',
        description:
            "Mirrors `input` around the center into `sides` wedges, with the distance from the center pushed out by the modulator's red channel, so the kaleidoscope swells where the modulator is bright.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            { name: 'sides', description: 'Number of wedges (default 4)' },
        ],
        examples: [
            "back: $v.modulateKaleid(\n  $v.hsv($v.osc(6, $v.time)),\n  $v.ramp('radial'),\n  6,\n)",
        ],
        declarations: [
            'modulateKaleid(input: VideoSignal, modulator: VideoSignal, sides?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateHue',
        group: 'Warping',
        description:
            "Pushes `input` by the differences between the modulator's color channels, green minus red across and blue minus green up, by `amount` pixels where a difference is full scale. A gray modulator has the same value in every channel, so it has no differences and does not move `input`.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'amount',
                description:
                    'Pixels of push for a channel difference of full scale (default 1)',
            },
        ],
        examples: [
            'back: $v.modulateHue(\n  $v.hsv($v.osc(8)),\n  $v.hsv($v.noise(3, $v.time)),\n  120,\n)',
        ],
        declarations: [
            'modulateHue(input: VideoSignal, modulator: VideoSignal, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeat',
        group: 'Warping',
        description:
            "Tiles `input` `repeatX` by `repeatY` times and slides the picture inside every tile across by `offsetX` times the modulator's red channel and up by `offsetY` times its green, 1 being a whole tile. Every row and column slides alike, as in Hydra.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            { name: 'repeatX', description: 'Tiles across (default 3)' },
            { name: 'repeatY', description: 'Tiles up (default 3)' },
            {
                name: 'offsetX',
                description:
                    'Slide across at a full red channel, with 1 a whole tile (default 0.5)',
            },
            {
                name: 'offsetY',
                description:
                    'Slide up at a full green channel, with 1 a whole tile (default 0.5)',
            },
        ],
        examples: [
            'back: $v.modulateRepeat(\n  $v.hsv(0.6, 1, $v.shape(0.3)),\n  $v.noise(3, $v.time),\n  4,\n  4,\n  0.5,\n  0.5,\n)',
        ],
        declarations: [
            'modulateRepeat(input: VideoSignal, modulator: VideoSignal, repeatX?: VideoValue, repeatY?: VideoValue, offsetX?: VideoValue, offsetY?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeatX',
        group: 'Warping',
        description:
            "Tiles `input` `reps` times across and slides the picture inside every tile up by `offset` times the modulator's red channel. Every column slides alike, as in Hydra.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            { name: 'reps', description: 'Tiles across (default 3)' },
            {
                name: 'offset',
                description:
                    'Shift at a full red channel, with 1 a whole tile (default 0.5)',
            },
        ],
        examples: [
            'back: $v.modulateRepeatX(\n  $v.hsv(0.6, 1, $v.shape(0.3)),\n  $v.noise(3, $v.time),\n  4,\n)',
        ],
        declarations: [
            'modulateRepeatX(input: VideoSignal, modulator: VideoSignal, reps?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeatY',
        group: 'Warping',
        description:
            "Tiles `input` `reps` times up and slides the picture inside every tile across by `offset` times the modulator's red channel. Every row slides alike, as in Hydra.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            { name: 'reps', description: 'Tiles up (default 3)' },
            {
                name: 'offset',
                description:
                    'Shift at a full red channel, with 1 a whole tile (default 0.5)',
            },
        ],
        examples: [
            'back: $v.modulateRepeatY(\n  $v.hsv(0.6, 1, $v.shape(0.3)),\n  $v.noise(3, $v.time),\n  4,\n)',
        ],
        declarations: [
            'modulateRepeatY(input: VideoSignal, modulator: VideoSignal, reps?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScrollX',
        group: 'Warping',
        description:
            "Scrolls `input` across by the modulator's red channel times `scroll`, plus `speed` of the frame every second, wrapping round the edges.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'scroll',
                description:
                    'Scroll at a full red channel, with 1 the whole width (default 0.5)',
            },
            {
                name: 'speed',
                description:
                    'Scroll per second, with 1 the whole width (default 0)',
            },
        ],
        examples: [
            "back: $v.modulateScrollX(\n  $v.hsv($v.osc(8)),\n  $v.ramp('vertical'),\n  0.5,\n  0.1,\n)",
        ],
        declarations: [
            'modulateScrollX(input: VideoSignal, modulator: VideoSignal, scroll?: VideoValue, speed?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScrollY',
        group: 'Warping',
        description:
            "Scrolls `input` up by the modulator's red channel times `scroll`, plus `speed` of the frame every second, wrapping round the edges.",
        params: [
            {
                name: 'modulator',
                description: 'The signal that moves `input` by its channels',
            },
            {
                name: 'scroll',
                description:
                    'Scroll at a full red channel, with 1 the whole height (default 0.5)',
            },
            {
                name: 'speed',
                description:
                    'Scroll per second, with 1 the whole height (default 0)',
            },
        ],
        examples: [
            "back: $v.modulateScrollY(\n  $v.hsv($v.osc(8, 0, 0, { input: $v.ramp('vertical') })),\n  $v.ramp(),\n  0.5,\n  0.1,\n)",
        ],
        declarations: [
            'modulateScrollY(input: VideoSignal, modulator: VideoSignal, scroll?: VideoValue, speed?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'kaleid',
        group: 'Warping',
        description:
            'Mirrors `input` around the center into `sides` wedges, like a kaleidoscope.',
        params: [
            { name: 'sides', description: 'Number of wedges (default 4)' },
        ],
        examples: [
            'back: $v.kaleid($v.hsv($v.osc(3, $v.time)), 6)',
            'back: $v.hsv($v.kaleid($v.noise(5, $v.time), 8))',
        ],
        declarations: [
            'kaleid(input: VideoSignal, sides?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'pixelate',
        group: 'Warping',
        description:
            "Holds `input` constant across a grid of `x` by `y` cells, giving it large blocky pixels. Each cell is `1 / x` of the frame wide and `1 / y` high, so cells are square only when `x / y` matches the frame's aspect ratio.",
        params: [
            { name: 'x', description: 'Cells across (default 20)' },
            { name: 'y', description: 'Cells up (default the same as x)' },
        ],
        examples: ['back: $v.hsv($v.pixelate($v.noise(4, $v.time), 24, 14))'],
        declarations: [
            'pixelate(input: VideoSignal, x?: VideoValue, y?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'repeat',
        group: 'Warping',
        description: 'Tiles `input` `x` by `y` times across the frame.',
        params: [
            { name: 'x', description: 'Tiles across (default 3)' },
            { name: 'y', description: 'Tiles up (default the same as x)' },
        ],
        examples: ['back: $v.repeat($v.hsv(0.6, 1, $v.shape(0.3)), 4, 3)'],
        declarations: [
            'repeat(input: VideoSignal, x?: VideoValue, y?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'hue',
        group: 'Color',
        description:
            "Turns every hue of `input` by `amount` of a full circle, keeping its saturation, brightness and alpha, as Hydra's `hue` does.",
        params: [
            {
                name: 'amount',
                description:
                    'Fraction of the hue circle to turn by; 0.5 is the opposite hue (default 0.4, as in Hydra)',
            },
        ],
        examples: ['back: $v.hue($v.hsv($v.ramp()), $v.time.osc(0.1))'],
        declarations: [
            'hue(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'color',
        group: 'Color',
        description:
            "Hydra's `color`: tints `input` by multiplying each channel, alpha included, by its amount, so `color(1, 0.5, 0)` keeps red, halves green and drops blue. A negative amount multiplies the channel's complement by the amount's size instead, so `color(-1, 1, 1)` inverts only the red. Nothing is clipped until it is shown.",
        params: [
            { name: 'r', description: 'Red multiplier (default 1)' },
            { name: 'g', description: 'Green multiplier (default 1)' },
            { name: 'b', description: 'Blue multiplier (default 1)' },
            { name: 'a', description: 'Alpha multiplier (default 1)' },
        ],
        examples: [
            'back: $v.color($v.osc(8), 1, 0.4, 0.1)',
            'back: $v.osc(6).hsv().color(-1, 1, 1)',
        ],
        declarations: [
            'color(input: VideoValue, r?: VideoValue, g?: VideoValue, b?: VideoValue, a?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'shift',
        group: 'Color',
        description:
            "Hydra's `shift`: adds the fractional part of each amount to its channel of `input`, alpha included. The result is not wrapped, so a shifted channel can pass 1 and show as full until something wraps it, such as `$v.wrap`.",
        params: [
            { name: 'r', description: 'Added to red (default 0.5)' },
            { name: 'g', description: 'Added to green (default 0)' },
            { name: 'b', description: 'Added to blue (default 0)' },
            { name: 'a', description: 'Added to alpha (default 0)' },
        ],
        examples: ['back: $v.osc(5).hsv().shift(0.2, 0.4, 0).wrap()'],
        declarations: [
            'shift(input: VideoValue, r?: VideoValue, g?: VideoValue, b?: VideoValue, a?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'brightness',
        group: 'Color',
        description:
            "Adds `amount` to the red, green and blue of `input`, as Hydra's `brightness` does; a negative amount darkens. The alpha is kept, and the result is not clipped until it is shown.",
        params: [
            {
                name: 'amount',
                description: 'Added to each channel (default 0.4)',
            },
        ],
        examples: ['back: $v.brightness($v.osc(6), -0.3)'],
        declarations: [
            'brightness(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'saturate',
        group: 'Color',
        description:
            "Scales the distance of each channel from the color's gray by `amount`, as Hydra's `saturate` does: 0 is gray, 1 unchanged, and above 1 more vivid. The alpha is kept, and the result is not clipped until it is shown.",
        params: [
            {
                name: 'amount',
                description: 'Saturation factor (default 2)',
            },
        ],
        examples: [
            "back: $v.saturate(\n  $v.hsv($v.ramp(), 0.4),\n  $sine('0.2hz').range(0, 3),\n)",
        ],
        declarations: [
            'saturate(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'colorama',
        group: 'Color',
        description:
            "Hydra's `colorama`: adds `amount` to the hue, saturation and value of `input`, turns that back into a color without clipping, and wraps each channel into 0..1, so smooth gradients break into cycling bands of color. Small amounts shift gently; animating the amount makes the bands crawl. The alpha is kept.",
        params: [
            {
                name: 'amount',
                description:
                    'Added to hue, saturation and value (default 0.005)',
            },
        ],
        examples: [
            'back: $v.colorama(\n  $v.osc(4).kaleid(5).hsv(),\n  $v.time.osc(0.05).range(0, 0.5),\n)',
        ],
        declarations: [
            'colorama(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'contrast',
        group: 'Color',
        description:
            "Scales each channel's distance from mid-gray by `amount`, as Hydra's `contrast` does: above 1 pushes colors apart, below 1 pulls them toward gray. The alpha is kept, and the result is not clipped until it is shown.",
        params: [
            { name: 'amount', description: 'Contrast factor (default 1.6)' },
        ],
        examples: [
            "back: $v.contrast(\n  $v.hsv($v.ramp(), 0.6, $v.ramp('vertical')),\n  3,\n)",
        ],
        declarations: [
            'contrast(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'scanlines',
        group: 'Post',
        description:
            "Darkens evenly spaced horizontal lines, as a CRT's raster does.",
        params: [
            {
                name: 'count',
                description: 'Lines across the frame height (default 240)',
            },
            {
                name: 'strength',
                description:
                    'How dark each line gets at its darkest, 0 to 1 (default 0.4)',
            },
        ],
        examples: ['back: $v.scanlines($v.hsv($v.ramp()), 120, 0.5)'],
        declarations: [
            'scanlines(input: VideoValue, count?: VideoValue, strength?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'vignette',
        group: 'Post',
        description:
            'Darkens toward the corners of the frame: nothing within `radius` of the center, then up to `strength` by the edge.',
        params: [
            {
                name: 'strength',
                description: 'How dark the corners get, 0 to 1 (default 0.6)',
            },
            {
                name: 'radius',
                description:
                    'Distance from the center, as a fraction of the frame height, where the darkening starts (default 0.3)',
            },
        ],
        examples: ['back: $v.vignette($v.hsv($v.ramp()), 0.8, 0.2)'],
        declarations: [
            'vignette(input: VideoValue, strength?: VideoValue, radius?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'grain',
        group: 'Post',
        description:
            'Adds film grain: a fresh random value for every pixel, redrawn sixty times a second, of up to `amount` in either direction.',
        params: [
            {
                name: 'amount',
                description:
                    'Largest change to a channel, 0 to 1 (default 0.1)',
            },
        ],
        examples: [
            'back: $v.grain($v.hsv($v.ramp(), 0.6, 0.6), 0.15)',
            'back: $v.hsv($v.ramp())\n  .scanlines(180, 0.35)\n  .vignette(0.7)\n  .grain(0.08)',
        ],
        declarations: [
            'grain(input: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'channel',
        group: 'Color',
        description:
            "One channel of a signal as an opaque gray: `'r'`, `'g'`, `'b'`, `'a'` for the alpha, or `'luma'` for brightness (the default). The channels are also every signal's `.r`, `.g`, `.b` and `.a` properties.",
        params: [{ name: 'which', description: 'Which channel to take' }],
        examples: ["back: $v.solid($v.channel($v.hsv($v.ramp()), 'r'), 0, 0)"],
        declarations: [
            "channel(input: VideoValue, which?: 'r' | 'g' | 'b' | 'a' | 'luma'): VideoSignal;",
        ],
    },
    {
        name: 'swiz',
        group: 'Color',
        description:
            "Reorders the channels of a signal. Each letter of `pattern`, one of `r`, `g`, `b` and `a`, names the channel of `input` that fills red, green and blue in turn: `'gbr'` makes red from green, green from blue and blue from red, `'rrr'` is the red channel as gray, and `'aaa'` shows the alpha. The alpha is kept.",
        params: [
            {
                name: 'pattern',
                description:
                    "Three of `r`, `g`, `b` and `a`, such as `'rrr'`, `'gbr'` or `'aaa'`",
            },
        ],
        examples: [
            "back: $v.swiz($v.hsv($v.ramp()), 'gbr')",
            "back: $v.hsv($v.ramp()).swiz('bgr')",
        ],
        declarations: [
            'swiz(input: VideoValue, pattern: string): VideoSignal;',
        ],
    },
];

/** One method a video signal can be chained with. */
export interface VideoChainDoc {
    name: string;
    description: string;
    /** Params the `$v` function of the same name does not document. */
    params?: VideoDocParam[];
    declarations: string[];
}

export const VIDEO_CHAIN_INTRO =
    'Video signals chain the way audio signals do. The `$v` functions that take a signal first are methods of a signal, with the signal supplied for you: `x.rotate(0.1)` reads in signal-flow order and is `$v.warp(x, { rotate: 0.1 })`. `.wet(mix)` after one crossfades the signal it was called on against the result, 0 for the signal and 1 for the result: `x.kaleid(6).wet(0.5)`. `.pipe(fn)` calls `fn(signal)`, and `.pipe(fn, array)` calls it once per element and returns the results as an array. `.pipeMix(fn, mix)` crossfades the signal against `fn(signal)`, half way by default. `range(min, max)` maps the 0 to 1 of each channel onto `min` to `max`. `preview`, `toCV` and `track` end or tap a chain. `rotate`, `scale` and `scroll` are shorthand for `warp`.';

export const VIDEO_CHAIN_EXAMPLES: string[] = [
    'back: $v.osc(10)\n  .modulate($v.noise(3, $v.time), 0.3)\n  .kaleid(6)\n  .hsv()',
    'back: $v.noise(4, $v.time)\n  .rotate(0.1)\n  .pixelate(32, 18)\n  .hsv(0.8)\n  .preview()',
    'back: $v.osc(8).hsv().kaleid(5).wet(0.5)',
    "back: $v.ramp()\n  .osc(8)\n  .mult($v.ramp('vertical').osc(4))\n  .hsv()",
    'back: $v.osc(8)\n  .hsv()\n  .pipe((c) => c.kaleid(5).hue(0.3))',
    'back: $v.osc(8)\n  .hsv()\n  .pipeMix((c) => c.invert(), $v.time.osc(0.2))',
];

export const VIDEO_CHAIN: VideoChainDoc[] = [
    {
        name: 'add',
        description: 'Sum with `b`, alpha included, unclipped.',
        declarations: ['add(b: VideoValue): VideoSignal;'],
    },
    {
        name: 'mult',
        description: 'Product with `b`.',
        declarations: ['mult(b: VideoValue): VideoSignal;'],
    },
    {
        name: 'diff',
        description: 'Absolute difference from `b`.',
        declarations: ['diff(b: VideoValue): VideoSignal;'],
    },
    {
        name: 'max',
        description: 'The larger of this and `b`.',
        declarations: ['max(b: VideoValue): VideoSignal;'],
    },
    {
        name: 'min',
        description: 'The smaller of this and `b`.',
        declarations: ['min(b: VideoValue): VideoSignal;'],
    },
    {
        name: 'mix',
        description: 'Crossfade from this to `b`.',
        declarations: ['mix(b: VideoValue, amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'wet',
        description:
            'Crossfades the signal this one was chained from against it: `x.blur(4).wet(0.3)`. 0 is that signal and 1 this one (default 0.5).',
        declarations: ['wet(mix?: VideoValue): VideoSignal;'],
    },
    {
        name: 'blend',
        description:
            "Crossfade from this to `b`, as Hydra's `blend` does: `amount` is not clipped, so past 1 it pushes beyond `b`.",
        declarations: [
            'blend(b: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'invert',
        description:
            'Crossfades this toward its complement, 1 minus it, by `amount`.',
        declarations: ['invert(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'range',
        description:
            "Maps each channel's 0 to 1 onto `min` to `max`: `signal.range(1, 3)` gives values from 1 to 3, for an input in its own units such as a zoom factor or a count.",
        declarations: [
            'range(min?: VideoValue, max?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'posterize',
        description:
            'Cuts this into `bins` steps spaced along a `gamma` curve.',
        declarations: [
            'posterize(bins?: VideoValue, gamma?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'wrap',
        description: 'Multiplies by `gain`, then keeps the fractional part.',
        declarations: ['wrap(gain?: VideoValue): VideoSignal;'],
    },
    {
        name: 'fold',
        description:
            'Multiplies by `gain`, then reflects what passes 1 back down.',
        declarations: ['fold(gain?: VideoValue): VideoSignal;'],
    },
    {
        name: 'osc',
        description:
            'A wave along this signal: `freq` cycles per unit of its brightness, offset by `phase`, gray unless `offset` puts red and blue that many cycles either side of green.',
        declarations: [
            "osc(\n    freq: VideoValue,\n    phase?: VideoValue,\n    offset?: VideoValue,\n    config?: { shape?: 'sine' | 'triangle' | 'saw' | 'square' },\n): VideoSignal;",
        ],
    },
    {
        name: 'comparator',
        description: 'Threshold with a soft edge.',
        declarations: [
            'comparator(threshold?: VideoValue, softness?: VideoValue, config?: { invert?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'hsv',
        description:
            'Uses the brightness of this as the hue of a color, so a ramp paints a rainbow. To color a mask instead, with a fixed hue and this as the brightness, use `tint`.',
        declarations: [
            'hsv(saturation?: VideoValue, value?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'tint',
        description:
            'Colors this: its brightness becomes the value of a color with the given hue and saturation, so a mask turns into a shape of that color.',
        params: [
            {
                name: 'hue',
                description: 'Hue, 0 to 1 around the color wheel (default 0)',
            },
            {
                name: 'saturation',
                description: '0 for gray, 1 for full color (default 1)',
            },
        ],
        declarations: [
            'tint(hue?: VideoValue, saturation?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'procAmp',
        description: 'Saturation, then gain and bias.',
        declarations: [
            'procAmp(gain?: VideoValue, bias?: VideoValue, saturation?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'hue',
        description: 'Turns every hue of this by `amount` of a full circle.',
        declarations: ['hue(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'color',
        description:
            'Tints this by a multiplier per channel; a negative one inverts its channel.',
        declarations: [
            'color(r?: VideoValue, g?: VideoValue, b?: VideoValue, a?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'shift',
        description:
            'Adds the fractional part of each amount to its channel of this.',
        declarations: [
            'shift(r?: VideoValue, g?: VideoValue, b?: VideoValue, a?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'thresh',
        description:
            'The brightness of this as a gray, stepped at `threshold` with a smooth edge.',
        declarations: [
            'thresh(threshold?: VideoValue, tolerance?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'brightness',
        description: 'Adds `amount` to the red, green and blue of this.',
        declarations: ['brightness(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'saturate',
        description: "Scales this signal's distance from its gray by `amount`.",
        declarations: ['saturate(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'colorama',
        description:
            'Shifts the hue, saturation and value of this by `amount` and wraps each channel, so colors cycle through bands.',
        declarations: ['colorama(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'contrast',
        description: "Scales this signal's distance from mid-gray by `amount`.",
        declarations: ['contrast(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'blur',
        description: 'Averages this over a disk of `radius`.',
        declarations: ['blur(radius?: VideoValue): VideoSignal;'],
    },
    {
        name: 'bloom',
        description:
            'Adds a blurred copy of this back on top of it, so bright areas glow.',
        declarations: [
            'bloom(radius?: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'edges',
        description: 'Brightness of the steepest change around each pixel.',
        declarations: ['edges(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'scanlines',
        description: 'Darkens evenly spaced horizontal lines of this.',
        declarations: [
            'scanlines(count?: VideoValue, strength?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'vignette',
        description: 'Darkens this toward the corners of the frame.',
        declarations: [
            'vignette(strength?: VideoValue, radius?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'grain',
        description: 'Adds film grain to this, redrawn every frame.',
        declarations: ['grain(amount?: VideoValue): VideoSignal;'],
    },
    {
        name: 'channel',
        description:
            'One channel of this, or its brightness, as an opaque gray.',
        declarations: [
            "channel(which?: 'r' | 'g' | 'b' | 'a' | 'luma'): VideoSignal;",
        ],
    },
    {
        name: 'swiz',
        description:
            "Reorders the channels of this: each letter of `pattern` names the channel that fills red, green and blue in turn, so `'gbr'` shifts them round and `'aaa'` shows the alpha. The alpha is kept.",
        declarations: ['swiz(pattern: string): VideoSignal;'],
    },
    {
        name: 'frameDelay',
        description:
            'This as it was `frames` frames ago; transparent black until then.',
        declarations: ['frameDelay(frames?: number): VideoSignal;'],
    },
    {
        name: 'key',
        description:
            'Shows this where `mask` is 1 and `background` where it is 0.',
        declarations: [
            'key(background: VideoValue, mask: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'layer',
        description: 'Lays `top` over this by the alpha of `top`.',
        declarations: ['layer(top: VideoValue): VideoSignal;'],
    },
    {
        name: 'mask',
        description:
            'This seen through `mask`: opaque where the mask is white and transparent where it is black; `config.keepColor` keeps the color of what is masked out.',
        declarations: [
            'mask(mask: VideoValue, config?: { keepColor?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'luma',
        description:
            'Keys this by its own brightness, with a smooth edge `tolerance` wide on each side of `threshold`; `config.invert` keeps the dark side, `config.keepColor` keeps the color of what is keyed out.',
        declarations: [
            'luma(threshold?: VideoValue, tolerance?: VideoValue, config?: { invert?: boolean; keepColor?: boolean }): VideoSignal;',
        ],
    },
    {
        name: 'warp',
        description: 'Zooms, turns and shifts everything this draws.',
        declarations: [
            'warp(config?: { zoom?: VideoValue; rotate?: VideoValue; shiftX?: VideoValue; shiftY?: VideoValue }): VideoSignal;',
        ],
    },
    {
        name: 'rotate',
        description:
            'Turns everything this draws by `turns`; positive is clockwise.',
        declarations: ['rotate(turns: VideoValue): VideoSignal;'],
    },
    {
        name: 'scale',
        description: 'Zooms everything this draws by `zoom` about the center.',
        declarations: ['scale(zoom: VideoValue): VideoSignal;'],
    },
    {
        name: 'scroll',
        description:
            'Shifts everything this draws right by `x` and up by `y`, as fractions of the frame.',
        params: [
            { name: 'x', description: 'Shift right (default 0)' },
            { name: 'y', description: 'Shift up (default 0)' },
        ],
        declarations: ['scroll(x?: VideoValue, y?: VideoValue): VideoSignal;'],
    },
    {
        name: 'displace',
        description: 'Reads this at positions pushed by `dx` and `dy`.',
        declarations: [
            'displace(dx: VideoValue, dy?: VideoValue, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulate',
        description: 'Pushes this around by another signal.',
        declarations: [
            'modulate(modulator: VideoSignal, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScale',
        description:
            'Scales this about the center by `offset + multiple * channel` of a modulator.',
        declarations: [
            'modulateScale(modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRotate',
        description:
            'Turns this about the center by `offset + multiple * red` of a modulator.',
        declarations: [
            'modulateRotate(modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulatePixelate',
        description:
            'Holds this constant over a grid of `offset + multiple * channel` cells.',
        declarations: [
            'modulatePixelate(modulator: VideoSignal, multiple?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateKaleid',
        description:
            'Mirrors this into `sides` wedges, pushed outward by a modulator.',
        declarations: [
            'modulateKaleid(modulator: VideoSignal, sides?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateHue',
        description:
            "Pushes this by the differences between a modulator's color channels.",
        declarations: [
            'modulateHue(modulator: VideoSignal, amount?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeat',
        description:
            'Tiles this and slides the picture inside every tile by a modulator.',
        declarations: [
            'modulateRepeat(modulator: VideoSignal, repeatX?: VideoValue, repeatY?: VideoValue, offsetX?: VideoValue, offsetY?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeatX',
        description:
            'Tiles this across and slides the picture inside every tile up by a modulator.',
        declarations: [
            'modulateRepeatX(modulator: VideoSignal, reps?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateRepeatY',
        description:
            'Tiles this up and slides the picture inside every tile across by a modulator.',
        declarations: [
            'modulateRepeatY(modulator: VideoSignal, reps?: VideoValue, offset?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScrollX',
        description: 'Scrolls this across by a modulator, wrapping.',
        declarations: [
            'modulateScrollX(modulator: VideoSignal, scroll?: VideoValue, speed?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'modulateScrollY',
        description: 'Scrolls this up by a modulator, wrapping.',
        declarations: [
            'modulateScrollY(modulator: VideoSignal, scroll?: VideoValue, speed?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'kaleid',
        description: 'Mirrors this around the center into `sides` wedges.',
        declarations: ['kaleid(sides?: VideoValue): VideoSignal;'],
    },
    {
        name: 'pixelate',
        description: 'Holds this constant across a grid of `x` by `y` cells.',
        declarations: [
            'pixelate(x?: VideoValue, y?: VideoValue): VideoSignal;',
        ],
    },
    {
        name: 'repeat',
        description: 'Tiles this `x` by `y` times.',
        declarations: ['repeat(x?: VideoValue, y?: VideoValue): VideoSignal;'],
    },
    {
        name: 'track',
        description:
            "How this picture mixes into its video track. It goes only on a track's whole value.",
        params: VIDEO_TRACK_OPTIONS.map(({ doc, name }) => ({
            name: `options.${name}`,
            description: doc,
        })),
        declarations: ['track(options?: VideoTrackOptions): VideoTrack;'],
    },
    {
        name: 'preview',
        description: 'Shows this in the editor and returns it.',
        declarations: [
            "preview(config?: { view?: 'image' | 'waveform' | 'vectorscope' }): this;",
        ],
    },
    {
        name: 'toCV',
        description: 'Averages a region of this into an audio control signal.',
        declarations: [
            'toCV(config?: { x?: number; y?: number; size?: number }): CollectionWithRange;',
        ],
    },
];
