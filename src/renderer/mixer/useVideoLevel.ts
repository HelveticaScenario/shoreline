import { type CSSProperties, useEffectEvent, useLayoutEffect } from 'react';
import {
    playedLevel,
    VIDEO_LEVEL_RANGES,
    type VideoLevel,
} from '../../shared/video/videoMix';
import { mixerFrames } from '../video/mixerFrames';
import type { MixerController } from './MixerController';
import {
    type ControlGestureTarget,
    useControlGesture,
} from './useControlGesture';
import { useControlLock } from './useControlLock';

const NAMES: Readonly<Record<VideoLevel, string>> = {
    hue: 'Hue',
    opacity: 'Opacity',
    saturation: 'Saturation',
    x: 'X',
    y: 'Y',
    zoom: 'Zoom',
};

/** What the fader and the knobs of a video strip take. */
export interface VideoLevelProps {
    mixer: MixerController;
    /** The track the control belongs to, or `VIDEO_MAIN_KEY`. */
    trackKey: string;
    /** The track's name as its strip shows it. */
    label: string;
    /** What a number in the code sets; undefined when a signal or a slider
     *  sets it. It can lie past the range of the level. */
    value: number | undefined;
    /** The code's value while it differs from the picture's. */
    ghost: number | undefined;
}

/**
 * A fader or knob over `level` of a video track. `props` belong on the element
 * that shows it. One that a signal or a slider sets is `locked`: it takes no
 * input, and `follow` is called with what it plays at on every frame of the
 * picture. Any other plays at `playing`. What `follow` paints outlives an unlock, so remount the control then.
 */
export function useVideoLevel(
    level: VideoLevel,
    { mixer, trackKey, label, value, ghost }: VideoLevelProps,
    {
        follow,
        ...pointer
    }: Pick<ControlGestureTarget, 'pointerValue' | 'setsOnPress'> & {
        follow: (value: number) => void;
    },
) {
    const { min, max, default: initial } = VIDEO_LEVEL_RANGES[level];
    const name = NAMES[level];
    const peer = useControlLock(mixer, trackKey, level);
    const locked = value === undefined;
    const playing = locked ? initial : playedLevel(level, value);
    const gesture = useControlGesture({
        ...pointer,
        change: (next, codeOnly) =>
            mixer.video.change(trackKey, level, next, codeOnly),
        commit: (next, codeOnly) =>
            mixer.video.commit(trackKey, level, next, codeOnly),
        control: level,
        ghost,
        label: `${label}: ${name}`,
        locked,
        mixer,
        peerLocked: peer !== null,
        reset: () => mixer.video.reset(trackKey, level),
        revert: () => mixer.video.revert(trackKey, level),
        scale: { max, min, page: (max - min) / 10, step: 0.01 },
        trackKey,
        value: playing,
    });

    const onFrame = useEffectEvent(follow);
    // A layout effect ends as the control leaves the page, so no frame comes
    // to one that is gone.
    useLayoutEffect(() => {
        if (!locked) {
            return;
        }
        return mixerFrames.subscribe(({ values }) => {
            const followed = values.get(trackKey)?.[level];
            if (followed !== undefined) {
                onFrame(followed);
            }
        });
    }, [locked, trackKey, level]);

    let title = `${name} ${value} (drag; ⌃/⌘ drag: edit code only; right-click: reset; ⌃/⌘ right-click: revert)`;
    if (peer) {
        title = `${name} — being controlled by ${peer.name}`;
    } else if (locked) {
        title = `${name} (set by a signal or slider)`;
    }
    const style = peer
        ? ({ '--lock-color': peer.color } as CSSProperties)
        : undefined;
    return {
        locked,
        peerLocked: peer !== null,
        playing,
        props: { ...gesture, style, title },
    };
}
