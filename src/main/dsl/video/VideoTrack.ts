import type { VideoBlend } from '@modular/core';
import type { VideoLevel } from '../../../shared/video/videoMix';
import type { AudioSignal } from './videoBuilderTypes';
import type { VideoGroup } from './VideoGroup';
import type { VideoOutput } from './VideoOutput';

/** Options of a picture's `.track()`: how its track mixes with those under it. */
export type VideoTrackOptions = Partial<
    Record<VideoLevel, number | AudioSignal>
> & { blend?: VideoBlend };

/**
 * A picture or a group with the options it mixes into the video mixer with. It
 * is not a picture itself: a label shows it, and nothing chains on it.
 */
export class VideoTrack {
    constructor(
        readonly source: VideoOutput | VideoGroup,
        readonly options: VideoTrackOptions,
    ) {}
}
