import { CLIP_FRAME_RATES, clipFrameTimes, type ClipSettings } from './clip';
import { Choice, Group, Slider } from './TraceControls';
import type { ClipTrace } from './useClipTrace';

interface Props {
    duration: number;
    /** Seconds into the video the frame being tuned shows. */
    time: number;
    onTime: (seconds: number) => void;
    clip: ClipSettings;
    onClip: (change: Partial<ClipSettings>) => void;
    trace: ClipTrace;
}

const seconds = (value: number) => `${value.toFixed(2)} s`;

/** A video's controls: the frame being tuned, and the clip traced. */
export function ClipControls({
    duration,
    time,
    onTime,
    clip,
    onClip,
    trace,
}: Props) {
    const frames = clipFrameTimes(clip).length;
    const step = 1 / clip.fps;
    return (
        <Group title="Video">
            <Slider
                label="Tune on"
                value={time}
                min={0}
                max={duration}
                step={step}
                format={seconds}
                onChange={onTime}
            />
            <Choice
                label="Frame rate"
                value={clip.fps}
                options={CLIP_FRAME_RATES.map((fps) => ({
                    label: `${fps} fps`,
                    value: fps,
                }))}
                onChange={(fps) => onClip({ fps })}
            />
            <Slider
                label="Start"
                value={clip.start}
                min={0}
                max={duration}
                step={step}
                format={seconds}
                onChange={(start) =>
                    onClip({ end: Math.max(clip.end, start), start })
                }
            />
            <Slider
                label="End"
                value={clip.end}
                min={0}
                max={duration}
                step={step}
                format={seconds}
                onChange={(end) =>
                    onClip({ end, start: Math.min(clip.start, end) })
                }
            />
            <div className="trace-clip-action">
                {trace.progress ? (
                    <>
                        <progress
                            max={trace.progress.total || 1}
                            value={trace.progress.done}
                            aria-label="Frames traced"
                        />
                        <button
                            type="button"
                            className="trace-btn"
                            onClick={trace.cancel}
                        >
                            Cancel
                        </button>
                    </>
                ) : (
                    <button
                        type="button"
                        className="trace-btn"
                        onClick={trace.run}
                    >
                        Trace {frames} {frames === 1 ? 'frame' : 'frames'}
                    </button>
                )}
            </div>
        </Group>
    );
}
