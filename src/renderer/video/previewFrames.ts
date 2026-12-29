import type { VideoPreviewFrame } from '../../shared/video/videoGraph';
import { FrameFeed } from './frameFeed';

/** The preview frames the video renderer draws, for the editor's preview panels. */
export const previewFrames = new FrameFeed<VideoPreviewFrame>();
