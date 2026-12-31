import type { VideoMixState } from '@modular/core';
import { useEffect, useRef, useState } from 'react';
import type { VideoShaderUpdate } from '../../../shared/video/videoGraph';
import electronAPI from '../../electronAPI';
import {
    performanceOutput,
    type OutputSize,
} from '../../video/PerformanceOutput';
import { openLiveSource } from '../../video/liveSources';
import { previewFrames } from '../../video/previewFrames';
import { VideoRenderer } from '../../video/VideoRenderer';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const isSameSize = (a: OutputSize | null, b: OutputSize | null) =>
    a?.width === b?.width && a?.height === b?.height;

/**
 * The patch's video, drawn once and shown behind the code. With no
 * performance window the picture fills the whole editor area. With one open,
 * the picture has that window's resolution and aspect ratio and is fitted
 * inside the area, and each frame is copied into that window, so the
 * performer sees exactly what the audience sees. While a picture shows, each
 * line of code, scope and panel gets a backing of `codeBackdropOpacity` (0 to 1) so the code
 * stays readable, and the rest of the picture is left as drawn. With the
 * performance window open the picture is drawn at `performanceScale` of its
 * pixels, from 0.1 to 1.
 */
export function VideoBackdrop({
    codeBackdropOpacity,
    performanceScale,
}: {
    codeBackdropOpacity: number;
    performanceScale: number;
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [renderer, setRenderer] = useState<VideoRenderer | null>(null);
    /** Whether the live shader draws a picture. */
    const [shown, setShown] = useState(false);
    /** Whether the latest patch has any video shader (picture, previews, CV or playheads). */
    const [active, setActive] = useState(false);
    const [errors, setErrors] = useState<readonly string[]>([]);
    const [open, setOpen] = useState(performanceOutput.isOpen);
    const [size, setSize] = useState(performanceOutput.size);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas === null) return;
        const abort = new AbortController();
        let created: VideoRenderer | null = null;
        let creating = false;
        let latest: VideoShaderUpdate | null = null;
        /** Control values received since `latest`, which it does not carry. */
        const controls = new Map<string, number>();
        /** How the tracks mix since `latest`, by patch update. */
        const mixes = new Map<number, VideoMixState>();
        let pushed = false;
        /**
         * The size of the performance window when the GPU ran out of memory,
         * undefined unless the latest shader waits for another.
         */
        let tooLarge: OutputSize | null | undefined;

        const addError = (message: string) =>
            setErrors((shownErrors) =>
                shownErrors.includes(message)
                    ? shownErrors
                    : [...shownErrors, message],
            );

        // The renderer is made when the first shader arrives, so a window
        // that never runs video never opens a GPU device.
        const apply = () => {
            if (abort.signal.aborted) return;
            if (latest === null) return;
            const update: VideoShaderUpdate = {
                ...latest,
                mix: mixes.get(latest.updateId) ?? latest.mix,
            };
            tooLarge = undefined;
            setActive(update.shader !== null);
            if (created !== null) {
                created.setShader(update).then(
                    (built) => {
                        if (built.current) setErrors(built.errors);
                    },
                    (e: unknown) => addError(errorText(e)),
                );
                for (const [moduleId, value] of controls) {
                    created.setControl(moduleId, value);
                }
                return;
            }
            if (update.shader === null || creating) return;
            creating = true;
            VideoRenderer.create(canvas, abort.signal, openLiveSource).then(
                (made) => {
                    creating = false;
                    created = made;
                    made.setPullSource((restart) =>
                        electronAPI.video.pull(restart),
                    );
                    made.setErrorSink(addError);
                    made.setLiveSink(setShown);
                    const discard = () => {
                        made.dispose();
                        created = null;
                        setRenderer(null);
                        setShown(false);
                    };
                    // A lost GPU device takes the renderer with it; a new
                    // one starts over from the latest shader.
                    made.setLostSink(() => {
                        if (created !== made) return;
                        discard();
                        apply();
                    });
                    // The same picture would run out of memory again, so it
                    // stays off, in the performance window too, until the
                    // shader or the size changes.
                    made.setOutOfMemorySink((isSuperseded) => {
                        discard();
                        if (isSuperseded) {
                            apply();
                            return;
                        }
                        tooLarge = performanceOutput.size;
                        performanceOutput.clear();
                    });
                    made.setCvSink((values, updateId) => {
                        void electronAPI.video
                            .sendCvValues(values, updateId)
                            .catch(() => undefined);
                    });
                    made.setPreviewSink(previewFrames.publish);
                    setRenderer(made);
                    apply();
                },
                (e: unknown) => {
                    creating = false;
                    if (!abort.signal.aborted) addError(errorText(e));
                },
            );
        };

        const stopShader = electronAPI.video.onShader((update) => {
            pushed = true;
            latest = update;
            controls.clear();
            mixes.clear();
            apply();
        });
        const stopUniform = electronAPI.video.onUniform((updates) => {
            for (const { moduleId, value } of updates) {
                controls.set(moduleId, value);
                created?.setControl(moduleId, value);
            }
        });
        const stopMix = electronAPI.video.onMix((update) => {
            for (const mix of update.mixes) mixes.set(mix.updateId, mix);
            created?.setMix(update);
        });
        const stopSize = performanceOutput.subscribe(() => {
            if (
                tooLarge !== undefined &&
                !isSameSize(tooLarge, performanceOutput.size)
            ) {
                apply();
            }
        });
        void electronAPI.video.getShader().then((update) => {
            if (pushed) return;
            latest = update;
            apply();
        });
        return () => {
            abort.abort();
            stopShader();
            stopUniform();
            stopMix();
            stopSize();
            created?.dispose();
        };
    }, []);

    useEffect(
        () =>
            performanceOutput.subscribe(() => {
                setOpen(performanceOutput.isOpen);
                setSize(performanceOutput.size);
            }),
        [],
    );

    useEffect(() => {
        void electronAPI.performanceWindow.setOpen(open);
    }, [open]);

    useEffect(() => {
        performanceOutput.setScale(performanceScale);
    }, [performanceScale]);

    // The panel backs each line of code while a picture shows.
    useEffect(() => {
        const panel = canvasRef.current?.parentElement;
        panel?.classList.toggle('has-video-backdrop', shown);
        return () => panel?.classList.remove('has-video-backdrop');
    }, [shown]);

    useEffect(() => {
        const panel = canvasRef.current?.parentElement;
        panel?.style.setProperty(
            '--code-backdrop-opacity',
            String(codeBackdropOpacity),
        );
    }, [codeBackdropOpacity]);

    useEffect(() => {
        renderer?.setFixedSize(size);
        renderer?.setFrameSink(
            open ? (canvas) => performanceOutput.show(canvas) : null,
        );
    }, [renderer, open, size]);

    return (
        <>
            <canvas
                ref={canvasRef}
                className="video-backdrop"
                style={{
                    objectFit: size === null ? 'fill' : 'contain',
                    visibility: shown ? 'visible' : 'hidden',
                }}
            />
            {(shown || active) && errors.length > 0 && (
                <pre className="video-backdrop-error">{errors.join('\n')}</pre>
            )}
        </>
    );
}
