/** Docs of the DSL's video types; the Video page documents `$v` itself. */
import type { CheckedTypeDocumentation } from './typeDocs';

export const VIDEO_TYPE_NAMES = [
    'VideoSignal',
    'VideoValue',
    'VideoBuffer',
    'VideoFile',
] as const;

type VideoTypeName = (typeof VIDEO_TYPE_NAMES)[number];

export const VIDEO_TYPE_DOCS: Record<VideoTypeName, CheckedTypeDocumentation> =
    {
        VideoBuffer: {
            definition:
                '{ write(signal): VideoSignal; read(config?): VideoSignal }',
            description:
                'A frame store from `$v.buffer()`: `write` a signal into it, and `read` what it held on the previous frame, optionally zoomed, rotated or shifted.',
            examples: [
                [
                    'const trails = {',
                    '  const buf = $v.buffer()',
                    '  buf',
                    '    .write($v.osc(10).add(buf.read({ zoom: 1.02 }).mult(0.9)))',
                    '    .out()',
                    '}',
                ].join('\n'),
            ],
            name: 'VideoBuffer',
            seeAlso: ['VideoSignal'],
        },
        VideoFile: {
            definition:
                'VideoSignal & { audio: Collection; _playhead: Collection }',
            description:
                "A video file's picture from `$v.video()`: a `VideoSignal` that also has the file's sound as `audio` and its playback position in seconds as `_playhead`. Chaining from it gives a plain `VideoSignal`; `out` and `preview` return the file itself.",
            examples: [
                "soundtrack: $v.video('/clips/loop.mp4').audio",
                [
                    'const visual = {',
                    "  const clip = $v.video('/clips/loop.mp4')",
                    '  clip.out()',
                    '  clip._playhead.scope()',
                    '}',
                ].join('\n'),
            ],
            name: 'VideoFile',
            seeAlso: ['VideoSignal', 'Collection'],
        },
        VideoSignal: {
            definition: 'interface { out(); preview(); hsv(); … }',
            description:
                'A video signal: a color with an alpha at every pixel, each channel 0 to 1. Generators such as `$v.osc`, `$v.noise` and `$v.shape` make gray signals; `$v.hsv`, `$v.solid` and `$v.image` make colors. ' +
                'Display one with `.out()`. Where a module wants a number, a signal gives its brightness. The Video page lists every generator and chain method.',
            examples: ['const visual = $v.osc(10).kaleid(4).out()'],
            name: 'VideoSignal',
            seeAlso: ['VideoValue'],
        },
        VideoValue: {
            definition:
                'number | VideoSignal | Collection | CollectionWithRange',
            description:
                "What a video param takes: a constant, a `VideoSignal`, or an audio signal whose live value drives it, such as a slider or an LFO, its lanes summed to one. A pattern's values are used as they are.",
            examples: [
                "const visual = $v.osc($slider('Freq', 10, 1, 40)).out()",
            ],
            name: 'VideoValue',
            seeAlso: ['VideoSignal', 'Signal'],
        },
    };
