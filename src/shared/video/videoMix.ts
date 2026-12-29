import type { VideoBlend, VideoLevels, VideoMixState } from '@modular/core';
import type { PatchLocation } from '@shoreline/lang';

/** The highest number a picture can have. Picture 0 is the screen. */
export const MAX_PICTURE = 15;

/** What can lie beyond the border of a stored frame that a shader reads. */
export const FRAME_EDGES = ['clamp', 'repeat', 'mirror'] as const;

export type FrameEdge = (typeof FRAME_EDGES)[number];

/** The mixer key of the main fader and function of the video, which no track has. */
export const VIDEO_MAIN_KEY = '__videoMain__';

/** Most video tracks a patch can have; the engine refuses more as well. */
export const MAX_VIDEO_TRACKS = 64;

/**
 * How a video track can cover the ones under it. A blend's place in the list is
 * its number in the compositor's shader.
 */
export const VIDEO_BLENDS = [
    'normal',
    'add',
    'screen',
    'multiply',
    'difference',
    'lighten',
    'darken',
    'overlay',
    'softLight',
    'hardLight',
    'colorDodge',
    'colorBurn',
] as const satisfies readonly VideoBlend[];

/** The options of a video track that are numbers. */
export const VIDEO_LEVELS = [
    'opacity',
    'x',
    'y',
    'zoom',
    'hue',
    'saturation',
] as const;

export type VideoLevel = (typeof VIDEO_LEVELS)[number];

/**
 * The range each level plays in, and what it is when the patch leaves it out.
 *
 * `x` and `y` move the picture by that fraction of the frame, right and up, and
 * `zoom` sizes it about its center. `hue` adds turns, as `.hue()` does, and
 * `saturation` multiplies, as `.saturate()` does.
 */
export const VIDEO_LEVEL_RANGES: Readonly<
    Record<VideoLevel, { min: number; max: number; default: number }>
> = {
    opacity: { default: 1, max: 1, min: 0 },
    x: { default: 0, max: 1, min: -1 },
    y: { default: 0, max: 1, min: -1 },
    zoom: { default: 1, max: 4, min: 0 },
    hue: { default: 0, max: 0.5, min: -0.5 },
    saturation: { default: 1, max: 2, min: 0 },
};

/**
 * What `level` plays at when it is set to `value`: past its range a hue wraps
 * round, and the others stop at the end.
 */
export function playedLevel(level: VideoLevel, value: number): number {
    const { max, min } = VIDEO_LEVEL_RANGES[level];
    if (level === 'hue' && (value < min || value > max)) {
        // Without the noise of the subtraction, which the mixer would show.
        return Number((value - Math.round(value)).toFixed(6));
    }
    return Math.min(max, Math.max(min, value));
}

/** One video track's strip in the video mixer, or the Main strip. */
export interface VideoStripDef {
    /** The track's name, which no track of the patch shares, sound included;
     *  `VIDEO_MAIN_KEY` for Main. */
    key: string;
    /** The name as the mixer shows it: underscores read as spaces. */
    label: string;
    /** Set on the strip that fades the finished screen. It has an opacity, and
     *  no mute, solo, blend or other level. */
    main?: true;
    /** The number of the picture the track shows in, through the groups around
     *  it; 0 is the screen. */
    picture: number;
    /** The name of the group's track it plays into; absent without one. */
    group?: string;
    /** Whether the track's value is a `$v.group()`. */
    isGroup?: boolean;
    mute: boolean;
    solo: boolean;
    blend: VideoBlend;
    /** What each level is set to, past its range too. One that a signal or a
     *  slider sets is left out, and its control takes no input. */
    levels: VideoLevels;
    /** Whether the label's value is a `.track(...)` that the label's own
     *  code does not show, so the mixer cannot rewrite its options. */
    fromTrack?: boolean;
    /** Where the patch labels the track; absent for Main. */
    sourceLocation?: PatchLocation;
}

/**
 * How the video tracks mix and which show, for each patch that a click or a
 * move in the mixer reached.
 */
export interface VideoMixUpdate {
    /** The playing patch's tracks, then those of the patch that waits for its bar. */
    mixes: VideoMixState[];
    /** Seconds the levels it changes glide over, where that is not the usual. */
    rampSeconds?: number;
}
