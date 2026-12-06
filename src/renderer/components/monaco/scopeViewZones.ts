import type { ScopeView } from '../../types/editor';
import type { editor } from 'monaco-editor';
import type { CodeStyle } from '@shoreline/lang';
import { DEFAULT_SCOPE_HEIGHT } from '../../../shared/dsl/scopeConstants';
import type { ModelRanges } from '../../app/modelAnchors';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { chromeOf } from '../../app/pianoroll/pianorollChrome';
import { scopeChromeOf } from '../../app/scopeChrome';
import { buildScopeZone } from './scopeZone';
import { createScopeSourceWriter } from './scopeZoneSourceEdits';

interface ScopeViewZoneParams {
    editor: editor.IStandaloneCodeEditor;
    monaco: Monaco;
    views: ScopeView[];
    /** Tracked decoration collection addressed by each view's `decorationIndex`. */
    scopeDecorations: ModelRanges | null;
    /** Prettier code style for writing resized scope heights back to source. */
    getCodeStyle?: () => CodeStyle | undefined;
    onRegisterScopeCanvas?: (key: string, canvas: HTMLCanvasElement) => void;
    onUnregisterScopeCanvas?: (key: string) => void;
}

export interface ScopeViewZoneHandle {
    /** Tear down all view zones, canvases, and listeners. */
    dispose: () => void;
    /** Re-read positions from the tracked decoration collection and call
     *  layoutZone for any view zone whose end-line has shifted. */
    repositionZones: () => void;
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
    monaco: _monaco,
    views,
    scopeDecorations,
    getCodeStyle,
    onRegisterScopeCanvas,
    onUnregisterScopeCanvas,
}: ScopeViewZoneParams): ScopeViewZoneHandle {
    const viewZoneIds: (string | null)[] = [];
    /** Retained delegate objects so we can mutate afterLineNumber + layoutZone */
    const viewZoneDelegates: (editor.IViewZone | null)[] = [];
    /** Each zone's canvas keys, 1:1 with viewZoneIds, for canvas unregistration */
    const viewCanvasKeys: string[][] = [];
    /** Each zone's decoration index, for re-resolving positions on reposition */
    const viewDecorationIndexes: (number | null)[] = [];
    const scopeCanvasMap = new Map<string, HTMLCanvasElement>();
    let resizeObserver: ResizeObserver | null = null;
    let dprQuery: MediaQueryList | null = null;
    /** Each zone's layout element, 1:1 with viewZoneIds, kept at the visible content width. */
    const zoneLayouts: (HTMLElement | null)[] = [];
    let layoutListener: { dispose: () => void } | null = null;
    /** Active drag-resize teardown callbacks, cleaned up on dispose. */
    const dragCleanups: (() => void)[] = [];

    const dispose = () => {
        for (const cleanup of dragCleanups) {
            cleanup();
        }
        dragCleanups.length = 0;

        const idsToRemove = viewZoneIds.filter(
            (id): id is string => id !== null,
        );
        if (idsToRemove.length > 0) {
            editor.changeViewZones((accessor) => {
                for (const id of idsToRemove) {
                    accessor.removeZone(id);
                }
            });
        }
        viewZoneIds.length = 0;
        viewZoneDelegates.length = 0;
        viewCanvasKeys.length = 0;
        viewDecorationIndexes.length = 0;

        scopeCanvasMap.forEach((canvas, key) => {
            chromeOf(canvas)?.dispose();
            onUnregisterScopeCanvas?.(key);
        });
        scopeCanvasMap.clear();

        zoneLayouts.length = 0;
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

    const noopHandle: ScopeViewZoneHandle = {
        dispose,
        repositionZones: () => {},
    };

    if (views.length === 0) {
        return noopHandle;
    }

    const dpr =
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const layoutInfo = editor.getLayoutInfo();
    const visibleContentWidth = (info: editor.EditorLayoutInfo): number =>
        Math.max(0, info.contentWidth - (info.verticalScrollbarWidth ?? 0));
    const initialWidth = visibleContentWidth(layoutInfo);
    const zoneContext = {
        cleanups: dragCleanups,
        dpr,
        initialWidth,
        layoutZone: (zoneIndex: number) => {
            const zoneId = viewZoneIds[zoneIndex];
            if (zoneId !== null && zoneId !== undefined) {
                editor.changeViewZones((accessor) => {
                    accessor.layoutZone(zoneId);
                });
            }
        },
        registerCanvas: (key: string, canvas: HTMLCanvasElement) => {
            scopeCanvasMap.set(key, canvas);
            onRegisterScopeCanvas?.(key, canvas);
        },
        writer: createScopeSourceWriter(editor, scopeDecorations, getCodeStyle),
    };

    const zones = views.map((view, zoneIndex) => {
        // A view without a resolvable anchor (null decorationIndex, or a
        // decoration range that has collapsed) has no anchor line in the
        // document, so it gets no zone and no canvas — mirroring the removal
        // path in repositionZones.
        const resolvedLine = resolveLineNumber(
            scopeDecorations,
            view.decorationIndex,
        );
        if (resolvedLine === null) {
            return {
                canvasKeys: [],
                decorationIndex: view.decorationIndex,
                delegate: null,
                layout: null,
            };
        }
        return {
            ...buildScopeZone(view, zoneIndex, resolvedLine, zoneContext),
            decorationIndex: view.decorationIndex,
        };
    });

    editor.changeViewZones((accessor) => {
        for (const { canvasKeys, decorationIndex, delegate, layout } of zones) {
            viewZoneDelegates.push(delegate);
            viewZoneIds.push(delegate ? accessor.addZone(delegate) : null);
            viewCanvasKeys.push(canvasKeys);
            viewDecorationIndexes.push(decorationIndex);
            zoneLayouts.push(layout);
        }
    });

    const repositionZones = () => {
        if (!scopeDecorations || viewZoneIds.length === 0) {
            return;
        }

        let needsLayout = false;
        const idsToRemove: string[] = [];

        for (let i = 0; i < viewZoneDelegates.length; i++) {
            if (viewZoneIds[i] === null) {
                continue;
            } // Already removed

            const resolvedLine = resolveLineNumber(
                scopeDecorations,
                viewDecorationIndexes[i],
            );

            if (resolvedLine === null) {
                // Decoration was deleted — remove the view zone entirely and
                // Unregister the canvas so the renderer stops painting it.
                idsToRemove.push(viewZoneIds[i]!);
                viewZoneIds[i] = null;
                viewZoneDelegates[i] = null;
                zoneLayouts[i] = null;

                for (const key of viewCanvasKeys[i]) {
                    const canvas = scopeCanvasMap.get(key);
                    if (canvas) {
                        resizeObserver?.unobserve(canvas);
                        chromeOf(canvas)?.dispose();
                        onUnregisterScopeCanvas?.(key);
                        scopeCanvasMap.delete(key);
                    }
                }

                needsLayout = true;
                continue;
            }

            const delegate = viewZoneDelegates[i]!;
            if (delegate.afterLineNumber !== resolvedLine) {
                delegate.afterLineNumber = resolvedLine;
                needsLayout = true;
            }
        }

        if (needsLayout) {
            editor.changeViewZones((accessor) => {
                for (const id of idsToRemove) {
                    accessor.removeZone(id);
                }
                for (let i = 0; i < viewZoneIds.length; i++) {
                    if (viewZoneIds[i] !== null) {
                        accessor.layoutZone(viewZoneIds[i]!);
                    }
                }
            });
        }
    };

    const resizeCanvases = () => {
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
            scopeChromeOf(canvas)?.updateNarrowLayout();
            if (resized) {
                scopeChromeOf(canvas)?.onResize?.();
                chromeOf(canvas)?.onResize?.();
            }
        });
    };

    layoutListener = editor.onDidLayoutChange((info) => {
        const width = visibleContentWidth(info);
        for (const layout of zoneLayouts) {
            if (layout) {
                layout.style.width = `${width}px`;
            }
        }
    });

    // Sync once now that the zones are attached and have a real display width.
    resizeCanvases();

    // Track every display-size change of the canvases themselves (editor
    // layout, window resize, panels squeezing the editor). Observation also
    // fires once on attach, covering zones that mount after this call.
    resizeObserver = new ResizeObserver(resizeCanvases);
    scopeCanvasMap.forEach((canvas) => {
        resizeObserver!.observe(canvas);
        const chrome = scopeChromeOf(canvas);
        if (chrome) {
            resizeObserver!.observe(chrome.root);
        }
    });

    // A pure devicePixelRatio change — dragging the window between displays of
    // different density — leaves the canvases' content box unchanged, so the
    // ResizeObserver never fires. Watch the ratio directly; each media query
    // matches a single dpr, so re-arm a fresh one after every change.
    function onDprChange() {
        resizeCanvases();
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
