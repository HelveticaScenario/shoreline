import { Eye, EyeOff } from 'lucide-react';
import type { VideoLevel, VideoStripDef } from '../../shared/video/videoMix';
import type { MixerController } from '../mixer/MixerController';
import type { MixerGhost } from '../mixer/mixerStore';
import { BlendMenu } from './BlendMenu';
import { controlTooltip, jumpHandlers } from './controlPanel/controlChrome';
import { GroupFoldButton, type StripFold } from './GroupedStrips';
import { OpacityFader } from './OpacityFader';
import { StripPicture } from './StripPicture';
import { StripStateButton } from './StripStateButton';
import { VideoKnob } from './VideoKnob';

/** The levels that have a knob, in the order of the knobs. */
const KNOBS = [
    'x',
    'y',
    'zoom',
    'hue',
    'saturation',
] as const satisfies readonly VideoLevel[];

interface VideoStripProps {
    mixer: MixerController;
    strip: VideoStripDef;
    /** Code-side values diverging from what plays for this track. */
    ghost: MixerGhost | undefined;
    /** True when mutes and solos hide this track. */
    suppressed: boolean;
    /** Set on a group's strip alone. */
    fold?: StripFold;
    /** Ctrl/Cmd-click on the strip's name: move the cursor to its label. */
    onJump: (key: string) => void;
}

/** One video track in the video mixer, or its Main. */
export function VideoStrip({
    mixer,
    strip,
    ghost,
    suppressed,
    fold,
    onJump,
}: VideoStripProps) {
    const { key, label, levels, main } = strip;
    return (
        <div
            className={`vu-meter video-strip${suppressed ? ' vu-meter--suppressed' : ''}${
                main ? ' vu-meter--main' : ''
            }`}
            data-video-key={key}
        >
            {main ? (
                <div className="vu-meter-header" title="The finished screen">
                    <span className="vu-meter-label">{label}</span>
                </div>
            ) : (
                <TrackHeader strip={strip} fold={fold} onJump={onJump} />
            )}
            <div className="video-strip-body">
                {!main && (
                    <TrackControls mixer={mixer} strip={strip} ghost={ghost} />
                )}
                <OpacityFader
                    // Remounted when its lock changes, which drops the level the
                    // frames of the picture left on it.
                    key={`${levels.opacity === undefined}`}
                    mixer={mixer}
                    trackKey={key}
                    label={label}
                    value={levels.opacity}
                    ghost={ghost?.opacity}
                />
            </div>
        </div>
    );
}

/** A track's name, and the number its own label gives its picture. */
function TrackHeader({
    strip: { key, label, group, picture },
    fold,
    onJump,
}: Pick<VideoStripProps, 'strip' | 'fold' | 'onJump'>) {
    const numbered = group === undefined && picture > 0;
    const place = numbered ? `picture ${picture}` : 'screen';
    return (
        <div
            className="vu-meter-header"
            {...jumpHandlers(key, onJump)}
            title={controlTooltip(
                `${key} (${group ? `group ${group}` : place})`,
            )}
        >
            {fold && <GroupFoldButton {...fold} />}
            <span className="vu-meter-label">{label}</span>
            {numbered && (
                <span className="video-strip-picture">${picture}</span>
            )}
        </div>
    );
}

/** What a track has and Main does not. */
function TrackControls({
    mixer,
    strip: { key, label, mute, solo, blend, levels },
    ghost,
}: Pick<VideoStripProps, 'mixer' | 'strip' | 'ghost'>) {
    const MuteIcon = mute ? EyeOff : Eye;
    return (
        <div className="video-strip-controls">
            <StripPicture trackKey={key} />
            <div className="video-knobs">
                {KNOBS.map((level) => (
                    <VideoKnob
                        // As the fader, remounted when its lock changes.
                        key={`${level}:${levels[level] === undefined}`}
                        mixer={mixer}
                        trackKey={key}
                        label={label}
                        level={level}
                        value={levels[level]}
                        ghost={ghost?.[level]}
                    />
                ))}
            </div>
            <BlendMenu
                mixer={mixer}
                trackKey={key}
                label={label}
                blend={blend}
                ghost={ghost?.blend}
            />
            <div className="video-strip-buttons">
                <StripStateButton
                    mixer={mixer}
                    trackKey={key}
                    label={label}
                    prop="mute"
                    pressed={mute}
                    codePressed={ghost?.mute ?? mute}
                >
                    <MuteIcon size={12} aria-hidden />
                </StripStateButton>
                <StripStateButton
                    mixer={mixer}
                    trackKey={key}
                    label={label}
                    prop="solo"
                    pressed={solo}
                    codePressed={ghost?.solo ?? solo}
                >
                    S
                </StripStateButton>
            </div>
        </div>
    );
}
