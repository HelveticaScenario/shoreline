import type { TraceResult } from '@modular/core';
import { useEffect, useState } from 'react';
import electronAPI from '../../electronAPI';
import { getErrorMessage } from '../../utils/errorUtils';
import { picturePixels } from './picture';
import { traceOptions, type TraceSettings } from './traceSettings';

export interface LiveTrace {
    /** Latest traced result for the current `image` (kept across slider edits to avoid flicker). */
    result: TraceResult | null;
    /** True when `result` was produced from the current `(image, settings)`. */
    isCurrent: boolean;
    tracing: boolean;
    error: string | null;
}

/**
 * Manages the native `TraceSession` for `image` at `(resolution, invert)` and
 * runs live renders whenever `settings` change. Every state slot is keyed by
 * the inputs that produced it so stale sessions, overlays, and errors clear
 * synchronously when inputs change.
 */
export function useTraceSession(
    image: ImageBitmap | null,
    settings: TraceSettings,
): LiveTrace {
    const [session, setSession] = useState<{
        id: number;
        image: ImageBitmap;
        resolution: number;
        invert: boolean;
    } | null>(null);
    const [openError, setOpenError] = useState<{
        image: ImageBitmap;
        resolution: number;
        invert: boolean;
        message: string;
    } | null>(null);
    const [renderError, setRenderError] = useState<{
        sessionId: number;
        settings: TraceSettings;
        message: string;
    } | null>(null);
    const [lastResult, setLastResult] = useState<{
        image: ImageBitmap;
        sessionId: number;
        settings: TraceSettings;
        data: TraceResult;
    } | null>(null);

    const { resolution, invert } = settings;
    useEffect(() => {
        if (!image) return;
        let opened: number | null = null;
        let live = true;
        Promise.resolve()
            .then(() => {
                if (!live) return null;
                const pixels = picturePixels(image, resolution, invert);
                return electronAPI.trace.open(
                    pixels.width,
                    pixels.height,
                    pixels.rgba,
                );
            })
            .then((id) => {
                if (id === null) return;
                opened = id;
                if (live) {
                    setSession({ id, image, invert, resolution });
                } else {
                    void electronAPI.trace.close(id);
                }
            })
            .catch(
                (err) =>
                    live &&
                    setOpenError({
                        image,
                        invert,
                        message: getErrorMessage(err, 'Cannot trace picture'),
                        resolution,
                    }),
            );
        return () => {
            live = false;
            if (opened !== null) void electronAPI.trace.close(opened);
        };
    }, [image, resolution, invert]);

    const activeSessionId =
        session !== null &&
        session.image === image &&
        session.resolution === resolution &&
        session.invert === invert
            ? session.id
            : null;

    // A render started while another runs cancels it, so only the newest
    // request's result is shown.
    useEffect(() => {
        if (activeSessionId === null || image === null) return;
        let live = true;
        electronAPI.trace.render(activeSessionId, traceOptions(settings)).then(
            (rendered) => {
                if (!live || !rendered) return;
                setLastResult({
                    data: rendered,
                    image,
                    sessionId: activeSessionId,
                    settings,
                });
            },
            (err) => {
                if (!live) return;
                setRenderError({
                    message: getErrorMessage(err, 'Tracing failed'),
                    sessionId: activeSessionId,
                    settings,
                });
            },
        );
        return () => {
            live = false;
        };
    }, [activeSessionId, image, settings]);

    const activeOpenError =
        openError !== null &&
        openError.image === image &&
        openError.resolution === resolution &&
        openError.invert === invert
            ? openError.message
            : null;
    const activeRenderError =
        activeSessionId !== null &&
        renderError !== null &&
        renderError.sessionId === activeSessionId &&
        renderError.settings === settings
            ? renderError.message
            : null;
    const error = activeOpenError ?? activeRenderError;
    const result =
        lastResult !== null && lastResult.image === image
            ? lastResult.data
            : null;
    const isCurrent =
        activeSessionId !== null &&
        lastResult !== null &&
        lastResult.sessionId === activeSessionId &&
        lastResult.settings === settings;
    const tracing = image !== null && error === null && !isCurrent;

    return { error, isCurrent, result, tracing };
}
