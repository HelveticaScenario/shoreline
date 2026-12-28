import { useEffect, useRef, useState } from 'react';
import type { VideoShaderUpdate } from '../../../shared/video/videoGraph';
import electronAPI from '../../electronAPI';
import { performanceOutput } from '../../video/PerformanceOutput';
import { openLiveSource } from '../../video/liveSources';
import { publishPreviewFrame } from '../../video/previewFrames';
import { VideoRenderer } from '../../video/VideoRenderer';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The patch's video, drawn once and shown behind the code. With no
 * performance window the picture fills the whole editor area. With one open,
 * the picture has that window's resolution and aspect ratio and is fitted
 * inside the area, and each frame is copied into that window, so the
 * performer sees exactly what the audience sees. While a picture shows, each
 * line of code gets a backing of `codeBackdropOpacity` (0 to 1) so the code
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
        let pushed = false;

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
            const update = latest;
            if (update === null) return;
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
                    // A lost GPU device takes the renderer with it; a new
                    // one starts over from the latest shader.
                    made.setLostSink(() => {
                        if (created !== made) return;
                        made.dispose();
                        created = null;
                        setRenderer(null);
                        setShown(false);
                        apply();
                    });
                    made.setCvSink((values, updateId) => {
                        void electronAPI.video
                            .sendCvValues(values, updateId)
                            .catch(() => undefined);
                    });
                    made.setPreviewSink(publishPreviewFrame);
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
            apply();
        });
        const stopUniform = electronAPI.video.onUniform((updates) => {
            for (const { moduleId, value } of updates) {
                controls.set(moduleId, value);
                created?.setControl(moduleId, value);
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
