import { useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../../utils/errorUtils';
import type { ClipSettings } from './clip';
import { loadVideo, unloadVideo } from './picture';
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

/** Loads its own video copy, traces the clip, and always unloads the video. */
async function traceClipCopy(
    path: string,
    clip: ClipSettings,
    settings: TraceSettings,
    onProgress: (done: number, total: number) => void,
    stale: () => boolean,
): Promise<TracedClip | null> {
    const video = await loadVideo(path);
    try {
        if (stale()) return null;
        return await traceClip(video, clip, settings, onProgress, stale);
    } finally {
        unloadVideo(video);
    }
}

/**
 * Traces every frame of a clip of the video at `path` on request. The batch
 * reads its own copy of the video, so scrubbing the shown frame never moves
 * it. A finished clip lapses (and any running batch cancels) as soon as
 * `settings` or `clip` change.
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
    // Generation counter: every run gets its own id so a new run or cancel
    // cleanly supersedes any earlier in-flight batch.
    const runIdRef = useRef(0);

    // Cancel any running batch when controls change or the dialog closes.
    useEffect(
        () => () => {
            runIdRef.current++;
            setProgress(null);
            setError(null);
        },
        [path, settings, clip.fps, clip.start, clip.end],
    );

    const cancel = () => {
        runIdRef.current++;
        setProgress(null);
    };

    const run = () => {
        const id = ++runIdRef.current;
        const stale = () => runIdRef.current !== id;
        setError(null);
        setProgress({ done: 0, total: 0 });
        traceClipCopy(
            path,
            clip,
            settings,
            (frames, total) => {
                if (!stale()) setProgress({ done: frames, total });
            },
            stale,
        ).then(
            (traced) => {
                if (stale()) return;
                setProgress(null);
                if (traced) setDone({ clip, settings, traced });
            },
            (err) => {
                if (stale()) return;
                setProgress(null);
                setError(getErrorMessage(err, 'Tracing the video failed'));
            },
        );
    };

    return {
        cancel,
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
