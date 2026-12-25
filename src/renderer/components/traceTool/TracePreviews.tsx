import type { TraceResult } from '@modular/core';
import { useEffect, useRef, useState } from 'react';
import { tokens } from '../../design';
import { drawTrace, playFrames, prepareCanvas } from './drawPreview';
import type { TracedClip } from './traceClip';

const OVERLAY_COLOUR = tokens.color.viz.traceOverlay;
const BEAM_COLOUR = tokens.color.viz.traceBeam;

interface Props {
    image: ImageBitmap | null;
    result: TraceResult | null;
    traced: TracedClip | null;
}

/**
 * The picture with its traced drawing laid over it, beside the drawing as a
 * scope draws it: the traced clip playing when there is one, otherwise the
 * still's drawing.
 */
export function TracePreviews({ image, result, traced }: Props) {
    const [layoutTick, setLayoutTick] = useState(0);
    const viewsRef = useRef<HTMLDivElement>(null);
    const pictureCanvas = useRef<HTMLCanvasElement>(null);
    const scopeCanvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const el = viewsRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => setLayoutTick((n) => n + 1));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const canvas = pictureCanvas.current;
        if (!canvas || !image) return;
        const prepared = prepareCanvas(canvas);
        if (!prepared) return;
        const { context, width, height } = prepared;
        const scale = Math.min(width / image.width, height / image.height);
        const drawnW = image.width * scale;
        const drawnH = image.height * scale;
        const left = (width - drawnW) / 2;
        const top = (height - drawnH) / 2;
        context.globalAlpha = 0.45;
        context.drawImage(image, left, top, drawnW, drawnH);
        context.globalAlpha = 1;
        if (!result) return;
        // `$svg` fits the traced `viewBox="0 0 W H"` uniformly to ±1.
        const half = Math.max(drawnW, drawnH) / 2;
        const cx = width / 2;
        const cy = height / 2;
        drawTrace(
            context,
            result.points,
            (x, y) => [cx + x * half, cy - y * half],
            OVERLAY_COLOUR,
        );
    }, [image, result, layoutTick]);

    // Only redraw the single-frame scope preview when no traced clip is playing,
    // so scrubbing "Tune on" does not restart clip playback from frame 0.
    const stillPoints = traced ? null : (result?.points ?? null);
    useEffect(() => {
        const canvas = scopeCanvas.current;
        if (!canvas) return;
        const prepared = prepareCanvas(canvas);
        if (!prepared) return;
        const { context, width, height } = prepared;
        const half = (Math.min(width, height) / 2) * 0.92;
        const draw = (points: Float32Array) =>
            drawTrace(
                context,
                points,
                (x, y) => [width / 2 + x * half, height / 2 - y * half],
                BEAM_COLOUR,
            );
        if (!traced) {
            if (stillPoints) draw(stillPoints);
            return;
        }
        // A traced clip plays at the rate it was sampled.
        return playFrames(traced.frames.length, traced.fps, (frame) => {
            context.clearRect(0, 0, width, height);
            draw(traced.frames[frame]);
        });
    }, [stillPoints, traced, layoutTick]);

    return (
        <div ref={viewsRef} className="trace-views">
            <canvas
                ref={pictureCanvas}
                className="trace-picture"
                aria-label="Picture with the traced drawing"
            />
            <canvas
                ref={scopeCanvas}
                className="trace-scope"
                aria-label="The drawing as a scope draws it"
            />
        </div>
    );
}
