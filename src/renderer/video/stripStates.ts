import type { VideoBlend, VideoMixState } from '@modular/core';
import type {
    VideoLevelSignals,
    VideoSetting,
} from '../../shared/video/videoGraph';
import {
    MAX_PICTURE,
    playedLevel,
    VIDEO_LEVEL_RANGES,
    VIDEO_MAIN_KEY,
    type VideoLevel,
} from '../../shared/video/videoMix';
import type { LevelGlides } from './levelGlides';
import { settingValue } from './SlotBank';

/** What the frame's choices need to know of a pass. */
interface DrawnPass {
    readonly delays: readonly string[];
    /** The tracks whose pictures of this frame it reads by name. */
    readonly reads: readonly string[];
    /** The groups whose mix it reads. */
    readonly groupMixes: readonly number[];
}

/** A track of the live program; `pass` is null when WebGPU rejected it. */
interface DrawnTrack {
    key: string;
    pass: DrawnPass | null;
    /** The number of the finished picture it shows in. */
    picture: number;
    /** The group whose mix it is laid into; absent for one laid into its picture. */
    group?: number;
}

/**
 * The number of the stack that is the mix of `group`, past those of the finished
 * pictures.
 */
export const groupStack = (group: number): number => MAX_PICTURE + 1 + group;

/** How a track mixes on one frame, each level held in its range. */
export interface TrackLook extends Record<
    Exclude<VideoLevel, 'opacity'>,
    number
> {
    blend: VideoBlend;
    /** The stack it is laid into: the number of a finished picture, or that of
     *  its group's mix. */
    stack: number;
    /** Its opacity over the tracks under it, 0 where it is hidden. */
    shown: number;
    /** The opacity of what its name gives, 0 where the track is muted. */
    name: number;
}

/** What a frame does for one track. */
interface TrackStep {
    /** Which track it is. */
    index: number;
    /** The track's picture is drawn. */
    isDrawn: boolean;
    /**
     * What the track's name gives: its picture, or nothing where the track is
     * muted or faded out. Null when nothing the frame draws reads the name.
     */
    name: 'picture' | 'nothing' | null;
}

/** `value` as `level` plays it, or what the level is unset where that is no number. */
const held = (level: VideoLevel, value: number): number =>
    Number.isFinite(value)
        ? playedLevel(level, value)
        : VIDEO_LEVEL_RANGES[level].default;

/**
 * The value that `level` of `key` plays at on this frame, in its range: that of
 * `signal`, read from `slots`, or else the way there to `number`.
 */
function played(
    key: string,
    level: VideoLevel,
    signal: VideoSetting | undefined,
    number: number | undefined,
    slots: Float32Array,
    glides: LevelGlides,
): number {
    if (signal !== undefined) {
        const value = held(level, settingValue(signal, slots));
        return glides.jump(key, level, value);
    }
    const target = held(level, number ?? VIDEO_LEVEL_RANGES[level].default);
    return held(level, glides.glide(key, level, target));
}

const HIDDEN: Omit<TrackLook, 'stack'> = {
    blend: 'normal',
    hue: 0,
    name: 0,
    saturation: 1,
    shown: 0,
    x: 0,
    y: 0,
    zoom: 1,
};

/**
 * How each of `tracks` mixes on this frame. A level that a signal or a slider
 * sets is read from `slots`, the patch's uniform slots, and any other glides to
 * its value in `mix`. A track that `mix` leaves out, or that WebGPU rejected, is
 * hidden and its name gives nothing. The levels of a rejected one still play, for
 * the controls that show them.
 */
export function trackLooks(
    tracks: readonly (DrawnTrack & { signals: VideoLevelSignals })[],
    mix: VideoMixState | null,
    slots: Float32Array,
    glides: LevelGlides,
): TrackLook[] {
    const states = new Map(mix?.strips.map((strip) => [strip.key, strip]));
    return tracks.map(({ group, key, pass, picture, signals }) => {
        const stack = group === undefined ? picture : groupStack(group);
        const state = states.get(key);
        if (state === undefined) return { ...HIDDEN, stack };
        const { blend, levels } = state;
        const shown = state.shown && pass !== null;
        const readable = state.readable && pass !== null;
        const play = (level: VideoLevel) =>
            played(key, level, signals[level], levels[level], slots, glides);
        const opacity = play('opacity');
        return {
            blend,
            hue: play('hue'),
            name: readable ? opacity : 0,
            saturation: play('saturation'),
            shown: shown ? opacity : 0,
            stack,
            x: play('x'),
            y: play('y'),
            zoom: play('zoom'),
        };
    });
}

/**
 * The opacity of the finished screen on this frame, which `signal` sets, or else
 * `mix`. It is 0 without a mix, as every track is then hidden.
 */
export function mainOpacity(
    signal: VideoSetting | undefined,
    mix: VideoMixState | null,
    slots: Float32Array,
    glides: LevelGlides,
): number {
    if (mix === null) return 0;
    const { mainOpacity: number } = mix;
    return played(VIDEO_MAIN_KEY, 'opacity', signal, number, slots, glides);
}

/** What each level of `glides` plays at on this frame, by the track's key. */
export const playedLevels = (
    glides: LevelGlides,
): Map<string, Partial<Record<VideoLevel, number>>> =>
    new Map(
        glides
            .values()
            .map(([key, levels]) => [
                key,
                Object.fromEntries(
                    levels.map(([level, value]) => [level, held(level, value)]),
                ),
            ]),
    );

/**
 * The tracks a frame has something to do for, in the order `drawOrder` gives.
 * `looks` says how each mixes. It draws those that show in one of `picturesUsed`
 * or in the mix of a group, and those whose name gives a picture, where something
 * it draws reads that mix or name: another of these tracks, or one of `readers`.
 * It also draws those that store a frame delay or whose own picture is kept for
 * the next frame, `ownKept`, which a hidden track keeps running, and those whose
 * picture is `wanted` by itself, by key. A name of `namesKept` is read on the next
 * frame, by whatever that draws.
 */
export function tracksToDraw(
    {
        drawOrder,
        namesKept,
        ownKept,
        picturesUsed,
        tracks,
    }: {
        drawOrder: readonly number[];
        namesKept: ReadonlySet<string>;
        ownKept: ReadonlySet<string>;
        picturesUsed: ReadonlySet<number>;
        tracks: readonly DrawnTrack[];
    },
    looks: readonly TrackLook[],
    readers: readonly (DrawnPass | null)[],
    wanted: Pick<ReadonlySet<string>, 'has'> = new Set(),
): TrackStep[] {
    const read = new Set(namesKept);
    const stacksUsed = new Set(picturesUsed);
    const note = ({ groupMixes, reads }: DrawnPass) => {
        reads.forEach((track) => read.add(track));
        groupMixes.forEach((group) => stacksUsed.add(groupStack(group)));
    };
    readers.forEach((pass) => pass && note(pass));
    const steps: TrackStep[] = [];
    // What reads a track on this frame is drawn after it, so going backward
    // meets it first.
    for (const index of drawOrder.toReversed()) {
        const { key, pass } = tracks[index];
        const { name, shown, stack } = looks[index];
        const isRead = read.has(key);
        const givesPicture = isRead && name > 0;
        const isDrawn =
            pass !== null &&
            (givesPicture ||
                (shown > 0 && stacksUsed.has(stack)) ||
                wanted.has(key) ||
                ownKept.has(key) ||
                pass.delays.length > 0);
        if (isDrawn) note(pass);
        if (!isDrawn && !isRead) continue;
        steps.push({
            index,
            isDrawn,
            name: isRead ? (givesPicture ? 'picture' : 'nothing') : null,
        });
    }
    return steps.reverse();
}
