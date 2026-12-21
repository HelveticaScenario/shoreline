import type { editor } from 'monaco-editor';
import type { ScopeView } from '../../types/editor';
import {
    SCOPE_SPLIT_GAP,
    clampScopeHeight,
} from '../../../shared/dsl/scopeConstants';
import { createPianorollChrome } from '../../app/pianoroll/pianorollChrome';
import type { ScopeCanvasRegistration } from '../../app/scopeCanvases';
import { ScopeChrome } from '../../app/scopeChrome';
import { ScopeGroupBar } from '../../app/scopeGroupBar';
import type { ScopeZoneHeight } from '../../app/scopeViewState';
import { createScopeResizeHandle } from './scopeResizeHandle';
import {
    scopePaneRows,
    scopeTriggerOptions,
    scopeZoneHeights,
} from './scopeZoneLayout';
import type { ScopeConfigWriter } from './scopeZoneSourceEdits';

/** What every zone of one `createScopeViewZones` call shares. */
export interface ScopeZoneContext {
    writer: ScopeConfigWriter;
    /** Visible content width (CSS px) when the zones are built. */
    initialWidth: number;
    dpr: number;
    registerCanvas: (
        key: string,
        registration: ScopeCanvasRegistration,
    ) => void;
}

export interface BuiltScopeZone {
    canvasKeys: string[];
    cleanups: (() => void)[];
    delegate: editor.IViewZone;
    /** Kept at the visible content width as the editor lays out. */
    layout: HTMLElement;
}

type RowGroup = {
    rowEl: HTMLElement | null;
    chromes: ScopeChrome[];
};

/** Build the view zone for `view` below line `afterLineNumber`. */
export function buildScopeZone(
    view: ScopeView,
    afterLineNumber: number,
    layoutSelf: () => void,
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
        ? new ScopeGroupBar({
              initialRange: view.range,
              initialTimebase: view.timebase,
              initialTriggerSourceKey: view.triggerSourceKey ?? null,
              rangeExplicit: Boolean(view.rangeExplicit),
              triggerOptions: scopeTriggerOptions(rows),
          })
        : null;

    let panesParent = layout;
    if (groupBar) {
        layout.appendChild(groupBar.root);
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
    const cleanups: (() => void)[] = [];
    if (groupBar) {
        cleanups.push(() => groupBar.dispose());
    }
    // Registered once the zone can resize, so a registration may apply the
    // height its view keeps.
    const registrations: [string, ScopeCanvasRegistration][] = [];
    const zoneHeight: ScopeZoneHeight = { apply: () => {}, onCommit: null };
    const onWriteConfig = !view.pianoroll
        ? (patch: Parameters<ScopeConfigWriter>[1]) =>
              writer(view.decorationIndex, patch)
        : undefined;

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
        const rowGroup: RowGroup = { chromes: [], rowEl };
        rowGroups.push(rowGroup);

        for (const spec of row) {
            if (view.pianoroll) {
                const rollChrome = createPianorollChrome(view.pianoroll.lanes);
                const canvas = rollChrome.canvas;
                canvas.width = Math.max(1, Math.floor(seedWidth * dpr));
                canvas.height = Math.max(
                    1,
                    Math.floor(rollChrome.gridHeight * dpr),
                );
                rowParent.appendChild(rollChrome.root);
                canvasKeys.push(spec.key);
                registrations.push([spec.key, { canvas, kind: 'pianoroll' }]);
                continue;
            }

            const scopeChrome = new ScopeChrome({
                flex: colCount > 1,
                groupBar,
                heightPx: rowHeight,
                initialRange: view.range,
                initialTimebase: view.timebase,
                onWriteConfig,
                rangeExplicit: Boolean(view.rangeExplicit),
                sideLabel: spec.sideLabel,
            });
            cleanups.push(() => scopeChrome.dispose());
            const canvas = scopeChrome.canvas;
            // Seed the backing store from the editor content width; the canvas
            // is still detached here so its own clientWidth is 0. The caller
            // re-syncs it to the real display size once attached.
            canvas.width = Math.max(1, Math.floor(seedWidth * dpr));
            canvas.height = Math.max(1, Math.floor(rowHeight * dpr));

            rowParent.appendChild(scopeChrome.root);
            rowGroup.chromes.push(scopeChrome);
            canvasKeys.push(spec.key);
            registrations.push([
                spec.key,
                {
                    canvas,
                    chrome: scopeChrome,
                    groupBar,
                    kind: 'oscilloscope',
                    laneKeys: spec.laneKeys,
                    viewKey: view.key,
                    zoneHeight,
                },
            ]);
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
                const nextBackingH = Math.max(1, Math.floor(rowH * nextDpr));
                for (const chrome of group.chromes) {
                    chrome.setHeight(rowH);
                    if (chrome.canvas.height !== nextBackingH) {
                        chrome.canvas.height = nextBackingH;
                        // Redraw synchronously before paint so resizing never
                        // flashes a blank canvas frame.
                        chrome.onResize?.();
                    }
                }
            });
            delegate.heightInPx = clamped;
            layoutSelf();
        };
        zoneHeight.apply = applyHeight;

        const handle = createScopeResizeHandle({
            applyHeight,
            commitHeight: (height) => {
                writer(view.decorationIndex, { height });
                zoneHeight.onCommit?.(height);
            },
            container,
            currentHeight: () => currentTotalHeight,
            defaultHeight: heights.defaultHeight,
            maxHeight: heights.maxHeight,
            minHeight: heights.minHeight,
        });
        cleanups.push(handle.cancel);
        layout.appendChild(handle.element);
    }

    for (const [key, registration] of registrations) {
        ctx.registerCanvas(key, registration);
    }

    return { canvasKeys, cleanups, delegate, layout };
}
