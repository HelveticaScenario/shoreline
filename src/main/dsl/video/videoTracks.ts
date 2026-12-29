import type {
    VideoLevels,
    VideoMixerSpec,
    VideoStripSpec,
} from '@modular/core';
import type { PatchLocation, TrackLabel } from '@shoreline/lang';
import type {
    VideoLevelSignals,
    VideoSetting,
    VideoValue,
} from '../../../shared/video/videoGraph';
import {
    MAX_VIDEO_TRACKS,
    VIDEO_LEVEL_RANGES,
    VIDEO_LEVELS,
    VIDEO_MAIN_KEY,
    type VideoLevel,
    type VideoStripDef,
} from '../../../shared/video/videoMix';
import { lineSuffix } from '../captureSourceLocation';
import type { AudioSignal } from './videoBuilderTypes';
import { VideoGroup } from './VideoGroup';
import type { VideoOutput } from './VideoOutput';
import { VideoTrack, type VideoTrackOptions } from './VideoTrack';

/** A labelled picture, which the patch lays over those labelled before it. */
interface VideoLayer {
    /** What the track is, as error messages name it. */
    label: string;
    /** The track's name, as the video mixer shows it. */
    displayName: string;
    /** Whether its value is a `.track(...)` its code does not show. */
    fromTrack: boolean;
    /** Where the patch labels it. */
    location?: PatchLocation;
    strip: VideoStripSpec;
    /** The levels that a signal or a slider sets, which `strip` leaves out. */
    signals: VideoLevelSignals;
    /** The `$v.group()` it shows, for a track that is one. */
    shows?: VideoGroup;
    /** The number of the `$v.group()` it plays into, once `resolveGroups` has run. */
    group?: number;
    value: VideoValue;
}

/**
 * The pictures a patch lays over one another: each labelled one in source
 * order, a later one over those before it. A label ends in the number of the
 * finished picture its track plays into, 0 being the screen, or in the name of
 * the group it plays into.
 */
export class VideoTracks {
    /** Every picture, the lowest first. */
    readonly layers: VideoLayer[] = [];

    constructor(
        /** Gives a shader the live value of `signal`, for the level `name`. */
        private readonly bind: (
            name: VideoLevel,
            signal: AudioSignal,
        ) => VideoSetting,
    ) {}

    /** Adds the track that `label`, at `location`, makes of `value`.
     *  `callsTrack` says the labelled code itself ends with a `.track(...)`. */
    add(
        { channel, displayName, group, name, state }: TrackLabel,
        value: VideoOutput | VideoTrack | VideoGroup,
        location?: PatchLocation,
        callsTrack = false,
    ): void {
        const isTrack = value instanceof VideoTrack;
        const { options, source } = isTrack
            ? value
            : { options: {}, source: value };
        if (this.layers.length >= MAX_VIDEO_TRACKS) {
            throw new Error(
                `${name} would be video track ${MAX_VIDEO_TRACKS + 1}; a patch can have at most ${MAX_VIDEO_TRACKS}${lineSuffix(location)}`,
            );
        }
        const isGroup = source instanceof VideoGroup;
        const first =
            isGroup && this.layers.find(({ shows }) => shows === source);
        if (first) {
            const { key } = first.strip;
            throw new Error(
                `${key}${lineSuffix(first.location)} and ${name}${lineSuffix(location)} play the same $v.group(). Give each its own, or read the first by name, as in \`${name}: ${key}\``,
            );
        }
        const { signals, ...mixed } = this.mixOf(options);
        this.layers.push({
            displayName,
            fromTrack: isTrack && !callsTrack,
            label: `track ${name}`,
            location,
            shows: isGroup ? source : undefined,
            signals,
            strip: {
                ...mixed,
                ...(group !== null && { group }),
                isGroup,
                key: name,
                mute: state.mute,
                picture: channel,
                solo: state.solo,
            },
            value: (isGroup ? source.played : source).value,
        });
    }

    /**
     * Finds the group that each track with one plays into, and the picture it
     * shows in through the groups around it. It takes every label of the patch,
     * as a group can be on any line.
     */
    resolveGroups(): void {
        const byName = new Map(
            this.layers.map((layer) => [layer.strip.key, layer]),
        );
        const groupAround = ({ label, location, strip }: VideoLayer) => {
            if (strip.group === undefined) return undefined;
            const around = byName.get(strip.group);
            if (around?.shows === undefined) {
                throw new Error(
                    `${label} cannot play into ${strip.group}, which is not a group. A group of pictures is a track whose value is $v.group()${lineSuffix(location)}`,
                );
            }
            return around;
        };
        for (const layer of this.layers) {
            let around = groupAround(layer);
            layer.group = around?.shows?.index;
            while (around) {
                layer.strip.picture = around.strip.picture;
                around = groupAround(around);
            }
        }
    }

    /** How a track with `options` mixes: a level is a number or a signal, never both. */
    private mixOf({
        blend = 'normal',
        ...given
    }: VideoTrackOptions): Pick<VideoStripSpec, 'blend' | 'levels'> &
        Pick<VideoLayer, 'signals'> {
        const levels: VideoLevels = {};
        const signals: VideoLevelSignals = {};
        for (const name of VIDEO_LEVELS) {
            const level = given[name] ?? VIDEO_LEVEL_RANGES[name].default;
            if (typeof level === 'number') levels[name] = level;
            else signals[name] = this.bind(name, level);
        }
        return { blend, levels, signals };
    }

    /**
     * The strip of each picture, for the video mixer, lowest first, then the
     * Main strip, whose opacity is `mainOpacity` where a number sets it. None
     * without a picture.
     */
    stripDefs(mainOpacity: number | undefined): VideoStripDef[] {
        if (this.layers.length === 0) return [];
        const strips = this.layers.map(
            ({ displayName, fromTrack, location, strip }): VideoStripDef => ({
                ...strip,
                fromTrack,
                label: displayName,
                sourceLocation: location,
            }),
        );
        strips.push({
            blend: 'normal',
            key: VIDEO_MAIN_KEY,
            label: 'Main',
            levels: { opacity: mainOpacity },
            main: true,
            mute: false,
            picture: 0,
            solo: false,
        });
        return strips;
    }

    /**
     * The strips of the pictures, for the engine to mute and solo, with the
     * opacity of the screen where a number sets it; undefined without any.
     */
    mixerSpec(mainOpacity: number | undefined): VideoMixerSpec | undefined {
        const strips = this.layers.map(({ strip }) => strip);
        return strips.length > 0 ? { mainOpacity, strips } : undefined;
    }
}
