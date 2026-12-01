import { useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../../utils/errorUtils';
import type { ClipSettings } from './clip';
import { loadVideo } from './picture';
import { traceClip, type TracedClip } from './traceClip';
import type { TraceSettings } from './traceSettings';

export interface ClipTrace {
    /** The traced clip, while the settings and clip still match it. */
    traced: TracedClip | null;
    /** Frames traced and the total, while a batch runs. */
    progress: { done: number; total: number } | null;
    error: string | null;
    run: () => void;
    cancel: () => void;
}

/**
 * Traces every frame of a clip of the video at `path` on request. The batch
 * reads its own copy of the video, so scrubbing the shown frame never moves
 * it. A finished clip lapses as soon as `settings` or `clip` change.
 */
export function useClipTrace(
    path: string,
    settings: TraceSettings,
    clip: ClipSettings,
): ClipTrace {
    const [done, setDone] = useState<{
        traced: TracedClip;
        settings: TraceSettings;
        clip: ClipSettings;
    } | null>(null);
    const [progress, setProgress] = useState<ClipTrace['progress']>(null);
    const [error, setError] = useState<string | null>(null);
    const cancelled = useRef(false);

    // Closing the tool stops a batch between frames.
    useEffect(
        () => () => {
            cancelled.current = true;
        },
        [],
    );

    const run = () => {
        cancelled.current = false;
        setError(null);
        setProgress({ done: 0, total: 0 });
        const batch = async () => {
            const video = await loadVideo(path);
            const unload = () => {
                video.removeAttribute('src');
                video.load();
            };
            return traceClip(
                video,
                clip,
                settings,
                (frames, total) => setProgress({ done: frames, total }),
                () => cancelled.current,
            ).then(
                (traced) => {
                    unload();
                    return traced;
                },
                (err: unknown) => {
                    unload();
                    throw err;
                },
            );
        };
        batch().then(
            (traced) => {
                setProgress(null);
                if (traced) setDone({ clip, settings, traced });
            },
            (err) => {
                setProgress(null);
                setError(getErrorMessage(err, 'Tracing the video failed'));
            },
        );
    };

    return {
        cancel: () => {
            cancelled.current = true;
        },
        error,
        progress,
        run,
        traced:
            done &&
            done.settings === settings &&
            done.clip.fps === clip.fps &&
            done.clip.start === clip.start &&
            done.clip.end === clip.end
                ? done.traced
                : null,
    };
}
