import type { VideoLevels, VideoStripState } from '@modular/core';
import { VIDEO_MAIN_KEY, type VideoStripDef } from '../videoMix';

/** What the levels of a video track are when the patch sets none. */
export const DEFAULT_LEVELS: Required<VideoLevels> = {
    hue: 0,
    opacity: 1,
    saturation: 1,
    x: 0,
    y: 0,
    zoom: 1,
};

/** The state of the video track `key`, which shows with no options but for `state`. */
export const stripState = (
    key: string,
    state: Partial<VideoStripState> = {},
): VideoStripState => ({
    blend: 'normal',
    key,
    levels: DEFAULT_LEVELS,
    readable: true,
    shown: true,
    ...state,
});

/** The strip of the video track `key`; `over` replaces fields. */
export const videoTrack = (
    key: string,
    over: Partial<VideoStripDef> = {},
): VideoStripDef => ({
    blend: 'normal',
    key,
    label: key,
    levels: DEFAULT_LEVELS,
    mute: false,
    picture: 0,
    solo: false,
    ...over,
});

/** The video mixer's Main strip, at `opacity`, or set by a signal without one. */
export const videoMain = (opacity?: number): VideoStripDef => ({
    ...videoTrack(VIDEO_MAIN_KEY),
    label: 'Main',
    levels: { opacity },
    main: true,
});
