import { useRef } from 'react';
import { VIDEO_LEVEL_RANGES } from '../../shared/video/videoMix';
import { useVideoLevel, type VideoLevelProps } from '../mixer/useVideoLevel';

const { min, max } = VIDEO_LEVEL_RANGES.opacity;

/** The properties that place a mark at `opacity` on the scale. */
const markAt = (opacity: number) =>
    ({
        '--level': Math.min(max, Math.max(min, opacity)),
    }) as React.CSSProperties;

/**
 * The opacity fader of a video track, or of Main. A press takes the fader to
 * the pointer, and the drag fades the picture as it writes the code. With
 * Ctrl/Cmd it changes the code alone, whose value then shows as a faded ghost.
 */
export function OpacityFader(props: VideoLevelProps) {
    const { value, ghost } = props;
    const scaleRef = useRef<HTMLDivElement>(null);
    const {
        locked,
        peerLocked,
        props: controlProps,
    } = useVideoLevel('opacity', props, {
        follow: (opacity) =>
            scaleRef.current!.style.setProperty('--level', `${opacity}`),
        pointerValue: (e) => {
            const { bottom, height } =
                scaleRef.current!.getBoundingClientRect();
            return (
                min + ((bottom - e.clientY) / Math.max(1, height)) * (max - min)
            );
        },
        setsOnPress: true,
    });
    return (
        <div
            className={`opacity-fader${locked ? ' opacity-fader--locked' : ''}${
                peerLocked ? ' opacity-fader--peer-locked' : ''
            }`}
            aria-orientation="vertical"
            {...controlProps}
        >
            <div
                ref={scaleRef}
                className="opacity-fader-scale"
                style={value === undefined ? undefined : markAt(value)}
            >
                <div className="opacity-fader-track" />
                {ghost !== undefined && (
                    <div
                        className="opacity-fader-thumb opacity-fader-thumb--ghost"
                        style={markAt(ghost)}
                    />
                )}
                <div className="opacity-fader-thumb" />
                {['1', '.5', '0'].map((mark) => (
                    <span
                        key={mark}
                        className="opacity-fader-mark"
                        style={markAt(Number(mark))}
                        aria-hidden="true"
                    >
                        {mark}
                    </span>
                ))}
            </div>
        </div>
    );
}
