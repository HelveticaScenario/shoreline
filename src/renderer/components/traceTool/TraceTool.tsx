import type { TraceResult } from '@modular/core';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import electronAPI from '../../electronAPI';
import { getErrorMessage } from '../../utils/errorUtils';
import { drawTrace, prepareCanvas } from './drawPreview';
import { loadImage, picturePixels } from './picture';
import { TraceControls } from './TraceControls';
import {
    DEFAULT_TRACE_SETTINGS,
    traceOptions,
    tracedSvgPath,
    tracedSvgSnippet,
    type TraceSettings,
} from './traceSettings';
import './TraceTool.css';

const OVERLAY_COLOUR = '#ff5ab4';
const BEAM_COLOUR = '#5aff8c';

/**
 * Traces a workspace picture into one line drawing and saves it as an SVG
 * for `$svg` to draw on `$scopeXY`. Opens from "Trace to SVG..." on a picture
 * in the file explorer.
 */
export function TraceTool() {
    const [path, setPath] = useState<string | null>(null);

    const onCommand = useEffectEvent(
        (action: { command: string; path?: string }) => {
            if (action.command === 'trace' && action.path) setPath(action.path);
        },
    );
    useEffect(() => electronAPI.onContextMenuCommand((a) => onCommand(a)), []);

    if (path === null) return null;
    return <TraceDialog key={path} path={path} onClose={() => setPath(null)} />;
}

function TraceDialog({ path, onClose }: { path: string; onClose: () => void }) {
    const [settings, setSettings] = useState(DEFAULT_TRACE_SETTINGS);
    const [image, setImage] = useState<HTMLImageElement | null>(null);
    const [sessionId, setSessionId] = useState<number | null>(null);
    const [result, setResult] = useState<TraceResult | null>(null);
    // The session and settings the last finished render traced with.
    const [finished, setFinished] = useState<{
        sessionId: number;
        settings: TraceSettings;
    } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [outputPath, setOutputPath] = useState(() => tracedSvgPath(path));
    const [saved, setSaved] = useState<string | null>(null);
    const pictureCanvas = useRef<HTMLCanvasElement>(null);
    const scopeCanvas = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        let live = true;
        loadImage(path).then(
            (loaded) => live && setImage(loaded),
            (err) =>
                live && setError(getErrorMessage(err, 'Cannot open picture')),
        );
        return () => {
            live = false;
        };
    }, [path]);

    const { resolution, invert } = settings;
    useEffect(() => {
        if (!image) return;
        let opened: number | null = null;
        let live = true;
        Promise.resolve()
            .then(() => {
                const pixels = picturePixels(image, resolution, invert);
                return electronAPI.trace.open(
                    pixels.width,
                    pixels.height,
                    pixels.rgba,
                );
            })
            .then((id) => {
                opened = id;
                if (live) setSessionId(id);
                else void electronAPI.trace.close(id);
            })
            .catch(
                (err) =>
                    live &&
                    setError(getErrorMessage(err, 'Cannot trace picture')),
            );
        return () => {
            live = false;
            setSessionId(null);
            if (opened !== null) void electronAPI.trace.close(opened);
        };
    }, [image, resolution, invert]);

    // A render started while another runs cancels it, so only the newest
    // request's result is shown.
    const latest = useRef(0);
    useEffect(() => {
        if (sessionId === null) return;
        const request = ++latest.current;
        electronAPI.trace.render(sessionId, traceOptions(settings)).then(
            (traced) => {
                if (request !== latest.current) return;
                setResult(traced);
                setError(null);
                setFinished({ sessionId, settings });
            },
            (err) => {
                if (request !== latest.current) return;
                setFinished({ sessionId, settings });
                const message = getErrorMessage(err, 'Tracing failed');
                if (!message.includes('cancelled')) setError(message);
            },
        );
    }, [sessionId, settings]);

    useEffect(() => {
        const canvas = pictureCanvas.current;
        if (!canvas || !image) return;
        const context = prepareCanvas(canvas);
        if (!context) return;
        const box = canvas.getBoundingClientRect();
        const scale = Math.min(
            box.width / image.naturalWidth,
            box.height / image.naturalHeight,
        );
        const drawnW = image.naturalWidth * scale;
        const drawnH = image.naturalHeight * scale;
        const left = (box.width - drawnW) / 2;
        const top = (box.height - drawnH) / 2;
        context.globalAlpha = 0.45;
        context.drawImage(image, left, top, drawnW, drawnH);
        context.globalAlpha = 1;
        if (!result) return;
        // The fit rectangle is in traced pixels, which shrink the picture to
        // the trace resolution.
        const traced = Math.min(
            1,
            resolution / Math.max(image.naturalWidth, image.naturalHeight),
        );
        const [x0, y0, x1, y1] = result.fitRect.map(
            (v) => (v / traced) * scale,
        );
        const half = Math.max(x1 - x0, y1 - y0) / 2;
        const cx = left + (x0 + x1) / 2;
        const cy = top + (y0 + y1) / 2;
        drawTrace(
            context,
            result.points,
            (x, y) => [cx + x * half, cy - y * half],
            OVERLAY_COLOUR,
        );
    }, [image, result, resolution]);

    useEffect(() => {
        const canvas = scopeCanvas.current;
        if (!canvas) return;
        const context = prepareCanvas(canvas);
        if (!context || !result) return;
        const { width, height } = canvas.getBoundingClientRect();
        const half = (Math.min(width, height) / 2) * 0.92;
        drawTrace(
            context,
            result.points,
            (x, y) => [width / 2 + x * half, height / 2 - y * half],
            BEAM_COLOUR,
        );
    }, [result]);

    const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
    });
    useEffect(() => {
        const listener = (e: KeyboardEvent) => onKeyDown(e);
        window.addEventListener('keydown', listener);
        return () => window.removeEventListener('keydown', listener);
    }, []);

    const save = async () => {
        if (!result) return;
        const target = outputPath.replace(/^\/+/, '');
        const written = await electronAPI.filesystem.writeFile(
            target,
            result.svg,
        );
        if (written.success) {
            setSaved(target);
            setError(null);
        } else {
            setError(
                ('error' in written && written.error) ||
                    'Cannot save the drawing',
            );
        }
    };

    const change = (next: Partial<TraceSettings>) => {
        setSaved(null);
        setSettings((current) => ({ ...current, ...next }));
    };

    const tracing =
        sessionId !== null &&
        (finished?.sessionId !== sessionId || finished.settings !== settings);
    const jumpShare =
        result && result.drawnLength > 0
            ? result.jumpLength / result.drawnLength
            : 0;

    return (
        <div className="trace-overlay">
            <div
                className="trace-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="trace-title"
            >
                <header className="trace-header">
                    <h2 id="trace-title">Trace to SVG</h2>
                    <span className="trace-source">{path}</span>
                    <span className="trace-tag">Experimental</span>
                </header>

                <div className="trace-body">
                    <div className="trace-views">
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
                    <TraceControls settings={settings} onChange={change} />
                </div>

                <footer className="trace-footer">
                    <div className="trace-readout" aria-live="polite">
                        {tracing && <span>Tracing…</span>}
                        {result && !tracing && (
                            <span>
                                {result.strokes}{' '}
                                {result.strokes === 1 ? 'stroke' : 'strokes'},
                                jumps {Math.round(jumpShare * 100)}% of the
                                drawn length, {Math.round(result.elapsedMs)} ms
                            </span>
                        )}
                        {error && <span className="trace-error">{error}</span>}
                    </div>
                    {saved && (
                        <div className="trace-saved">
                            <span>Saved /{saved}. Play it with:</span>
                            <pre>{tracedSvgSnippet(saved)}</pre>
                            <button
                                type="button"
                                className="trace-btn"
                                onClick={() =>
                                    void navigator.clipboard.writeText(
                                        tracedSvgSnippet(saved),
                                    )
                                }
                            >
                                Copy
                            </button>
                        </div>
                    )}
                    <div className="trace-actions">
                        <label className="trace-output">
                            <span>Save as</span>
                            <input
                                value={outputPath}
                                aria-label="Save as"
                                onChange={(e) => {
                                    setSaved(null);
                                    setOutputPath(e.target.value);
                                }}
                            />
                        </label>
                        <button
                            type="button"
                            className="trace-btn"
                            onClick={onClose}
                        >
                            Close
                        </button>
                        <button
                            type="button"
                            className="trace-btn trace-btn--primary"
                            disabled={!result || result.strokes === 0}
                            onClick={() => void save()}
                        >
                            Save SVG
                        </button>
                    </div>
                </footer>
            </div>
        </div>
    );
}
