import { useRef } from 'react';
import {
    VIDEO_LEVEL_RANGES,
    type VideoLevel,
} from '../../shared/video/videoMix';
import { knobDragValue, paintKnob } from '../mixer/knobPaint';
import { useVideoLevel, type VideoLevelProps } from '../mixer/useVideoLevel';
import { KnobFace } from './KnobFace';

/** A knob of a video track, with its name under it. The mark above it stands
 *  for the value a track has without the option, where that is the middle. */
export function VideoKnob({
    level,
    ...props
}: VideoLevelProps & { level: VideoLevel }) {
    const faceRef = useRef<SVGSVGElement>(null);
    const { min, max, default: origin } = VIDEO_LEVEL_RANGES[level];
    const range = { max, min, origin };
    const {
        locked,
        peerLocked,
        playing,
        props: controlProps,
    } = useVideoLevel(level, props, {
        follow: (value) => paintKnob(faceRef.current!, range, value),
        pointerValue: (e, press) => knobDragValue(e, press, range),
    });
    return (
        <div
            className={`vu-knob video-knob${locked ? ' vu-knob--locked' : ''}${
                peerLocked ? ' vu-knob--peer-locked' : ''
            }`}
            {...controlProps}
        >
            <KnobFace
                ref={faceRef}
                value={playing}
                ghost={props.ghost}
                range={range}
                detent={origin === (min + max) / 2}
            />
            <span aria-hidden="true">
                {level === 'saturation' ? 'sat' : level}
            </span>
        </div>
    );
}
