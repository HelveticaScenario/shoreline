/**
 * The two sinks of a panel gesture: the running module (at most one
 * single-module update per animation frame) and the call's literals in the
 * code (throttled while a control moves, flushed when the gesture ends, one
 * undo step per gesture).
 */
import type { editor } from 'monaco-editor';

import type { CodeStyle } from '../dsl/listEdits';
import type { SourceEditResult } from './sourceEdit';
import type { AnchoredSetup, ZonedPanel } from './zoneHost';

/** Interval between source writes while a control is moving. */
const CODE_WRITE_INTERVAL_MS = 150;

export interface WritablePanel extends ZonedPanel {
    notice: string | null;
    codeTimer: number | null;
    lastCodeWrite: number;
    engineFrame: number | null;
}

/** What a panel's writes need from their owner. */
export interface WriterContext {
    readonly setup: AnchoredSetup | null;
    readonly codeStyle: CodeStyle | null;
    readonly editor: editor.IStandaloneCodeEditor | null;
}

/** What a panel shows when the code can't take an edit. */
export interface EditNotices {
    missing: string;
    skipped: string;
    stale: string;
    unsupported: string;
}

/** Every panel kind's notices; only what `unsupported` code is differs. */
export function panelNotices(
    unsupported: string,
): EditNotices & { queued: string } {
    return {
        missing: 'call not found in the code — run to resync',
        queued: 'edited while the patch was queued — run to resync',
        skipped: 'non-literal values stay live only',
        stale: 'code changed by hand — run to resync',
        unsupported,
    };
}

/** Whether the panel can write its call's code: the call is its own, and
 *  the editor shows a model. */
export function editable(
    ctx: WriterContext,
    panel: { def: { sourceLocation?: unknown } },
): boolean {
    return panel.def.sourceLocation !== undefined && ctx.setup?.model != null;
}

export function scheduleEngine(panel: WritablePanel, send: () => void): void {
    if (panel.engineFrame !== null) {
        return;
    }
    panel.engineFrame = requestAnimationFrame(() => {
        panel.engineFrame = null;
        send();
    });
}

export function sendEngineNow(panel: WritablePanel, send: () => void): void {
    if (panel.engineFrame !== null) {
        cancelAnimationFrame(panel.engineFrame);
        panel.engineFrame = null;
    }
    send();
}

/** Run `flush` now if the last write is old enough, else once it is. */
export function scheduleCode(panel: WritablePanel, flush: () => void): void {
    if (panel.codeTimer !== null) {
        return;
    }
    const elapsed = performance.now() - panel.lastCodeWrite;
    if (elapsed >= CODE_WRITE_INTERVAL_MS) {
        flush();
        return;
    }
    panel.codeTimer = window.setTimeout(() => {
        panel.codeTimer = null;
        flush();
    }, CODE_WRITE_INTERVAL_MS - elapsed);
}

export function cancelCodeTimer(panel: WritablePanel): void {
    if (panel.codeTimer !== null) {
        window.clearTimeout(panel.codeTimer);
        panel.codeTimer = null;
    }
}

/** Drop scheduled work; a pending engine send is superseded by the patch
 *  being committed. */
export function cancelTimers(panel: WritablePanel): void {
    cancelCodeTimer(panel);
    if (panel.engineFrame !== null) {
        cancelAnimationFrame(panel.engineFrame);
        panel.engineFrame = null;
    }
}

/**
 * Compute an edit at the panel's anchor and apply it, recording a notice
 * when the code can't take it. Returns whether the code now holds the
 * change.
 */
export function applyEdit<Skipped>(
    ctx: WriterContext,
    panel: WritablePanel,
    notices: EditNotices,
    compute: (
        source: string,
        anchor: number,
        layout: CodeStyle,
    ) => SourceEditResult<Skipped>,
    closeUndo = true,
): boolean {
    const model = ctx.setup?.model;
    const range = ctx.setup?.decorations?.getRange(panel.index);
    if (!ctx.codeStyle || !model || model.isDisposed()) {
        return false;
    }
    if (!range || range.isEmpty()) {
        panel.notice = notices.missing;
        return false;
    }
    const anchor = model.getOffsetAt(range.getStartPosition());
    const result = compute(model.getValue(), anchor, ctx.codeStyle);
    if (!result.ok) {
        panel.notice = notices[result.reason];
        return false;
    }
    if (result.skipped.length > 0) {
        panel.notice = notices.skipped;
    }
    if (!result.edit) {
        return result.skipped.length === 0;
    }
    const start = model.getPositionAt(result.edit.start);
    const end = model.getPositionAt(result.edit.end);
    const ed = ctx.editor;
    const visible = ed !== null && ed.getModel() === model;
    const selections = visible ? (ed.getSelections() ?? []) : [];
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
                text: result.edit.text,
            },
        ],
        () => (visible ? selections : null),
    );
    if (closeUndo) {
        model.pushStackElement();
    }
    return true;
}
