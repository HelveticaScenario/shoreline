import type { editor } from 'monaco-editor';
import type { ScopeView } from '../../types/editor';
import {
    SCOPE_SPLIT_GAP,
    clampScopeHeight,
} from '../../../shared/dsl/scopeConstants';
import { createPianorollChrome } from '../../app/pianoroll/pianorollChrome';
import {
    type ScopeChrome,
    createScopeChrome,
    createScopeGroupBar,
    linkScopeGroupBar,
    scopeChromeOf,
} from '../../app/scopeChrome';
import { createScopeResizeHandle } from './scopeResizeHandle';
import {
    scopePaneRows,
    scopeTriggerOptions,
    scopeZoneHeights,
} from './scopeZoneLayout';
import type { ScopeSourceWriter } from './scopeZoneSourceEdits';

/** What every zone of one `createScopeViewZones` call shares. */
export interface ScopeZoneContext {
    writer: ScopeSourceWriter;
    /** Visible content width (CSS px) when the zones are built. */
    initialWidth: number;
    dpr: number;
    /** Lay out this zone's view zone again after its height changed. */
    layoutZone: (zoneIndex: number) => void;
    /** Run on dispose: chrome teardown and live drags. */
    cleanups: (() => void)[];
    registerCanvas: (key: string, canvas: HTMLCanvasElement) => void;
}

export interface BuiltScopeZone {
    canvasKeys: string[];
    delegate: editor.IViewZone;
    /** Kept at the visible content width as the editor lays out. */
    layout: HTMLElement;
}

type RowGroup = {
    rowEl: HTMLElement | null;
    canvases: HTMLCanvasElement[];
    chromes: ScopeChrome[];
};

/** Build the view zone for `view` below line `afterLineNumber`. */
export function buildScopeZone(
    view: ScopeView,
    zoneIndex: number,
    afterLineNumber: number,
    ctx: ScopeZoneContext,
): BuiltScopeZone {
    const { dpr, initialWidth, writer } = ctx;
    const splitGap = SCOPE_SPLIT_GAP;
    const rows = scopePaneRows(view);
    const totalPanes = rows.reduce((sum, r) => sum + r.length, 0);
    const hasGroupBar = !view.pianoroll && totalPanes > 1;
    const heights = scopeZoneHeights(view, rows.length, hasGroupBar);
    let currentTotalHeight = heights.initialHeight;
    const initialRowHeights = heights.rowHeights(currentTotalHeight);

    const container = document.createElement('div');
    container.className = 'scope-view-zone';
    container.style.height = `${currentTotalHeight}px`;
    container.style.width = '100%';
    // Sit above Monaco's .view-lines layer so hover buttons, chord tooltips
    // and the bottom resize handle receive pointer events cleanly.
    container.style.pointerEvents = 'auto';
    container.style.position = 'relative';
    container.style.zIndex = '10';
    if (view.pianoroll) {
        // Clicks on a roll must not move the editor cursor.
        for (const type of ['mousedown', 'pointerdown']) {
            container.addEventListener(type, (e) => e.stopPropagation());
        }
    }

    // Monaco owns the zone node's `display` and `width`, so layout lives on
    // an inner element. The zone spans the editor's scroll width, which a
    // long line widens past the visible area; the layout is pinned to the
    // visible content width (minus the vertical scrollbar) instead.
    const layout = document.createElement('div');
    layout.style.width = `${initialWidth}px`;
    layout.style.height = '100%';
    layout.style.position = 'relative';
    layout.style.display = 'flex';
    layout.style.flexDirection = 'column';
    layout.style.gap = hasGroupBar ? '0px' : `${splitGap}px`;
    container.appendChild(layout);

    const groupBar = hasGroupBar
        ? createScopeGroupBar(
              scopeTriggerOptions(rows),
              view.timebase,
              view.range,
              Boolean(view.rangeExplicit),
              view.triggerSourceKey ?? null,
          )
        : null;
    if (groupBar) {
        groupBar.onWriteConfig = (patch) => {
            writer.writeConfig(view.decorationIndex, patch);
        };
        layout.appendChild(groupBar.root);
    }

    let panesParent = layout;
    if (hasGroupBar) {
        panesParent = document.createElement('div');
        panesParent.style.display = 'flex';
        panesParent.style.flexDirection = 'column';
        panesParent.style.gap = `${splitGap}px`;
        panesParent.style.flex = '1 1 0';
        panesParent.style.minHeight = '0';
        layout.appendChild(panesParent);
    }

    const rowGroups: RowGroup[] = [];
    const canvasKeys: string[] = [];

    rows.forEach((row, rowIdx) => {
        const colCount = row.length;
        const rowHeight = initialRowHeights[rowIdx];
        const seedWidth = (initialWidth - (colCount - 1) * splitGap) / colCount;
        let rowEl: HTMLElement | null = null;
        if (colCount > 1) {
            rowEl = document.createElement('div');
            rowEl.style.display = 'flex';
            rowEl.style.flexDirection = 'row';
            rowEl.style.gap = `${splitGap}px`;
            rowEl.style.width = '100%';
            rowEl.style.height = `${rowHeight}px`;
            panesParent.appendChild(rowEl);
        }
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
                ctx.cleanups.push(() => scopeChrome.dispose());
                if (!hasGroupBar) {
                    scopeChrome.onWriteConfig = (patch) => {
                        writer.writeConfig(view.decorationIndex, patch);
                    };
                }
            }
            const canvas = rollChrome ? rollChrome.canvas : scopeChrome!.canvas;
            if (groupBar) {
                linkScopeGroupBar(canvas, groupBar);
            }
            canvas.dataset.scopeKey = spec.key;
            if (!view.pianoroll) {
                canvas.dataset.scopeViewKey = view.key;
                canvas.dataset.scopeLaneKeys = JSON.stringify(spec.laneKeys);
            }

            // Seed the backing store from the editor content width; the canvas
            // is still detached here so its own clientWidth is 0. The caller
            // re-syncs it to the real display size once attached.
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
            canvasKeys.push(spec.key);
            ctx.registerCanvas(spec.key, canvas);
        }
    });

    const delegate: editor.IViewZone = {
        afterLineNumber,
        domNode: container,
        heightInPx: currentTotalHeight,
        marginDomNode: undefined,
        suppressMouseDown: !view.pianoroll,
    };

    // Oscilloscope zones resize their total height live, keeping the shared
    // header fixed and stretching all rows equally.
    if (!view.pianoroll) {
        const applyHeight = (nextTotalHeight: number) => {
            const clamped = clampScopeHeight(
                nextTotalHeight,
                heights.minHeight,
                heights.maxHeight,
            );
            if (clamped === currentTotalHeight) {
                return;
            }
            currentTotalHeight = clamped;
            const rowHeights = heights.rowHeights(clamped);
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
                const nextBackingH = Math.max(1, Math.floor(rowH * nextDpr));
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
            ctx.layoutZone(zoneIndex);
        };

        const handle = createScopeResizeHandle({
            applyHeight,
            commitHeight: (height) =>
                writer.writeHeight(
                    view.decorationIndex,
                    height,
                    heights.minHeight,
                    heights.maxHeight,
                ),
            container,
            currentHeight: () => currentTotalHeight,
            defaultHeight: heights.defaultHeight,
            maxHeight: heights.maxHeight,
            minHeight: heights.minHeight,
        });
        ctx.cleanups.push(handle.cancel);
        layout.appendChild(handle.element);
    }

    return { canvasKeys, delegate, layout };
}
