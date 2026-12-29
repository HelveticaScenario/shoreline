import { noFileSoundMessage } from '@shoreline/lang';
import { VideoOutput } from './VideoOutput';

/**
 * What the name of a track that is a picture reads: the track's picture on this
 * frame, after its options and its mute. It is a picture and nothing more, so a
 * video file's sound and position are read from the file.
 */
export class VideoTrackTap extends VideoOutput {
    get audio(): never {
        throw new Error(noFileSoundMessage('audio'));
    }

    get _playhead(): never {
        throw new Error(noFileSoundMessage('_playhead'));
    }
}
