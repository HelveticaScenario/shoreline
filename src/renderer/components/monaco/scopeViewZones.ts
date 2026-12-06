import type { ScopeView } from '../../types/editor';
import type { editor } from 'monaco-editor';
import type { ModelRanges } from '../../app/modelAnchors';
import type { Monaco } from '../../hooks/useCustomMonaco';
import {
    PIANOROLL_HEIGHT,
    chromeOf,
    createPianorollChrome,
} from '../../app/pianoroll/pianorollChrome';

interface ScopeViewZoneParams {
    editor: editor.IStandaloneCodeEditor;
    monaco: Monaco;
    views: ScopeView[];
    /** Tracked decoration collection addressed by each view's `decorationIndex`. */
    scopeDecorations: ModelRanges | null;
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
    const visibleContentWidth = (info: editor.EditorLayoutInfo): number =>
        Math.max(0, info.contentWidth - (info.verticalScrollbarWidth ?? 0));

    const dispose = () => {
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

    dispose();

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
    const scopeHeight = 80; // Increased height for legend and stats
    const splitGap = 4;

    const zones = views.map((view) => {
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

        // A split view draws one canvas per lane, each registered under its
        // own key so the render loop treats it as an independent scope.
        const laneKeys = view.laneKeys ?? [];
        const canvasSpecs =
            view.split && laneKeys.length > 1
                ? laneKeys.map((laneKey, i) => ({
                      laneKeys: [laneKey],
                      key: `${view.key}#${i}`,
                  }))
                : [{ laneKeys, key: view.key }];
        const stacked = view.split === 'vertical';
        const count = canvasSpecs.length;
        const canvasHeight = view.pianoroll ? PIANOROLL_HEIGHT : scopeHeight;
        const zoneHeight = stacked
            ? count * canvasHeight + (count - 1) * splitGap
            : canvasHeight;
        const zoneWidth = visibleContentWidth(layoutInfo);
        const seedWidth = stacked
            ? zoneWidth
            : (zoneWidth - (count - 1) * splitGap) / count;

        const container = document.createElement('div');
        container.className = 'scope-view-zone';
        container.style.height = `${zoneHeight}px`;
        container.style.width = '100%';
        if (view.pianoroll) {
            // Above Monaco's .view-lines layer so hover reaches chord tooltips
            // without clicks moving the editor cursor.
            container.style.position = 'relative';
            container.style.zIndex = '10';
            container.style.pointerEvents = 'auto';
            for (const type of ['mousedown', 'pointerdown']) {
                container.addEventListener(type, (e) => e.stopPropagation());
            }
        }

        // Monaco owns the zone node's `display` and `width`, so layout lives on
        // an inner element. The zone spans the editor's scroll width, which a
        // long line widens past the visible area; the layout is pinned to the
        // visible content width (minus the vertical scrollbar) instead.
        const layout = document.createElement('div');
        layout.style.width = `${zoneWidth}px`;
        layout.style.height = '100%';
        layout.style.display = 'flex';
        layout.style.flexDirection = stacked ? 'column' : 'row';
        layout.style.gap = `${splitGap}px`;
        container.appendChild(layout);

        for (const spec of canvasSpecs) {
            // A roll draws its notes on a canvas inside HTML gutters.
            const chrome = view.pianoroll
                ? createPianorollChrome(view.pianoroll.lanes)
                : null;
            const canvas = chrome?.canvas ?? document.createElement('canvas');
            // A roll's gutters size its canvas.
            if (!chrome) {
                if (stacked || count === 1) {
                    canvas.style.width = '100%';
                } else {
                    canvas.style.flex = '1 1 0';
                    canvas.style.minWidth = '0';
                }
                canvas.style.height = `${canvasHeight}px`;
            }
            canvas.dataset.scopeKey = spec.key;
            if (!view.pianoroll) {
                canvas.dataset.scopeRangeMin = String(view.range[0]);
                canvas.dataset.scopeRangeMax = String(view.range[1]);
                canvas.dataset.scopeLaneKeys = JSON.stringify(spec.laneKeys);
            }

            // Seed the backing store from the editor content width; the canvas
            // is still detached here so its own clientWidth is 0.
            // resizeCanvases() below re-syncs it to the real display size once
            // attached.
            canvas.width = Math.max(1, Math.floor(seedWidth * dpr));
            canvas.height = Math.max(
                1,
                Math.floor((chrome?.gridHeight ?? canvasHeight) * dpr),
            );

            layout.appendChild(chrome?.root ?? canvas);

            scopeCanvasMap.set(spec.key, canvas);
            onRegisterScopeCanvas?.(spec.key, canvas);
        }

        const delegate: editor.IViewZone = {
            afterLineNumber: resolvedLine,
            domNode: container,
            heightInPx: zoneHeight,
            marginDomNode: undefined,
            suppressMouseDown: false,
        };

        return {
            canvasKeys: canvasSpecs.map((spec) => spec.key),
            decorationIndex: view.decorationIndex,
            delegate,
            layout,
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
                parseFloat(canvas.style.height) || scopeHeight;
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
