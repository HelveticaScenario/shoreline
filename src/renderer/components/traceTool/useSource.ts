import { useEffect, useState } from 'react';
import { assetKind } from '../../../shared/assetFiles';
import { getErrorMessage } from '../../utils/errorUtils';
import { loadImage, loadVideo, unloadVideo, videoFrame } from './picture';

/** What the tool traces: a picture, or one frame of a video. */
export interface Source {
    /** The picture, or the video's frame at `time`. */
    still: ImageBitmap | null;
    /** The video's length in seconds; null for a picture. */
    duration: number | null;
    /** Seconds into the video the still shows. */
    time: number;
    setTime: (seconds: number) => void;
    error: string | null;
}

/** Loads the workspace picture or video at `path` for tracing. */
export function useSource(path: string): Source {
    const isVideo = assetKind(path) === 'video';
    const [video, setVideo] = useState<HTMLVideoElement | null>(null);
    const [still, setStill] = useState<ImageBitmap | null>(null);
    const [time, setTime] = useState(0);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        const fail = (err: unknown) =>
            live && setError(getErrorMessage(err, `Cannot open ${path}`));
        if (isVideo) {
            loadVideo(path).then((v) => {
                if (live) setVideo(v);
                else unloadVideo(v);
            }, fail);
        } else {
            loadImage(path).then((bitmap) => {
                if (live) setStill(bitmap);
                else bitmap.close();
            }, fail);
        }
        return () => {
            live = false;
        };
    }, [path, isVideo]);

    useEffect(() => {
        if (!video) return;
        const controller = new AbortController();
        videoFrame(video, time, controller.signal).then(
            (bitmap) => {
                if (!controller.signal.aborted) {
                    setStill(bitmap);
                    setError(null);
                } else {
                    bitmap.close();
                }
            },
            (err) => {
                if (!controller.signal.aborted) {
                    setError(getErrorMessage(err, 'Cannot read the video'));
                }
            },
        );
        return () => {
            controller.abort();
        };
    }, [video, time]);

    useEffect(() => () => still?.close(), [still]);

    useEffect(
        () => () => {
            if (video) unloadVideo(video);
        },
        [video],
    );

    return {
        duration: video ? video.duration : null,
        error,
        setTime,
        still,
        time,
    };
}
