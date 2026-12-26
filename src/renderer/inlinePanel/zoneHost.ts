/**
 * Places each panel in a Monaco view zone after its call's last line,
 * following edits, hiding while another model is shown, and keeping the
 * editor's own mouse handling and context menu off the panel.
 */
import { type Root, createRoot } from 'react-dom/client';
import type { editor } from 'monaco-editor';

import type { ModelRanges } from '../app/modelAnchors';

export interface Zone {
    id: string;
    delegate: editor.IViewZone;
    root: Root;
}

/** A panel as the host places it. */
export interface ZonedPanel {
    /** Index into the setup's decorations. */
    index: number;
    zone: Zone | null;
}

/** Where a run's panels sit: one tracked call range per panel. */
export interface AnchoredSetup {
    readonly model: editor.ITextModel | null;
    decorations: ModelRanges | null;
}

export interface ZoneStyle {
    /** The zone's height; the panel fills exactly this. */
    height: number;
    className: string;
}

/** The after-line for a panel's zone, or null when it has no anchor. */
function zoneLine(
    ed: editor.IStandaloneCodeEditor,
    setup: AnchoredSetup | null,
    panel: ZonedPanel,
): number | null {
    if (
        !setup?.model ||
        setup.model.isDisposed() ||
        ed.getModel() !== setup.model
    ) {
        return null;
    }
    const range = setup.decorations?.getRange(panel.index);
    return range && !range.isEmpty() ? range.endLineNumber : null;
}

function createZoneDom(className: string): HTMLElement {
    const dom = document.createElement('div');
    dom.className = className;
    // Above Monaco's .view-lines layer, or clicks move the cursor.
    Object.assign(dom.style, {
        pointerEvents: 'auto',
        position: 'relative',
        zIndex: '10',
    });
    for (const type of ['mousedown', 'pointerdown']) {
        dom.addEventListener(type, (e) => e.stopPropagation());
    }
    // The editor's context menu never opens over the panel; the panel's own
    // right-click gestures are React handlers on this same element, so they
    // still run.
    dom.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
    });
    return dom;
}

function unmountZone(zone: Zone): void {
    // Unmounting synchronously inside a React commit warns; defer it.
    queueMicrotask(() => zone.root.unmount());
}

/**
 * Add, move, or remove zones to match the anchors. Returns the panels that
 * gained a zone (they need a first render), or null when nothing changed.
 */
export function syncZones<P extends ZonedPanel>(
    ed: editor.IStandaloneCodeEditor,
    setup: AnchoredSetup | null,
    panels: Iterable<P>,
    style: ZoneStyle,
): P[] | null {
    const wanted = [...panels].map((panel) => ({
        line: zoneLine(ed, setup, panel),
        panel,
    }));
    const changed = wanted.some(({ line, panel }) =>
        line === null
            ? panel.zone !== null
            : panel.zone?.delegate.afterLineNumber !== line,
    );
    if (!changed) {
        return null;
    }
    const added: P[] = [];
    ed.changeViewZones((accessor) => {
        for (const { line, panel } of wanted) {
            if (line === null) {
                if (panel.zone) {
                    accessor.removeZone(panel.zone.id);
                    unmountZone(panel.zone);
                    panel.zone = null;
                }
                continue;
            }
            if (panel.zone) {
                if (panel.zone.delegate.afterLineNumber !== line) {
                    panel.zone.delegate.afterLineNumber = line;
                    accessor.layoutZone(panel.zone.id);
                }
                continue;
            }
            const dom = createZoneDom(style.className);
            const delegate: editor.IViewZone = {
                afterLineNumber: line,
                domNode: dom,
                heightInPx: style.height,
                suppressMouseDown: true,
            };
            panel.zone = {
                delegate,
                id: accessor.addZone(delegate),
                root: createRoot(dom),
            };
            added.push(panel);
        }
    });
    if (added.length > 0) {
        sizeZones(ed, added);
    }
    return added;
}

/**
 * Pin each zone to the visible text area: a view zone otherwise spans the
 * widest line, pushing the panel's right side out of view.
 */
export function sizeZones(
    ed: editor.IStandaloneCodeEditor,
    panels: Iterable<ZonedPanel>,
): void {
    const layout = ed.getLayoutInfo();
    const width = Math.max(
        0,
        layout.width - layout.contentLeft - layout.verticalScrollbarWidth,
    );
    for (const panel of panels) {
        if (panel.zone) {
            panel.zone.delegate.domNode.style.width = `${width}px`;
        }
    }
}

export function removeZone(
    ed: editor.IStandaloneCodeEditor | null,
    panel: ZonedPanel,
): void {
    if (!panel.zone) {
        return;
    }
    const zone = panel.zone;
    panel.zone = null;
    try {
        ed?.changeViewZones((accessor) => accessor.removeZone(zone.id));
    } catch {
        // The editor is already disposed, taking its zones with it.
    }
    unmountZone(zone);
}
