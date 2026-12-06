import type { ScopeView } from '../../types/editor';
import type { editor } from 'monaco-editor';
import type { CodeStyle } from '@shoreline/lang';
import { DEFAULT_SCOPE_HEIGHT } from '../../../shared/dsl/scopeConstants';
import type { ModelRanges } from '../../app/modelAnchors';
import { chromeOf } from '../../app/pianoroll/pianorollChrome';
import type { ScopeCanvasRegistration } from '../../app/scopeCanvases';
import { scopeChromeOf } from '../../app/scopeChrome';
import { buildScopeZone } from './scopeZone';
import { createScopeConfigWriter } from './scopeZoneSourceEdits';

interface ScopeViewZoneParams {
    editor: editor.IStandaloneCodeEditor;
    views: ScopeView[];
    /** Tracked decoration collection addressed by each view's `decorationIndex`. */
    scopeDecorations: ModelRanges | null;
    /** Prettier code style for writing interactive scope edits back to source. */
    getCodeStyle?: () => CodeStyle | undefined;
    onRegisterScopeCanvas?: (
        key: string,
        registration: ScopeCanvasRegistration,
    ) => void;
    onUnregisterScopeCanvas?: (key: string) => void;
}

export interface ScopeViewZoneHandle {
    /** Tear down all view zones, canvases, and listeners. */
    dispose: () => void;
    /** Re-read positions from the tracked decoration collection and call
     *  layoutZone for any view zone whose end-line has shifted. */
    repositionZones: () => void;
}

interface ZoneEntry {
    id: string;
    delegate: editor.IViewZone;
    canvasKeys: string[];
    decorationIndex: number | null;
    layout: HTMLElement;
    cleanups: (() => void)[];
}

/**
 * Resolve the afterLineNumber for a scope view zone from its view's
 * decoration index. Returns `null` for anchorless views (null index) and
 * when the decoration range has been deleted (empty/missing), signalling
 * that the view zone should be hidden.
 */
function resolveLineNumber(
    scopeDecorations: ModelRanges | null,
    decorationIndex: number | null,
): number | null {
    if (scopeDecorations && decorationIndex !== null) {
        const range = scopeDecorations.getRange(decorationIndex);
        if (range && !range.isEmpty()) {
            return range.endLineNumber;
        }
    }
    return null;
}

export function createScopeViewZones({
    editor,
    views,
    scopeDecorations,
    getCodeStyle,
    onRegisterScopeCanvas,
    onUnregisterScopeCanvas,
}: ScopeViewZoneParams): ScopeViewZoneHandle {
    let zones: ZoneEntry[] = [];
    const scopeCanvasMap = new Map<string, HTMLCanvasElement>();
    let resizeObserver: ResizeObserver | null = null;
    let dprQuery: MediaQueryList | null = null;
    let layoutListener: { dispose: () => void } | null = null;

    const teardownZone = (entry: ZoneEntry) => {
        for (const cleanup of entry.cleanups) {
            cleanup();
        }
        entry.cleanups.length = 0;
        for (const key of entry.canvasKeys) {
            const canvas = scopeCanvasMap.get(key);
            if (canvas) {
                resizeObserver?.unobserve(canvas);
                chromeOf(canvas)?.dispose();
                onUnregisterScopeCanvas?.(key);
                scopeCanvasMap.delete(key);
            }
        }
    };

    const dispose = () => {
        const idsToRemove = zones.map((z) => z.id);
        for (const entry of zones) {
            teardownZone(entry);
        }
        zones = [];

        if (idsToRemove.length > 0) {
            editor.changeViewZones((accessor) => {
                for (const id of idsToRemove) {
                    accessor.removeZone(id);
                }
            });
        }

        layoutListener?.dispose();
        layoutListener = null;

        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }
        if (dprQuery) {
            dprQuery.removeEventListener('change', onDprChange);
            dprQuery = null;
        }
    };

    if (views.length === 0) {
        return { dispose, repositionZones: () => {} };
    }

    const dpr =
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const visibleContentWidth = (info: editor.EditorLayoutInfo): number =>
        Math.max(0, info.contentWidth - (info.verticalScrollbarWidth ?? 0));
    const initialWidth = visibleContentWidth(editor.getLayoutInfo());
    const writer = createScopeConfigWriter(
        editor,
        (index) => scopeDecorations?.getRange(index) ?? null,
        getCodeStyle,
    );
    const zoneContext = {
        dpr,
        initialWidth,
        registerCanvas: (
            key: string,
            registration: ScopeCanvasRegistration,
        ) => {
            scopeCanvasMap.set(key, registration.canvas);
            onRegisterScopeCanvas?.(key, registration);
        },
        writer,
    };

    const built: Array<{
        entry: Omit<ZoneEntry, 'id'>;
        setId: (id: string) => void;
    }> = [];
    for (const view of views) {
        // A view without a resolvable anchor (null decorationIndex, or a
        // decoration range that has collapsed) has no anchor line in the
        // document, so it gets no zone and no canvas — mirroring the removal
        // path in repositionZones.
        const resolvedLine = resolveLineNumber(
            scopeDecorations,
            view.decorationIndex,
        );
        if (resolvedLine === null) {
            continue;
        }
        let zoneId: string | null = null;
        const zone = buildScopeZone(
            view,
            resolvedLine,
            () => {
                if (zoneId !== null) {
                    const id = zoneId;
                    editor.changeViewZones((accessor) => {
                        accessor.layoutZone(id);
                    });
                }
            },
            zoneContext,
        );
        built.push({
            entry: {
                ...zone,
                decorationIndex: view.decorationIndex,
            },
            setId: (id) => {
                zoneId = id;
            },
        });
    }

    editor.changeViewZones((accessor) => {
        for (const item of built) {
            const id = accessor.addZone(item.entry.delegate);
            item.setId(id);
            zones.push({ ...item.entry, id });
        }
    });

    const repositionZones = () => {
        if (!scopeDecorations || zones.length === 0) {
            return;
        }

        let needsLayout = false;
        const idsToRemove: string[] = [];
        const kept: ZoneEntry[] = [];

        for (const entry of zones) {
            const resolvedLine = resolveLineNumber(
                scopeDecorations,
                entry.decorationIndex,
            );
            if (resolvedLine === null) {
                idsToRemove.push(entry.id);
                teardownZone(entry);
                needsLayout = true;
                continue;
            }
            if (entry.delegate.afterLineNumber !== resolvedLine) {
                entry.delegate.afterLineNumber = resolvedLine;
                needsLayout = true;
            }
            kept.push(entry);
        }
        zones = kept;

        if (needsLayout) {
            editor.changeViewZones((accessor) => {
                for (const id of idsToRemove) {
                    accessor.removeZone(id);
                }
                for (const entry of zones) {
                    accessor.layoutZone(entry.id);
                }
            });
        }
    };

    const resizeCanvases = (forcePianorollRedraw = false) => {
        const nextDpr =
            typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        scopeCanvasMap.forEach((canvas) => {
            // Match the backing store to the canvas's actual displayed size so
            // the waveform keeps its aspect ratio. Reassigning canvas.width
            // clears the canvas, so only do it when a dimension truly changed —
            // otherwise every scroll-driven layout event wipes the last frame.
            const displayWidth = canvas.clientWidth || canvas.width / nextDpr;
            const nextWidth = Math.max(1, Math.floor(displayWidth * nextDpr));
            const displayHeight =
                parseFloat(canvas.style.height) || DEFAULT_SCOPE_HEIGHT;
            const nextHeight = Math.max(1, Math.floor(displayHeight * nextDpr));
            let resized = false;
            if (canvas.width !== nextWidth) {
                canvas.width = nextWidth;
                resized = true;
            }
            if (canvas.height !== nextHeight) {
                canvas.height = nextHeight;
                resized = true;
            }
            if (resized) {
                scopeChromeOf(canvas)?.onResize?.();
                // PianorollChrome observes its own grid for width changes; only
                // force its redraw here on DPR transitions.
                if (forcePianorollRedraw) {
                    chromeOf(canvas)?.onResize?.();
                }
            }
        });
    };

    layoutListener = editor.onDidLayoutChange((info) => {
        const width = visibleContentWidth(info);
        for (const entry of zones) {
            entry.layout.style.width = `${width}px`;
        }
    });

    // Sync once now that the zones are attached and have a real display width.
    resizeCanvases();

    // Track every display-size change of the canvases themselves (editor
    // layout, window resize, panels squeezing the editor). Observation also
    // fires once on attach, covering zones that mount after this call.
    resizeObserver = new ResizeObserver(() => resizeCanvases());
    scopeCanvasMap.forEach((canvas) => {
        resizeObserver!.observe(canvas);
    });

    // A pure devicePixelRatio change — dragging the window between displays of
    // different density — leaves the canvases' content box unchanged, so the
    // ResizeObserver never fires. Watch the ratio directly; each media query
    // matches a single dpr, so re-arm a fresh one after every change.
    function onDprChange() {
        resizeCanvases(true);
        watchDpr();
    }
    function watchDpr() {
        if (
            typeof window === 'undefined' ||
            typeof window.matchMedia !== 'function'
        ) {
            return;
        }
        const current = window.devicePixelRatio || 1;
        dprQuery = window.matchMedia(`(resolution: ${current}dppx)`);
        dprQuery.addEventListener('change', onDprChange, { once: true });
    }
    watchDpr();

    return { dispose, repositionZones };
}
