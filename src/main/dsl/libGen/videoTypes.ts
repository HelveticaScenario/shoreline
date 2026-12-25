import {
    generateVideoChainMembers,
    generateVideoNamespace,
} from '../videoLibGen';
import { declared, extending, type LibText } from './libText';

/** Video signals and what they are made from. */
export const VIDEO_TYPES: readonly LibText[] = [
    declared(
        'VideoSignal',
        `/**
 * A video signal: a color with an alpha at every pixel, each channel in the
 * range 0..1. Generators such as \`$v.osc\`, \`$v.noise\` and \`$v.shape\`
 * make gray signals; \`$v.hsv\`, \`$v.solid\`, \`$v.image\` and others
 * make colors. Display one with \`$v.out\`. Where a module wants a number,
 * a signal gives its brightness.
 */
interface VideoSignal {
    readonly __videoSignal: true;
    /** The red channel as a gray signal. */
    readonly r: VideoSignal;
    /** The green channel as a gray signal. */
    readonly g: VideoSignal;
    /** The blue channel as a gray signal. */
    readonly b: VideoSignal;
    /** The alpha as a gray signal. */
    readonly a: VideoSignal;`,
        generateVideoChainMembers(),
        '}',
    ),
    extending(
        'VideoSignal',
        declared(
            'VideoFile',
            `/**
 * A video file's picture from \`$v.video\`: a {@link VideoSignal} that also
 * has the file's sound as \`audio\` and its playback position in seconds as
 * \`_playhead\`, both as audio signals. Chaining from it, such as \`.hsv()\`,
 * gives a plain {@link VideoSignal}; \`out\` and \`preview\` return the file
 * itself.
 */
interface VideoFile extends VideoSignal {
    /** The sound of the file, playing at its speed between its loop points. */
    readonly audio: Collection;
    /** The video's playback position, in seconds. */
    readonly _playhead: Collection;
}`,
        ),
    ),
    declared(
        'VideoValue',
        `/**
 * A constant, a {@link VideoSignal}, or an audio signal whose live value drives
 * the input: a \`$slider\` / \`$btn\` / \`$toggleBtn\`, or any module output
 * such as an LFO or envelope, with several lanes summed to one. A
 * pattern's values are used as they are, so \`\` $\`0 0.5 1\` \`\` steps from 0
 * to 1.
 */
type VideoValue = number | VideoSignal | Collection | CollectionWithRange;`,
    ),
    declared(
        'VideoBuffer',
        `/**
 * A frame store from \`$v.buffer\`: \`write\` a signal into it, and \`read\`
 * what it held on the previous frame.
 */
interface VideoBuffer {
    /**
     * The previous frame of the buffer, resampled through a zoom, rotation,
     * shift and edge mode, as for \`$v.feedback\`.
     */
    read(config?: {
        /** Magnification about the center; above 1 zooms in (default 1) */
        zoom?: VideoValue;
        /** Turns; positive turns the picture clockwise (default 0) */
        rotate?: VideoValue;
        /** Horizontal move as a fraction of the width; positive moves right (default 0) */
        shiftX?: VideoValue;
        /** Vertical move as a fraction of the height; positive moves up (default 0) */
        shiftY?: VideoValue;
        /** What lies beyond the frame border (default \`'clamp'\`) */
        edge?: 'clamp' | 'repeat' | 'mirror';
    }): VideoSignal;
    /** Stores a signal for the next frame to read, and returns it. */
    write(signal: VideoSignal): VideoSignal;
}`,
    ),
    generateVideoNamespace(),
];
