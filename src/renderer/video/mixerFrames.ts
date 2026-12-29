import type { VideoLevel } from '../../shared/video/videoMix';
import { FrameFeed } from './frameFeed';

/** What the video mixer shows of one frame of the picture. */
interface VideoMixerFrame {
    /** What each level plays at, in its range, by the track's key.
     *  `VIDEO_MAIN_KEY` has the main opacity alone. */
    values: ReadonlyMap<string, Partial<Record<VideoLevel, number>>>;
}

/**
 * Every frame of the picture as the video mixer shows it. A control that a
 * signal or a slider sets reads its value here. While the engine is stopped the
 * picture holds still, and only who starts to listen makes its last frame come.
 */
export const mixerFrames = new FrameFeed<VideoMixerFrame>();
