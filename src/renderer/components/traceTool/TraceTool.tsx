import { useEffect, useEffectEvent, useRef, useState } from 'react';
import electronAPI from '../../electronAPI';
import { tracedClipSnippet } from './clip';
import { ClipControls } from './ClipControls';
import { drawTrace, playFrames, prepareCanvas } from './drawPreview';
import { TraceControls } from './TraceControls';
import {
    DEFAULT_TRACE_SETTINGS,
    tracedSvgPath,
    tracedSvgSnippet,
    type TraceSettings,
} from './traceSettings';
import { useClipTrace } from './useClipTrace';
import { useSource } from './useSource';
import { useTraceSession } from './useTraceSession';
import './TraceTool.css';

const OVERLAY_COLOUR = '#ff5ab4';
const BEAM_COLOUR = '#5aff8c';

/** The most `$svg` reads from one file, in bytes. */
const DRAWING_LIMIT_BYTES = 64 * 1024 * 1024;

/**
 * Normalizes a workspace-relative save path (stripping leading `/` so
 * `/foo.svg` resolves inside the workspace), returning null for empty,
 * Windows drive, or UNC paths so saves stay inside the workspace.
 */
function workspaceSavePath(raw: string): string | null {
    const trimmed = raw.trim().replace(/^\/+/, '');
    if (
        trimmed === '' ||
        trimmed.startsWith('\\') ||
        /^[a-zA-Z]:/.test(trimmed)
    ) {
        return null;
    }
    return trimmed;
}

/**
 * Traces a workspace picture into one line drawing, or a video into one
 * drawing per frame, and saves it as an SVG for `$svg` to draw on
 * `$scopeXY`. Opens from "Trace to SVG..." on a picture or video in the file
 * explorer.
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
    const source = useSource(path);
    const image = source.still;
    const [clipChoice, setClipChoice] = useState({
        end: null as number | null,
        fps: 12,
        start: 0,
    });
    const clip = {
        end: clipChoice.end ?? source.duration ?? 0,
        fps: clipChoice.fps,
        start: clipChoice.start,
    };
    const clipTrace = useClipTrace(path, settings, clip);
    const traced = clipTrace.traced;
    const liveTrace = useTraceSession(image, settings);
    const result = liveTrace.result;
    const [saveError, setSaveError] = useState<string | null>(null);
    const [outputPath, setOutputPath] = useState(() => tracedSvgPath(path));
    // The path saved to and the patch that plays it.
    const [saved, setSaved] = useState<{
        path: string;
        snippet: string;
    } | null>(null);
    // Bumped by every edit to the drawing or its path, so a save still in
    // flight cannot report on a drawing no longer on screen.
    const edits = useRef(0);
    const [copied, setCopied] = useState(false);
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
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);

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

    const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
    });
    useEffect(() => {
        const listener = (e: KeyboardEvent) => onKeyDown(e);
        window.addEventListener('keydown', listener);
        return () => window.removeEventListener('keydown', listener);
    }, []);

    const isVideo = source.duration !== null;
    const drawing = isVideo ? traced?.svg : result?.svg;
    // Generated SVG text is pure ASCII, so `.length` equals UTF-8 byte count.
    const drawingBytes = drawing ? drawing.length : 0;
    const saveTarget = workspaceSavePath(outputPath);
    const invalidPathError =
        outputPath.trim() !== '' && saveTarget === null
            ? 'Save path must be relative to the workspace'
            : null;
    const canSave =
        Boolean(drawing) &&
        saveTarget !== null &&
        drawingBytes <= DRAWING_LIMIT_BYTES &&
        (isVideo ||
            (liveTrace.isCurrent &&
                !liveTrace.error &&
                result !== null &&
                result.strokes > 0));

    const save = async () => {
        if (!drawing || !saveTarget || !canSave) return;
        const edit = edits.current;
        const written = await electronAPI.filesystem.writeFile(
            saveTarget,
            drawing,
        );
        if (edit !== edits.current) return;
        if (written.success) {
            setSaved({
                path: saveTarget,
                snippet: traced
                    ? tracedClipSnippet(saveTarget, traced.seconds)
                    : tracedSvgSnippet(saveTarget),
            });
            setCopied(false);
            setSaveError(null);
        } else {
            setSaveError(
                ('error' in written && written.error) ||
                    'Cannot save the drawing',
            );
        }
    };

    const edited = () => {
        edits.current += 1;
        setSaved(null);
    };

    const change = (next: Partial<TraceSettings>) => {
        edited();
        setSettings((current) => ({ ...current, ...next }));
    };

    const tracing = liveTrace.tracing;
    const jumpShare =
        result && result.drawnLength > 0
            ? result.jumpLength / result.drawnLength
            : 0;
    const errors: [string, string | null][] = [
        ['path', invalidPathError],
        ['save', saveError],
        ['trace', liveTrace.error],
        ['source', source.error],
        ['clip', clipTrace.error],
    ];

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
                    <TraceControls
                        settings={settings}
                        onChange={change}
                        before={
                            source.duration !== null && (
                                <ClipControls
                                    duration={source.duration}
                                    time={source.time}
                                    onTime={source.setTime}
                                    clip={clip}
                                    onClip={(next) => {
                                        edited();
                                        setClipChoice((current) => ({
                                            ...current,
                                            ...next,
                                        }));
                                    }}
                                    trace={clipTrace}
                                />
                            )
                        }
                    />
                </div>

                <footer className="trace-footer">
                    <div className="trace-readout" aria-live="polite">
                        {tracing && <span>Tracing…</span>}
                        {result && liveTrace.isCurrent && (
                            <span>
                                {result.strokes}{' '}
                                {result.strokes === 1 ? 'stroke' : 'strokes'},
                                jumps {Math.round(jumpShare * 100)}% of the
                                drawn length, {Math.round(result.elapsedMs)} ms
                            </span>
                        )}
                        {traced && (
                            <span>
                                {traced.frames.length}{' '}
                                {traced.frames.length === 1
                                    ? 'frame'
                                    : 'frames'}{' '}
                                at {traced.fps} fps,{' '}
                                {Math.ceil(drawingBytes / 1024)} KB, slowest
                                frame {Math.round(traced.slowestMs)} ms
                            </span>
                        )}
                        {drawingBytes > DRAWING_LIMIT_BYTES && (
                            <span className="trace-error">
                                Over the 64 MB $svg reads: trace fewer frames or
                                strokes.
                            </span>
                        )}
                        {errors.map(
                            ([slot, message]) =>
                                message && (
                                    <span key={slot} className="trace-error">
                                        {message}
                                    </span>
                                ),
                        )}
                    </div>
                    {saved && (
                        <div className="trace-saved">
                            <span>Saved /{saved.path}. Play it with:</span>
                            <pre>{saved.snippet}</pre>
                            <button
                                type="button"
                                className="trace-btn"
                                onClick={() =>
                                    void electronAPI.clipboard
                                        .writeText(saved.snippet)
                                        .then(() => setCopied(true))
                                        .catch(() => undefined)
                                }
                            >
                                {copied ? 'Copied' : 'Copy'}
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
                                    edited();
                                    setSaveError(null);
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
                            disabled={!canSave}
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
