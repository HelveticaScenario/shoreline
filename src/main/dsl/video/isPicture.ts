import { VideoGroup } from './VideoGroup';
import { VideoOutput } from './VideoOutput';
import { VideoTrack } from './VideoTrack';

/** Whether a label can show `value` as a video track. */
export const isPicture = (
    value: unknown,
): value is VideoOutput | VideoTrack | VideoGroup =>
    value instanceof VideoOutput ||
    value instanceof VideoTrack ||
    value instanceof VideoGroup;
