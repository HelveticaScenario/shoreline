import {
    renderOptionMembers,
    VIDEO_TRACK_OPTIONS,
} from '../../../shared/dsl/trackOptions';
import { VIDEO_BLENDS } from '../../../shared/video/videoMix';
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
 * make colors. A label shows one, as in \`back: $v.osc(10)\`. Where a module
 * wants a number, a signal gives its brightness.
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
 * The picture of video files from \`$v.video\` or \`$v.videoPlaylist\`: a
 * {@link VideoSignal} that also has the files' sound as \`audio\` and the
 * playback position in seconds within the file that is playing as
 * \`_playhead\`, both as audio signals. Chaining from it, such as \`.hsv()\`,
 * gives a plain {@link VideoSignal}; \`preview\` returns the file itself.
 */
interface VideoFile extends VideoSignal {
    /** The sound of the files, playing at the video's speed between its loop points. */
    readonly audio: Collection;
    /** The playback position in the file that is playing, in seconds. */
    readonly _playhead: Collection;
}`,
        ),
    ),
    extending(
        'VideoSignal',
        declared(
            'VideoTrackTap',
            `/**
 * A picture track's picture, as its label's name reads: a {@link VideoSignal}
 * of the track on this frame, placed, colored and faded by its \`.track()\`,
 * and empty while the track is muted. In the track's own line it is the picture
 * one frame ago, before its \`.track()\` and its mute. In a loop of tracks, one
 * on a line below is read one frame late.
 */
interface VideoTrackTap extends VideoSignal {}`,
        ),
    ),
    declared(
        'VideoTrack',
        `/**
 * A picture with how it mixes into its video track, from \`.track()\`, which
 * goes only on a track's whole value:
 * \`shape: $v.polygon(5).track({ zoom: 0.5 })\`. Nothing chains on it.
 */
class VideoTrack {
    private constructor();
    /** Sets it apart from the picture it was made from. */
    #videoTrack: true;
}`,
    ),
    declared(
        'VideoGroup',
        `/**
 * What {@link $v.group} gives. Label it to show it, or end it with
 * \`.track({ ... })\` to set how it mixes.
 */
class VideoGroup {
    private constructor();
    /** Sets a group apart from any other value. */
    #videoGroup: true;

    /**
     * How the group mixes into its track. It goes only on the track's whole value.
     * @param options Track options ({@link VideoTrackOptions})
     */
    track(options?: VideoTrackOptions): VideoTrack;
}`,
    ),
    declared(
        'VideoTrackOptions',
        `/**
 * Options of {@link VideoSignal.track}: how a picture's track mixes with the
 * pictures under it. Its name, mute and solo come from its label.
 */
interface VideoTrackOptions {
${renderOptionMembers(VIDEO_TRACK_OPTIONS)}
}`,
    ),
    declared(
        'VideoLevel',
        `/**
 * What a numeric option of a picture's \`.track()\`, and
 * \`$v.setMainOpacity\`, takes: a number, or an audio signal that it follows,
 * such as a \`$slider\` or an LFO, with several lanes summed to one.
 */
type VideoLevel = number | Collection | CollectionWithRange;`,
    ),
    declared(
        'VideoBlend',
        `/** How a picture track's colors combine with those under it. */
type VideoBlend = ${VIDEO_BLENDS.map((name) => `'${name}'`).join(' | ')};`,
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
    generateVideoNamespace(),
];
