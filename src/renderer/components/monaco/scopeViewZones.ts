import type { ScopeStereoCell, ScopeView } from '../../types/editor';
import type { editor } from 'monaco-editor';
import {
    DEFAULT_SCOPE_HEIGHT,
    SCOPE_GROUP_BAR_HEIGHT,
    SCOPE_SPLIT_GAP,
    clampScopeHeight,
    defaultScopeTotalHeight,
    maxScopeTotalHeight,
    minScopeTotalHeight,
} from '../../../shared/dsl/scopeConstants';
import type { ModelRanges } from '../../app/modelAnchors';
import type { Monaco } from '../../hooks/useCustomMonaco';
import {
    PIANOROLL_HEIGHT,
    createPianorollChrome,
} from '../../app/pianoroll/pianorollChrome';
import {
    type ScopeChrome,
    type ScopeTriggerOption,
    createScopeChrome,
    createScopeGroupBar,
    linkScopeGroupBar,
    scopeChromeOf,
} from '../../app/scopeChrome';
import { type CodeStyle, codeStyleFromPrettier } from '../../dsl/listEdits';
import {
    type ScopeTriggerEditValue,
    editScopeHeight,
    editScopeRange,
    editScopeTimebase,
    editScopeTrigger,
    editScopeTriggerSource,
} from '../../dsl/scopeSourceEdit';

const DEFAULT_CODE_STYLE: CodeStyle = codeStyleFromPrettier({});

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
    /** Each zone's layout element, kept at the editor's visible content width. */
    const zoneLayouts: HTMLElement[] = [];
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

        scopeCanvasMap.forEach((_canvas, key) => {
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
    const splitGap = SCOPE_SPLIT_GAP;

    const applyScopeSourceEdit = (
        decorationIndex: number | null,
        compute: (
            source: string,
            anchor: number,
            layout: CodeStyle,
        ) => { start: number; end: number; text: string } | null,
        closeUndo: boolean,
    ): void => {
        if (!scopeDecorations || decorationIndex === null) {
            return;
        }
        const model = editor.getModel?.();
        if (!model || model.isDisposed()) {
            return;
        }
        const range = scopeDecorations.getRange(decorationIndex);
        if (!range || range.isEmpty()) {
            return;
        }
        const anchor = model.getOffsetAt(range.getStartPosition());
        const layout = getCodeStyle?.() ?? DEFAULT_CODE_STYLE;
        const edit = compute(model.getValue(), anchor, layout);
        if (!edit) {
            return;
        }
        const start = model.getPositionAt(edit.start);
        const end = model.getPositionAt(edit.end);
        const selections = editor.getSelections?.() ?? [];
        if (closeUndo) {
            model.pushStackElement();
        }
        model.pushEditOperations(
            selections,
            [
                {
                    range: {
                        endColumn: end.column,
                        endLineNumber: end.lineNumber,
                        startColumn: start.column,
                        startLineNumber: start.lineNumber,
                    },
                    text: edit.text,
                },
            ],
            () => selections,
        );
        if (closeUndo) {
            model.pushStackElement();
        }
    };

    const writeScopeHeight = (
        decorationIndex: number | null,
        height: number,
        minHeight: number,
        maxHeight: number,
        closeUndo: boolean,
    ): void => {
        applyScopeSourceEdit(
            decorationIndex,
            (src, anchor, layout) =>
                editScopeHeight(
                    src,
                    anchor,
                    height,
                    layout,
                    minHeight,
                    maxHeight,
                ),
            closeUndo,
        );
    };

    const writeScopeTimebase = (
        decorationIndex: number | null,
        timebase: number | 'beat' | 'bar' | null,
    ): void => {
        applyScopeSourceEdit(
            decorationIndex,
            (src, anchor, layout) =>
                editScopeTimebase(src, anchor, timebase, layout),
            true,
        );
    };

    const writeScopeRange = (
        decorationIndex: number | null,
        range: [number, number] | null,
    ): void => {
        applyScopeSourceEdit(
            decorationIndex,
            (src, anchor, layout) => editScopeRange(src, anchor, range, layout),
            true,
        );
    };

    const writeScopeAutoScale = (
        decorationIndex: number | null,
        timebase: number | 'beat' | 'bar' | null,
        range: [number, number] | null,
        trigger: ScopeTriggerEditValue | null,
    ): void => {
        const model = editor.getModel?.();
        if (!model || model.isDisposed()) {
            return;
        }
        model.pushStackElement();
        if (timebase !== null) {
            applyScopeSourceEdit(
                decorationIndex,
                (src, anchor, layout) =>
                    editScopeTimebase(src, anchor, timebase, layout),
                false,
            );
        }
        if (range !== null) {
            applyScopeSourceEdit(
                decorationIndex,
                (src, anchor, layout) =>
                    editScopeRange(src, anchor, range, layout),
                false,
            );
        }
        if (trigger !== null) {
            applyScopeSourceEdit(
                decorationIndex,
                (src, anchor, layout) =>
                    editScopeTrigger(src, anchor, trigger, layout),
                false,
            );
        }
        model.pushStackElement();
    };

    const writeScopeTrigger = (
        decorationIndex: number | null,
        value: ScopeTriggerEditValue,
    ): void => {
        applyScopeSourceEdit(
            decorationIndex,
            (src, anchor, layout) =>
                editScopeTrigger(src, anchor, value, layout),
            true,
        );
    };

    const writeScopeTriggerSource = (
        decorationIndex: number | null,
        spec: string | null,
    ): void => {
        applyScopeSourceEdit(
            decorationIndex,
            (src, anchor, layout) =>
                editScopeTriggerSource(src, anchor, spec, layout),
            true,
        );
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
            };
        }

        // Arrange canvases into rows of columns:
        // - unsplitted: 1 row × 1 cell (all lanes overlaid)
        // - 'vertical': N rows × 1 cell
        // - 'horizontal': 1 row × N cells
        // - 'stereo': 1 row per logical lane, with stereo lanes split horizontally
        //   into labeled [L, R] cells and mono lanes as a single full-width cell.
        const laneKeys = view.laneKeys ?? [];
        const laneSpecs = view.laneSpecs ?? [];
        type CanvasSpec = {
            laneKeys: string[];
            key: string;
            sideLabel?: 'L' | 'R';
            triggerSpec?: string;
        };
        let rows: CanvasSpec[][];
        if (view.split === 'stereo' && laneKeys.length > 0) {
            const sourceRows: ScopeStereoCell[][] =
                view.laneRows && view.laneRows.length > 0
                    ? view.laneRows
                    : laneKeys.map((laneKey, i) => [
                          { laneKey, triggerSpec: laneSpecs[i] },
                      ]);
            let idx = 0;
            rows = sourceRows.map((row) =>
                row.map((cell) => ({
                    key: `${view.key}#${idx++}`,
                    laneKeys: [cell.laneKey],
                    sideLabel: cell.sideLabel,
                    triggerSpec: cell.triggerSpec,
                })),
            );
        } else if (view.split === 'vertical' && laneKeys.length > 1) {
            rows = laneKeys.map((laneKey, i) => [
                {
                    key: `${view.key}#${i}`,
                    laneKeys: [laneKey],
                    triggerSpec: laneSpecs[i],
                },
            ]);
        } else if (view.split === 'horizontal' && laneKeys.length > 1) {
            rows = [
                laneKeys.map((laneKey, i) => ({
                    key: `${view.key}#${i}`,
                    laneKeys: [laneKey],
                    triggerSpec: laneSpecs[i],
                })),
            ];
        } else {
            rows = [[{ key: view.key, laneKeys }]];
        }
        const totalPanes = rows.reduce((sum, r) => sum + r.length, 0);
        const hasGroupBar = !view.pianoroll && totalPanes > 1;

        const rowCount = rows.length;
        const headerHeight = hasGroupBar ? SCOPE_GROUP_BAR_HEIGHT : 0;
        const defaultTotalH = view.pianoroll
            ? rowCount * PIANOROLL_HEIGHT + (rowCount - 1) * splitGap
            : defaultScopeTotalHeight(rowCount, hasGroupBar);
        const minTotalH = view.pianoroll
            ? defaultTotalH
            : minScopeTotalHeight(rowCount, hasGroupBar);
        const maxTotalH = view.pianoroll
            ? defaultTotalH
            : maxScopeTotalHeight(rowCount, hasGroupBar);
        let currentTotalHeight = view.pianoroll
            ? defaultTotalH
            : clampScopeHeight(
                  view.height ?? defaultTotalH,
                  minTotalH,
                  maxTotalH,
              );
        const computeRowHeights = (totalH: number): number[] => {
            if (view.pianoroll) {
                return Array.from({ length: rowCount }, () => PIANOROLL_HEIGHT);
            }
            const remaining = Math.max(
                rowCount,
                totalH - headerHeight - (rowCount - 1) * splitGap,
            );
            const base = Math.floor(remaining / rowCount);
            const extra = remaining - base * rowCount;
            return Array.from(
                { length: rowCount },
                (_, r) => base + (r < extra ? 1 : 0),
            );
        };
        const initialRowHeights = computeRowHeights(currentTotalHeight);
        const zoneHeight = currentTotalHeight;

        const container = document.createElement('div');
        container.className = 'scope-view-zone';
        container.style.height = `${zoneHeight}px`;
        container.style.width = '100%';
        if (!view.pianoroll) {
            // Sit above Monaco's .view-lines layer so hover buttons and the
            // bottom resize handle receive pointer events cleanly.
            container.style.pointerEvents = 'auto';
            container.style.position = 'relative';
            container.style.zIndex = '10';
        }

        // Monaco owns the zone node's `display` and `width`, so layout lives on
        // an inner element. The zone spans the editor's scroll width, which a
        // long line widens past the visible area; the layout is pinned to the
        // visible content width instead.
        const layout = document.createElement('div');
        layout.style.width = `${layoutInfo.contentWidth}px`;
        layout.style.height = '100%';
        layout.style.position = 'relative';
        layout.style.display = 'flex';
        layout.style.flexDirection = 'column';
        layout.style.gap = hasGroupBar ? '0px' : `${splitGap}px`;
        container.appendChild(layout);
        zoneLayouts.push(layout);

        const groupBar = hasGroupBar
            ? (() => {
                  const formatTriggerLabel = (
                      specStr: string | undefined,
                      fallbackIdx: number,
                  ): string => {
                      if (specStr === "'L'" || specStr === "'R'") {
                          return specStr.slice(1, -1);
                      }
                      const tuple = specStr?.match(/^\[(\d+),\s*'([LR])'\]$/);
                      if (tuple) {
                          return `Lane ${tuple[1]} · ${tuple[2]}`;
                      }
                      if (specStr && /^\d+$/.test(specStr)) {
                          return `Lane ${specStr}`;
                      }
                      return `Lane ${fallbackIdx}`;
                  };
                  const triggerOptions: ScopeTriggerOption[] = [];
                  let paneIdx = 0;
                  for (const row of rows) {
                      for (const spec of row) {
                          const laneKey = spec.laneKeys[0];
                          if (!laneKey) {
                              paneIdx++;
                              continue;
                          }
                          triggerOptions.push({
                              label: formatTriggerLabel(
                                  spec.triggerSpec,
                                  paneIdx,
                              ),
                              laneKey,
                              spec: spec.triggerSpec ?? String(paneIdx),
                          });
                          paneIdx++;
                      }
                  }
                  const bar = createScopeGroupBar(
                      triggerOptions,
                      view.timebase,
                      view.range,
                      Boolean(view.rangeExplicit),
                      view.triggerSourceKey ?? null,
                  );
                  bar.onWriteTimebase = (tb) => {
                      writeScopeTimebase(view.decorationIndex, tb);
                  };
                  bar.onWriteRange = (rng) => {
                      writeScopeRange(view.decorationIndex, rng);
                  };
                  bar.onWriteAutoScale = (tb, rng, trig) => {
                      writeScopeAutoScale(view.decorationIndex, tb, rng, trig);
                  };
                  bar.onWriteTrigger = (trigVal) => {
                      writeScopeTrigger(view.decorationIndex, trigVal);
                  };
                  bar.onWriteTriggerSource = (triggerSpec) => {
                      writeScopeTriggerSource(
                          view.decorationIndex,
                          triggerSpec,
                      );
                  };
                  layout.appendChild(bar.root);
                  return bar;
              })()
            : null;

        const panesParent = hasGroupBar
            ? (() => {
                  const wrap = document.createElement('div');
                  wrap.style.display = 'flex';
                  wrap.style.flexDirection = 'column';
                  wrap.style.gap = `${splitGap}px`;
                  wrap.style.flex = '1 1 0';
                  wrap.style.minHeight = '0';
                  layout.appendChild(wrap);
                  return wrap;
              })()
            : layout;

        type RowGroup = {
            rowEl: HTMLElement | null;
            canvases: HTMLCanvasElement[];
            chromes: ScopeChrome[];
        };
        const rowGroups: RowGroup[] = [];
        const allCanvasKeys: string[] = [];

        rows.forEach((row, rowIdx) => {
            const colCount = row.length;
            const rowHeight = initialRowHeights[rowIdx];
            const seedWidth =
                (layoutInfo.contentWidth - (colCount - 1) * splitGap) /
                colCount;
            const rowEl =
                colCount > 1
                    ? (() => {
                          const el = document.createElement('div');
                          el.style.display = 'flex';
                          el.style.flexDirection = 'row';
                          el.style.gap = `${splitGap}px`;
                          el.style.width = '100%';
                          el.style.height = `${rowHeight}px`;
                          panesParent.appendChild(el);
                          return el;
                      })()
                    : null;
            const rowParent = rowEl ?? panesParent;
            const rowGroup: RowGroup = { canvases: [], chromes: [], rowEl };
            rowGroups.push(rowGroup);

            for (const spec of row) {
                // A roll draws its notes on a canvas inside HTML gutters; every
                // oscilloscope wraps its canvas with HTML gutters (and shared header bar when split).
                const rollChrome = view.pianoroll
                    ? createPianorollChrome(view.pianoroll.lanes)
                    : null;
                const scopeChrome = !view.pianoroll
                    ? createScopeChrome(
                          rowHeight,
                          colCount > 1,
                          view.timebase,
                          view.range,
                          Boolean(view.rangeExplicit),
                          spec.sideLabel,
                          !hasGroupBar,
                      )
                    : null;
                if (scopeChrome) {
                    scopeChrome.onWriteTimebase = (tb) => {
                        writeScopeTimebase(view.decorationIndex, tb);
                    };
                    scopeChrome.onWriteRange = (rng) => {
                        writeScopeRange(view.decorationIndex, rng);
                    };
                    scopeChrome.onWriteAutoScale = (tb, rng, trig) => {
                        writeScopeAutoScale(
                            view.decorationIndex,
                            tb,
                            rng,
                            trig,
                        );
                    };
                    scopeChrome.onWriteTrigger = (enabled) => {
                        writeScopeTrigger(view.decorationIndex, enabled);
                    };
                }
                const canvas =
                    rollChrome?.canvas ??
                    scopeChrome?.canvas ??
                    document.createElement('canvas');
                if (groupBar) {
                    linkScopeGroupBar(canvas, groupBar);
                }
                // Chrome wrappers size their own canvases.
                if (!rollChrome && !scopeChrome) {
                    if (colCount === 1) {
                        canvas.style.width = '100%';
                    } else {
                        canvas.style.flex = '1 1 0';
                        canvas.style.minWidth = '0';
                    }
                    canvas.style.height = `${rowHeight}px`;
                }
                canvas.dataset.scopeKey = spec.key;
                if (!view.pianoroll) {
                    canvas.dataset.scopeViewKey = view.key;
                    canvas.dataset.scopeRangeMin = String(view.range[0]);
                    canvas.dataset.scopeRangeMax = String(view.range[1]);
                    canvas.dataset.scopeLaneKeys = JSON.stringify(
                        spec.laneKeys,
                    );
                    if (view.rangeExplicit) {
                        canvas.dataset.scopeRangeExplicit = 'true';
                    }
                    if (view.triggerMode) {
                        canvas.dataset.scopeInitialTriggerMode =
                            view.triggerMode;
                    }
                    if (view.triggerThresholdVolts !== undefined) {
                        canvas.dataset.scopeInitialTriggerThreshold = String(
                            view.triggerThresholdVolts,
                        );
                    }
                    if (spec.triggerSpec !== undefined) {
                        canvas.dataset.scopeTriggerSpec = spec.triggerSpec;
                    }
                    if (view.triggerSourceKey) {
                        canvas.dataset.scopeInitialTriggerSource =
                            view.triggerSourceKey;
                    }
                }

                // Seed the backing store from the editor content width; the canvas
                // is still detached here so its own clientWidth is 0.
                // resizeCanvases() below re-syncs it to the real display size once
                // attached.
                canvas.width = Math.max(1, Math.floor(seedWidth * dpr));
                canvas.height = Math.max(
                    1,
                    Math.floor((rollChrome?.gridHeight ?? rowHeight) * dpr),
                );

                rowParent.appendChild(
                    rollChrome?.root ?? scopeChrome?.root ?? canvas,
                );

                rowGroup.canvases.push(canvas);
                if (scopeChrome) {
                    rowGroup.chromes.push(scopeChrome);
                }
                allCanvasKeys.push(spec.key);
                scopeCanvasMap.set(spec.key, canvas);
                onRegisterScopeCanvas?.(spec.key, canvas);
            }
        });

        const delegate: editor.IViewZone = {
            afterLineNumber: resolvedLine,
            domNode: container,
            heightInPx: zoneHeight,
            marginDomNode: undefined,
            suppressMouseDown: !view.pianoroll,
        };

        // Oscilloscope zones get a bottom drag handle to resize total height live
        // (keeping the shared header fixed and stretching all rows equally) and
        // commit `height` back into `.scope(...)` on release so dragging never
        // tears down the zone mid-stretch.
        if (!view.pianoroll) {
            const applyHeight = (nextTotalHeight: number) => {
                const clamped = clampScopeHeight(
                    nextTotalHeight,
                    minTotalH,
                    maxTotalH,
                );
                if (clamped === currentTotalHeight) {
                    return;
                }
                currentTotalHeight = clamped;
                const rowHeights = computeRowHeights(clamped);
                container.style.height = `${clamped}px`;
                const nextDpr =
                    typeof window !== 'undefined'
                        ? window.devicePixelRatio || 1
                        : 1;
                rowGroups.forEach((group, r) => {
                    const rowH = rowHeights[r];
                    if (group.rowEl) {
                        group.rowEl.style.height = `${rowH}px`;
                    }
                    for (const chrome of group.chromes) {
                        chrome.setHeight(rowH);
                    }
                    const nextBackingH = Math.max(
                        1,
                        Math.floor(rowH * nextDpr),
                    );
                    for (const canvas of group.canvases) {
                        canvas.style.height = `${rowH}px`;
                        if (canvas.height !== nextBackingH) {
                            canvas.height = nextBackingH;
                            // Redraw synchronously before paint so resizing never
                            // flashes a blank canvas frame.
                            scopeChromeOf(canvas)?.onResize?.();
                        }
                    }
                });
                delegate.heightInPx = clamped;
                const zoneId = viewZoneIds[zoneIndex];
                if (zoneId !== null && zoneId !== undefined) {
                    editor.changeViewZones((accessor) => {
                        accessor.layoutZone(zoneId);
                    });
                }
            };

            const resizeHandle = document.createElement('div');
            resizeHandle.className = 'scope-resize-handle';
            resizeHandle.title =
                'Drag to resize scope height (double-click to reset)';

            let activeMove: ((e: MouseEvent) => void) | null = null;
            let activeUp: (() => void) | null = null;

            const stopDrag = (flush: boolean) => {
                if (activeMove && typeof window !== 'undefined') {
                    window.removeEventListener('mousemove', activeMove);
                    activeMove = null;
                }
                if (activeUp && typeof window !== 'undefined') {
                    window.removeEventListener('mouseup', activeUp);
                    activeUp = null;
                }
                container.dataset.resizing = 'false';
                if (typeof document !== 'undefined' && document.body) {
                    document.body.style.cursor = '';
                }
                if (flush) {
                    writeScopeHeight(
                        view.decorationIndex,
                        currentTotalHeight,
                        minTotalH,
                        maxTotalH,
                        true,
                    );
                }
            };
            dragCleanups.push(() => stopDrag(false));

            resizeHandle.addEventListener?.('mousedown', (e: MouseEvent) => {
                if (e.button !== 0) {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                stopDrag(false);

                const startY = e.clientY;
                const startHeight = currentTotalHeight;
                let moved = false;

                container.dataset.resizing = 'true';
                if (typeof document !== 'undefined' && document.body) {
                    document.body.style.cursor = 'ns-resize';
                }

                activeMove = (moveEvent: MouseEvent) => {
                    const deltaY = moveEvent.clientY - startY;
                    const nextH = clampScopeHeight(
                        startHeight + deltaY,
                        minTotalH,
                        maxTotalH,
                    );
                    if (nextH !== currentTotalHeight) {
                        moved = true;
                        applyHeight(nextH);
                    }
                };
                activeUp = () => {
                    stopDrag(moved);
                };

                if (typeof window !== 'undefined') {
                    window.addEventListener('mousemove', activeMove);
                    window.addEventListener('mouseup', activeUp);
                }
            });

            resizeHandle.addEventListener?.('dblclick', (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                applyHeight(defaultTotalH);
                writeScopeHeight(
                    view.decorationIndex,
                    defaultTotalH,
                    minTotalH,
                    maxTotalH,
                    true,
                );
            });

            layout.appendChild(resizeHandle);
        }

        return {
            canvasKeys: allCanvasKeys,
            decorationIndex: view.decorationIndex,
            delegate,
        };
    });

    editor.changeViewZones((accessor) => {
        for (const { canvasKeys, decorationIndex, delegate } of zones) {
            viewZoneDelegates.push(delegate);
            viewZoneIds.push(delegate ? accessor.addZone(delegate) : null);
            viewCanvasKeys.push(canvasKeys);
            viewDecorationIndexes.push(decorationIndex);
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

                for (const key of viewCanvasKeys[i]) {
                    if (scopeCanvasMap.has(key)) {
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
            if (resized) {
                scopeChromeOf(canvas)?.onResize?.();
            }
        });
    };

    layoutListener = editor.onDidLayoutChange((info) => {
        for (const layout of zoneLayouts) {
            layout.style.width = `${info.contentWidth}px`;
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
