/** Checks what a patch gives a picture's `.track()`. */
import {
    NOT_A_BLEND_MESSAGE,
    NOT_TRACK_OPTIONS_MESSAGE,
    notALevelMessage,
    pictureAsLevelMessage,
    trackOptionMessage,
} from '@shoreline/lang';
import { VIDEO_TRACK_OPTIONS } from '../../../shared/dsl/trackOptions';
import {
    VIDEO_BLENDS,
    VIDEO_LEVELS,
    type VideoLevel,
} from '../../../shared/video/videoMix';
import { BaseCollection, canBeTrackOptions } from '../GraphBuilder';
import { isPicture } from './isPicture';
import { describe } from './videoBuilderTypes';
import type { VideoTrackOptions } from './VideoTrack';

const OPTION_NAMES: ReadonlySet<string> = new Set(
    VIDEO_TRACK_OPTIONS.map(({ name }) => name),
);

/** Throws where `value` cannot be the level `name` of a picture. */
function checkLevel(name: VideoLevel, value: unknown): void {
    if (
        value === undefined ||
        value instanceof BaseCollection ||
        (typeof value === 'number' && Number.isFinite(value))
    ) {
        return;
    }
    throw new Error(
        isPicture(value)
            ? pictureAsLevelMessage(name)
            : `${notALevelMessage(name)}, got ${describe(value)}`,
    );
}

/** `options` as a picture's track takes them. Throws where it cannot. */
export function videoTrackOptions(options: unknown): VideoTrackOptions {
    if (!canBeTrackOptions(options)) {
        throw new Error(
            `${NOT_TRACK_OPTIONS_MESSAGE}, got ${describe(options)}`,
        );
    }
    for (const name of Object.keys(options)) {
        if (!OPTION_NAMES.has(name)) {
            throw new Error(trackOptionMessage(name, 'picture'));
        }
    }
    // A copy, so that the patch cannot change what is checked here.
    const given: VideoTrackOptions = Object.fromEntries(
        VIDEO_TRACK_OPTIONS.map(({ name }) => [name, options[name]]),
    );
    VIDEO_LEVELS.forEach((name) => checkLevel(name, given[name]));
    const { blend } = given;
    if (blend !== undefined && !VIDEO_BLENDS.includes(blend)) {
        throw new Error(`${NOT_A_BLEND_MESSAGE}, got ${describe(blend)}`);
    }
    return given;
}
