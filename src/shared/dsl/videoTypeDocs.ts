/** Docs of the DSL's video types; the Video page documents `$v` itself. */
import { VIDEO_BLENDS } from '../video/videoMix';
import { optionsDefinition, VIDEO_TRACK_OPTIONS } from './trackOptions';
import type { CheckedTypeDocumentation } from './typeDocs';

export const VIDEO_TYPE_NAMES = [
    'VideoSignal',
    'VideoValue',
    'VideoFile',
    'VideoTrackTap',
    'VideoGroup',
    'VideoTrack',
    'VideoTrackOptions',
    'VideoLevel',
    'VideoBlend',
] as const;

type VideoTypeName = (typeof VIDEO_TYPE_NAMES)[number];

export const VIDEO_TYPE_DOCS: Record<VideoTypeName, CheckedTypeDocumentation> =
    {
        VideoBlend: {
            definition: VIDEO_BLENDS.map((name) => `'${name}'`).join(' | '),
            description:
                "How a picture track's colors combine with those under it, as `blend` in its `.track()`. `'normal'` covers them. " +
                "`'add'`, `'screen'`, `'lighten'` and `'colorDodge'` brighten them, so black leaves them as they are. " +
                "`'multiply'`, `'darken'` and `'colorBurn'` darken them, so white leaves them as they are. " +
                "`'overlay'`, `'softLight'` and `'hardLight'` do both, for more contrast. `'difference'` inverts them where the track is bright. " +
                "The track's `opacity` and alpha set how much of the result shows. " +
                'Where a numbered picture or a group has nothing under the track, it shows as it is.',
            examples: [
                "back: $v.osc(10, $v.time).hsv()\nshape: $v.polygon(5).track({ blend: 'difference' })",
            ],
            name: 'VideoBlend',
            seeAlso: ['VideoTrackOptions'],
        },
        VideoFile: {
            definition:
                'VideoSignal & { audio: Collection; _playhead: Collection }',
            description:
                "The picture of video files from `$v.video()` or `$v.videoPlaylist()`: a `VideoSignal` that also has the files' sound as `audio` and the playback position in seconds as `_playhead`. Chaining from it gives a plain `VideoSignal`; `preview` returns the file itself.",
            examples: [
                "soundtrack: $v.video('/clips/loop.mp4').audio",
                "const clip = $v.video('/clips/loop.mp4')\npicture: clip\nclip._playhead.scope()",
            ],
            name: 'VideoFile',
            seeAlso: ['VideoSignal', 'Collection'],
        },
        VideoGroup: {
            definition: 'class { track(options?: VideoTrackOptions) }',
            description:
                'What `$v.group()` gives. Label it to show it, or end it with `.track({ ... })` to set how it mixes.',
            examples: [
                'ring$shapes: $v.hsv(0.1).mask($v.polygon(6, 0.3))\ndot$shapes: $v.hsv(0.6).mask($v.shape(0.1))\nshapes: $v.group((mix) => mix.bloom())',
            ],
            name: 'VideoGroup',
            seeAlso: ['VideoTrack', 'VideoTrackOptions', 'Track labels'],
        },
        VideoLevel: {
            definition: 'number | Collection | CollectionWithRange',
            description:
                "What a numeric option of a picture's `.track()`, and `$v.setMainOpacity`, takes: a number, or an audio signal that it follows, such as a slider or an LFO, its lanes summed to one. " +
                "It is one value for the whole picture, so it takes no picture: use `.mask()` to shape one. A signal's values are used as they are, so give it the option's range with `.range()`.",
            examples: [
                "shape: $v.polygon(5).track({\n  opacity: $slider('Shape', 1, 0, 1),\n})",
                "shape: $v.polygon(5).track({\n  x: $sine('0.5hz').range(-0.3, 0.3),\n})",
            ],
            name: 'VideoLevel',
            seeAlso: ['VideoTrackOptions', 'VideoValue'],
        },
        VideoSignal: {
            definition: 'interface { track(); preview(); hsv(); … }',
            description:
                'A video signal: a color with an alpha at every pixel, each channel 0 to 1. Generators such as `$v.osc`, `$v.noise` and `$v.shape` make gray signals; `$v.hsv`, `$v.solid` and `$v.image` make colors. ' +
                'Label one to show it, as in `back: $v.osc(10)`. Where a module wants a number, a signal gives its brightness. The Video page lists every generator and chain method.',
            examples: ['stars: $v.osc(10).kaleid(4)'],
            name: 'VideoSignal',
            seeAlso: ['VideoValue', 'VideoTrackTap', 'Track labels'],
        },
        VideoTrack: {
            definition: 'class {}',
            description:
                "A picture with how it mixes into its video track, from `.track()`, which goes only on a track's whole value. Nothing chains on it.",
            examples: [
                'back: $v.osc(10, $v.time).hsv()\nshape: $v.polygon(5).track({ zoom: 0.5, x: 0.25 })',
            ],
            name: 'VideoTrack',
            seeAlso: ['VideoTrackOptions', 'VideoSignal', 'Track labels'],
        },
        VideoTrackOptions: {
            definition: optionsDefinition(VIDEO_TRACK_OPTIONS),
            description:
                "Options of a picture's `.track()`: how its track mixes with the pictures under it. Its name, mute and solo come from its label. " +
                "The Video Mixer's fader, knobs and blend menu rewrite these options. " +
                '`x`, `y` and `zoom` place the finished picture as a frame, with the tracks under it showing around it.',
            examples: [
                "back: $v.osc(10, $v.time).hsv()\nshape: $v.polygon(5).track({\n  opacity: 0.8,\n  blend: 'add',\n  zoom: 0.5,\n  x: 0.2,\n})",
                "back: $v.osc(10, $v.time).hsv()\nbeat: $v.shape(0.2).track({\n  opacity: $perc($pulse('2hz')).range(0, 1),\n  blend: 'add',\n}) // Flashes on every beat",
            ],
            name: 'VideoTrackOptions',
            seeAlso: ['VideoLevel', 'VideoBlend', 'Track labels'],
        },
        VideoTrackTap: {
            definition: 'interface extends VideoSignal {}',
            description:
                "A picture track's picture, as its label's name reads: chain on it, mix it or mask with it in any other track, above or below. " +
                'It is the picture as the options of its `.track()` place, color and fade it, before its `blend`. ' +
                "It is empty while the track is muted, and another track's solo leaves it as it is. " +
                'Its channels are clipped to 0..1, and its border color continues past the frame, so to keep a value above 1, or a pattern wider than the frame, put the picture in a `const` and chain on that. ' +
                'It has no `audio` or `_playhead`: read those from the video file.\n\n' +
                'In its own line, the name is the picture one frame ago, before the options of its `.track()` and its mute. A trail so builds on itself, is dimmed as a whole by its fader, and goes on while it is muted. ' +
                'Tracks can also read each other in a loop: each then reads those above it on this frame and those below it one frame late, and a group counts as below its tracks. Muting one of them empties the loop.',
            examples: [
                'trail: trail\n  .scale(1.03)\n  .mult(0.95)\n  .layer($v.hsv($v.time).mask($v.shape(0.1))) // Builds on its last frame',
                'back: $v.osc(10, $v.time).hsv()\nglow: back.blur().mask($v.shape(0.3, 0.2))',
            ],
            name: 'VideoTrackTap',
            seeAlso: ['VideoSignal', 'VideoTrackOptions', 'Track labels'],
        },
        VideoValue: {
            definition:
                'number | VideoSignal | Collection | CollectionWithRange',
            description:
                "What a video param takes: a constant, a `VideoSignal`, or an audio signal whose live value drives it, such as a slider or an LFO, its lanes summed to one. A pattern's values are used as they are.",
            examples: ["back: $v.osc($slider('Freq', 10, 1, 40))"],
            name: 'VideoValue',
            seeAlso: ['VideoSignal', 'Signal'],
        },
    };
