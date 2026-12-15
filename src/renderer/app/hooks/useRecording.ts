import { useEffect, useRef, useState } from 'react';
import type { SavedRecordingNotice } from '../../components/RecordingNotice';
import electronAPI from '../../electronAPI';
import { getErrorMessage } from '../../utils/errorUtils';
import { performanceOutput } from '../../video/PerformanceOutput';
import { VideoRecorder } from '../../video/VideoRecorder';

export type RecordingMode = 'audio' | 'video';

/** Format an elapsed duration in seconds as `MM:SS` or `H:MM:SS`. */
export function formatElapsedTime(totalSeconds: number): string {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const seconds = clamped % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return hours > 0
        ? `${hours}:${pad(minutes)}:${pad(seconds)}`
        : `${pad(minutes)}:${pad(seconds)}`;
}

interface UseRecordingOptions {
    recordingDirectory?: string;
    patchName?: string | null;
    onDirectoryChosen: (directory: string) => void;
    onError: (message: string) => void;
}

interface RecordingRuntimeState {
    mode: RecordingMode | null;
    busy: boolean;
    startGen: number;
    videoRecorder: VideoRecorder | null;
    stopPromise: Promise<void> | null;
}

async function openAndStartVideoRecorder(params: {
    directory: string;
    patchName?: string | null;
    onError: (err: Error) => void;
}): Promise<VideoRecorder> {
    await performanceOutput.ensureOpen();
    performanceOutput.setLocked(true);
    try {
        return await VideoRecorder.start({
            directory: params.directory,
            io: {
                ...electronAPI.recording,
                getSampleRate: electronAPI.synthesizer.getSampleRate,
            },
            onError: params.onError,
            patchName: params.patchName,
            source: performanceOutput,
        });
    } catch (err) {
        performanceOutput.setLocked(false);
        throw err;
    }
}

async function stopActiveSession(
    activeMode: RecordingMode,
    recorder: VideoRecorder | null,
): Promise<SavedRecordingNotice | null> {
    if (activeMode === 'audio') {
        const result = await electronAPI.recording.stopAudio();
        return result
            ? {
                  droppedFrames: result.droppedFrames,
                  mode: 'audio',
                  path: result.path,
              }
            : null;
    }

    try {
        if (recorder) {
            const finished = await recorder.stop();
            return {
                droppedFrames: finished.droppedAudioFrames,
                mode: 'video',
                path: finished.path,
            };
        }
        await electronAPI.recording.stopAudioStream().catch(() => undefined);
        return null;
    } finally {
        performanceOutput.setLocked(false);
    }
}

async function abortCancelledStart(
    nextMode: RecordingMode,
    recorder: VideoRecorder | null,
): Promise<void> {
    if (nextMode === 'audio') {
        await electronAPI.recording.stopAudio().catch(() => undefined);
    } else {
        if (recorder) {
            await recorder.abort().catch(() => undefined);
        }
        performanceOutput.setLocked(false);
    }
}

/**
 * Coordinates stereo WAV audio recording and Performance-window video(+audio)
 * recording, one mode at a time, with elapsed timer, folder prompting, and
 * Performance window locking while recording video.
 */
export function useRecording({
    recordingDirectory,
    patchName,
    onDirectoryChosen,
    onError,
}: UseRecordingOptions) {
    const [mode, setMode] = useState<RecordingMode | null>(null);
    const [busy, setBusy] = useState(false);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [savedNotice, setSavedNotice] = useState<SavedRecordingNotice | null>(
        null,
    );

    const runtimeRef = useRef<RecordingRuntimeState>({
        busy: false,
        mode: null,
        startGen: 0,
        stopPromise: null,
        videoRecorder: null,
    });

    useEffect(() => {
        if (mode === null) {
            return;
        }
        const startedAt = Date.now();
        const timer = setInterval(() => {
            setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
        }, 250);
        return () => clearInterval(timer);
    }, [mode]);

    const clearSessionState = () => {
        runtimeRef.current.mode = null;
        setMode(null);
        setElapsedSeconds(0);
    };

    const stop = async (): Promise<void> => {
        const rt = runtimeRef.current;
        rt.startGen++;
        if (rt.stopPromise) {
            return rt.stopPromise;
        }
        const activeMode = rt.mode;
        if (activeMode === null) return;

        const recorder = rt.videoRecorder;
        rt.videoRecorder = null;
        rt.busy = true;
        setBusy(true);

        const task = stopActiveSession(activeMode, recorder)
            .then((notice) => {
                clearSessionState();
                if (notice) {
                    setSavedNotice(notice);
                }
            })
            .catch((err) => {
                clearSessionState();
                performanceOutput.setLocked(false);
                onError(
                    `Failed to save recording: ${getErrorMessage(err, 'Unknown error')}`,
                );
            })
            .then(() => {
                rt.busy = false;
                rt.stopPromise = null;
                setBusy(false);
            });

        rt.stopPromise = task;
        return task;
    };

    const handleVideoRuntimeError = (err: Error) => {
        const rt = runtimeRef.current;
        const recorder = rt.videoRecorder;
        rt.videoRecorder = null;
        clearSessionState();
        performanceOutput.setLocked(false);
        void Promise.resolve(recorder ? recorder.abort() : undefined)
            .catch(() => undefined)
            .then(() => {
                onError(
                    `Video recording failed: ${getErrorMessage(err, 'Unknown error')}`,
                );
            });
    };

    const start = async (nextMode: RecordingMode): Promise<void> => {
        const rt = runtimeRef.current;
        if (rt.mode !== null || rt.busy) return;
        const gen = ++rt.startGen;
        rt.busy = true;
        setBusy(true);
        setSavedNotice(null);

        const run = async () => {
            let directory = recordingDirectory;
            if (!directory) {
                const chosen = await electronAPI.recording.chooseDirectory();
                if (!chosen || rt.startGen !== gen) return;
                directory = chosen;
                onDirectoryChosen(chosen);
            }

            let recorder: VideoRecorder | null = null;
            if (nextMode === 'audio') {
                await electronAPI.recording.startAudio(directory, patchName);
            } else {
                recorder = await openAndStartVideoRecorder({
                    directory,
                    onError: handleVideoRuntimeError,
                    patchName,
                });
            }

            if (rt.startGen !== gen) {
                await abortCancelledStart(nextMode, recorder);
                return;
            }

            rt.videoRecorder = recorder;
            rt.mode = nextMode;
            setMode(nextMode);
            setElapsedSeconds(0);
        };

        await run()
            .catch((err) => {
                onError(
                    `Could not start ${nextMode} recording: ${getErrorMessage(err, 'Unknown error')}`,
                );
            })
            .then(() => {
                rt.busy = false;
                setBusy(false);
            });
    };

    /**
     * Called when an audio device reset stopped the engine's active recording.
     * For WAV mode, Rust already finalized the file; for video mode, finalize
     * the captured video frames and unlock the Performance window.
     */
    const markStoppedExternally = () => {
        const rt = runtimeRef.current;
        rt.startGen++;
        if (rt.mode === 'video') {
            void stop();
        } else if (rt.mode === 'audio') {
            clearSessionState();
        }
    };

    const toggle = () => {
        if (runtimeRef.current.mode !== null) {
            void stop();
        } else {
            void start('audio');
        }
    };

    return {
        dismissNotice: () => setSavedNotice(null),
        elapsedSeconds,
        isBusy: busy,
        markStopped: markStoppedExternally,
        mode,
        savedNotice,
        startAudio: () => void start('audio'),
        startVideo: () => void start('video'),
        stop,
        toggle,
    };
}
