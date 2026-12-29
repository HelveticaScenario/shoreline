/** What is wrong with a track that shows a picture. */
import { TRACK_OPTIONS, VIDEO_TRACK_OPTIONS } from '../shared/dsl/trackOptions';
import {
    FRAME_EDGES,
    MAX_PICTURE,
    VIDEO_BLENDS,
    type VideoLevel,
} from '../shared/video/videoMix';
import { labelParts } from './trackLabels';

/** Whether a picture can have the number `value`. */
export function isPictureNumber(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= MAX_PICTURE
    );
}

/**
 * Why the label `raw`, on a picture, cannot end in the number it does, or null
 * when it can, or ends in none.
 */
export function pictureNumberError(raw: string): string | null {
    const [, number, mono] =
        /^(\d+)(m?)$/.exec(labelParts(raw).suffix ?? '') ?? [];
    if (number === undefined) {
        return null;
    }
    const plain = raw.split('$', 1)[0];
    if (!isPictureNumber(Number(number))) {
        return `\`${raw}\`: a picture's number must be 0-${MAX_PICTURE}, got ${number}`;
    }
    return mono
        ? `\`${raw}\`: a picture has no mono. Write \`${plain}$${number}\`.`
        : null;
}

/** What `$v.src` says without a number that the patch shows where it is called. */
export const NO_PICTURE_NUMBER_MESSAGE = `\`$v.src\` needs the number of a picture, 0 to ${MAX_PICTURE}, written in place, as in \`$v.src(1)\``;

/** What `$v.src` says of `given`, which is no picture's number. */
export function pictureNumberMessage(given: number | string): string {
    return `\`$v.src\` takes the number of a picture, a whole number from 0 to ${MAX_PICTURE}, got ${given}`;
}

/** What `$v.src` says of `picture`, when no track plays into it. */
export function unplayedPictureMessage(picture: number): string {
    return picture === 0
        ? 'Nothing plays into the screen, which `$v.src(0)` reads. Label a picture to show it, as in `back: $v.osc(10)`.'
        : `No track plays into picture ${picture}. End the label of a picture in \`$${picture}\`, as in \`loop$${picture}: $v.osc(10)\`.`;
}

/** What `$v.src` says of an `edge` that it does not know. */
export const NOT_AN_EDGE_MESSAGE = `$v.src: \`edge\` must be one of ${FRAME_EDGES.join(', ')}`;

/** The error for the label `raw` of a sound that plays into the picture `name`. */
export function pictureAsGroupMessage(raw: string, name: string): string {
    return `\`${raw}\`: ${name} is a picture, not a group`;
}

/** The error for the label `raw` of a picture that plays into the group of sounds `group`. */
export function pictureInSoundGroupMessage(raw: string, group: string): string {
    return `\`${raw}\`: ${group} is a group of sounds, from $group(). Only a sound can play into it: a picture plays into a $v.group()`;
}

/** The error for the label `raw` of a picture that plays into `name`, which is no group. */
export function notAPictureGroupMessage(raw: string, name: string): string {
    return `\`${raw}\`: ${name} is not a group. A group of pictures is a track whose value is $v.group()`;
}

/** The error for the label `raw` of a sound that plays into the picture group `group`. */
export function soundInPictureGroupMessage(raw: string, group: string): string {
    return `\`${raw}\`: ${group} is a group of pictures, from $v.group(). Only a picture can play into it: a sound plays into a $group()`;
}

/**
 * What reading `member` of the name of a picture's track says, where `member`
 * is one of the signals that only a video file has.
 */
export function noFileSoundMessage(member: string): string {
    return `The name of a picture's track has no \`${member}\`. Put the video file in a const, label the const to show it, and read \`${member}\` from the const.`;
}

/**
 * What reading a name that the globals, `$v` or a picture lack says, where a label
 * does what the name is for: showing a picture, or keeping it for the next frame.
 */
export const MISSING_MEMBERS: Readonly<
    Record<'global' | '$v' | 'picture', ReadonlyMap<string, string>>
> = {
    global: new Map([
        [
            '$scopeXY',
            "There is no `$scopeXY`. Write `$v.scopeXY`, and label its picture to show it, as in `beam: $v.scopeXY($stereo($sine('c3'), $sine('g3')))`.",
        ],
    ]),
    $v: new Map([
        [
            'out',
            '`$v` has no `out`. A label shows a picture: write `back: $v.osc(10)`, not `$v.out($v.osc(10))`. In `$v.setEndOfChainCb`, return the picture.',
        ],
        [
            'buffer',
            '`$v` has no `buffer`. To keep a picture for the next frame, end its label in a number, as in `trail$1: $v.osc(10)`, and read it with `$v.src(1)`.',
        ],
        [
            'feedback',
            '`$v` has no `feedback`. End a label in a number, and read its last frame with `$v.src`: write `loop$1: $v.src(1).scale(1.01).mult(0.9).add($v.shape(0.1))`, and show it with `show: $v.src(1)`.',
        ],
    ]),
    picture: new Map([
        [
            'out',
            'A picture has no `.out()`. A label shows it: write `back: $v.osc(10)`, not `$v.osc(10).out()`. In `$v.setEndOfChainCb`, return the picture.',
        ],
        [
            'write',
            'A picture has no `.write()`. To keep a picture for the next frame, end its label in a number, as in `trail$1: $v.osc(10)`, and read it with `$v.src(1)`.',
        ],
    ]),
};

/** What a picture says where a sound is wanted. */
export const PICTURE_AS_SOUND_MESSAGE =
    'A picture is not a signal for sound. To follow its brightness, read it with .toCV(), as in $v.osc(10).toCV()';

/** The options that the `.track()` of a sound and of a picture takes. */
const OPTIONS_OF = {
    picture: VIDEO_TRACK_OPTIONS.map(({ name }) => name),
    sound: TRACK_OPTIONS.map(({ name }) => name),
};

/** What the `.track()` of a sound or a picture says of `option`, which it does not take. */
export function trackOptionMessage(
    option: string,
    on: keyof typeof OPTIONS_OF,
): string {
    const names = OPTIONS_OF[on];
    const listed = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const other = on === 'sound' ? 'picture' : 'sound';
    if (OPTIONS_OF[other].includes(option)) {
        return `\`${option}\` is for the .track of a ${other}, and this is a ${on}. The .track of a ${on} takes ${listed}`;
    }
    const label =
        on === 'sound'
            ? 'name, mute, solo and channels'
            : 'name, mute and solo';
    return `.track has no \`${option}\` option: it takes ${listed}, and the track's label sets its ${label}`;
}

/** What `.track()` says of something that is not options. */
export const NOT_TRACK_OPTIONS_MESSAGE = '.track takes an options object';

/** What a picture's `.track()` says of a `blend` that it does not know. */
export const NOT_A_BLEND_MESSAGE = `.track: \`blend\` must be one of ${VIDEO_BLENDS.join(', ')}`;

/** What a picture's `.track()` says of something that cannot set `level`. */
export function notALevelMessage(level: VideoLevel): string {
    return `.track: \`${level}\` must be a finite number or an audio signal`;
}

/** What `$v.setMainOpacity` says of something that cannot set it. */
export const NOT_A_MAIN_OPACITY_MESSAGE =
    '$v.setMainOpacity: `opacity` must be a finite number or an audio signal';

/** What `$v.setEndOfChainCb` says of something that is no function. */
export const NOT_A_MAIN_FUNCTION_MESSAGE =
    '$v.setEndOfChainCb: takes a function of the screen, as in $v.setEndOfChainCb((mix) => mix.blur())';

/** What `$v.setEndOfChainCb` says of a function that returns something else. */
export const MAIN_FUNCTION_GIVES_NO_PICTURE_MESSAGE =
    '$v.setEndOfChainCb: the callback must return a picture';

/** What `$v.group` says of something that is no function. */
export const NOT_A_GROUP_FUNCTION_MESSAGE =
    '$v.group: takes a function that processes its mix, as in shapes: $v.group((mix) => mix.bloom())';

/** What `$v.group` says of a function that returns something else. */
export const GROUP_FUNCTION_GIVES_NO_PICTURE_MESSAGE =
    '$v.group: the function must return a picture, as in shapes: $v.group((mix) => mix.bloom())';

/** What giving a picture as `level`, of a picture's track or of the main fader, says. */
export function pictureAsLevelMessage(level: VideoLevel): string {
    return `\`${level}\` is one value for the whole picture, so it takes a number or an audio signal. To shape a picture with another, chain .mask(...), as in $v.osc(10).mask($v.shape())`;
}

/** What a track that reads as a picture, and whose value is not one, says. */
export const NOT_A_PICTURE_MESSAGE =
    'This track is written as a picture, but its value is not one. Give the track one picture, such as $v.osc(10), or a sound.';
