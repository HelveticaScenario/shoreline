/**
 * The two sinks of a panel gesture: the running module and the call's code,
 * each written at most once per animation frame while a control moves. A
 * gesture's end flushes the code and closes its one undo step.
 */
import type { editor } from 'monaco-editor';

import {
    dialectForPath,
    type CodeStyle,
    type PatchDialect,
    type SourceEditResult,
    type SourceSpan,
} from '@shoreline/lang';

import {
    type EditGesture,
    gestureOn,
    type LiteralWrite,
} from '../app/editGesture';
import { cancelFrame, scheduleFrame } from '../app/frameTask';
import { applyParamOps, paramOps } from '../../shared/paramOps';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { SetModuleParam } from '../electronAPI';
import {
    clearLocalControlsDiverged,
    commitSessionControl,
    encodeSessionRelPos,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    modelUriToSessionBufferPath,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import type { ChangePhase } from './gestures';
import type { PanelDef } from './panelSetup';
import type { AnchoredSetup, ZonedPanel } from './zoneHost';

export interface WritablePanel extends ZonedPanel {
    def: PanelDef;
    params: object;
    /** The panel's record of its module's params in the engine (null until
     *  the panel is committed); each edit sends only what differs from it. */
    engineParams: object | null;
    notice: string | null;
    /** Values awaiting the next frame's write. */
    pendingCode: Map<unknown, unknown>;
    /** The code write waiting for the next frame. */
    codeFrame: number | null;
    /** The open gesture on the call's code. */
    gesture: EditGesture | null;
    engineFrame: number | null;
}

/** A panel nothing has been written or shown for. */
export function blankPanel() {
    return {
        codeFrame: null,
        engineFrame: null,
        engineParams: null,
        gesture: null,
        index: 0,
        notice: null,
        zone: null,
    };
}

/** What a panel's operations need from their owner. */
export interface PanelContext<P> {
    readonly setup: AnchoredSetup | null;
    readonly codeStyle: CodeStyle | null;
    readonly editor: editor.IStandaloneCodeEditor | null;
    setModuleParam: SetModuleParam;
    render(panel: P): void;
}

/** Computes an edit of the panel's call, which is at `anchor`. */
export type ComputeEdit = (
    source: string,
    anchor: number,
    layout: CodeStyle,
    dialect: PatchDialect,
) => SourceEditResult;

export interface SessionPanelAnchor {
    bufferPath: string;
    anchorOffset: number;
    anchorRelPos?: number[];
}

/** How one kind of panel writes. */
interface PanelKind<P, W extends LiteralWrite> {
    moduleType: string;
    /** The notice for code the panel cannot write. */
    unsupported: string;
    /** The literals that write the panel's pending code. */
    pendingWrites(panel: P): W[];
    /** Where the call at `anchor` holds each of `writes` as a literal. */
    locate(
        panel: P,
        writes: readonly W[],
        source: string,
        anchor: number,
        dialect: PatchDialect,
    ): ReadonlyMap<string, SourceSpan>;
    /** Writes a value the call does not hold as a literal. */
    insert(panel: P, write: W): ComputeEdit;
    /** Last edits of the open gesture. */
    finish?(ctx: PanelContext<P>, panel: P): void;
    /** The panel's list has another shape. */
    restructured?(ctx: PanelContext<P>, panel: P): void;
    /** Build a host-serialized semantic commit for mouse-up in multiplayer. */
    toSessionCommit?(
        panel: P,
        writes: readonly W[],
        anchor: SessionPanelAnchor,
    ): SemanticControlIntent | null;
}

/** Whether the panel can write its call's code: the call is its own, and
 *  the editor shows a model. */
export function editable<P extends WritablePanel>(
    ctx: PanelContext<P>,
    panel: P,
): boolean {
    return panel.def.sourceLocation !== undefined && ctx.setup?.model != null;
}

/** Drop scheduled work. */
export function cancelFrames(panel: WritablePanel): void {
    cancelFrame(panel, 'codeFrame');
    cancelFrame(panel, 'engineFrame');
}

/** Where `index` is in a list that lost element `removed`, if it is still in. */
export function indexAfterRemoval(
    index: number | null,
    removed: number,
): number | null {
    if (index === null || index === removed) {
        return null;
    }
    return index > removed ? index - 1 : index;
}

function endGesture(panel: WritablePanel): void {
    panel.gesture?.end();
    panel.gesture = null;
}

/** The panel's open gesture, or a new one; null when there is no model. */
function gestureOf<P extends WritablePanel>(
    ctx: PanelContext<P>,
    panel: P,
): EditGesture | null {
    const model = ctx.setup?.model;
    if (!model || model.isDisposed()) {
        return null;
    }
    panel.gesture = gestureOn(panel.gesture, model, ctx.editor);
    return panel.gesture;
}

/** The offset of the panel's call, or null when its anchor is gone. */
function callAnchor<P extends WritablePanel>(
    ctx: PanelContext<P>,
    panel: P,
    model: editor.ITextModel,
): number | null {
    const range = ctx.setup?.decorations?.getRange(panel.index);
    return range && !range.isEmpty()
        ? model.getOffsetAt(range.getStartPosition())
        : null;
}

/** How the panels of one kind reach the running module and the code. */
export class PanelWriter<
    P extends WritablePanel,
    W extends LiteralWrite = LiteralWrite,
> {
    readonly notices;
    /** Tracks panels whose live audio moved during an active session drag. */
    private readonly liveDirtyPanels = new WeakSet<WritablePanel>();

    constructor(private readonly kind: PanelKind<P, W>) {
        this.notices = {
            missing: 'call not found in the code — run to resync',
            skipped: 'non-literal values stay live only',
            stale: 'code changed by hand — run to resync',
            unsupported: kind.unsupported,
        };
    }

    private sendEngine(ctx: PanelContext<P>, panel: P): void {
        const { moduleType } = this.kind;
        const ops = paramOps(panel.engineParams, panel.params);
        if (ops.length === 0) {
            return;
        }
        panel.engineParams = applyParamOps(panel.engineParams, ops) as object;
        ctx.setModuleParam(panel.def.moduleId, moduleType, ops).catch((err) => {
            console.error(`${moduleType} panel update failed:`, err);
        });
    }

    /** Send the engine edit waiting for the next frame, if any. */
    sendPendingEngine(ctx: PanelContext<P>, panel: P): void {
        if (panel.engineFrame !== null) {
            this.sendEngineNow(ctx, panel);
        }
    }

    scheduleEngine(ctx: PanelContext<P>, panel: P): void {
        scheduleFrame(panel, 'engineFrame', () => this.sendEngine(ctx, panel));
    }

    sendEngineNow(ctx: PanelContext<P>, panel: P): void {
        cancelFrame(panel, 'engineFrame');
        this.sendEngine(ctx, panel);
    }

    /** Discard any buffered session drag state without committing or broadcasting. */
    discardPending(panel: P): void {
        cancelFrame(panel, 'codeFrame');
        panel.pendingCode.clear();
        this.liveDirtyPanels.delete(panel);
    }

    /** Write pending code now; `end` closes the undo step. */
    flush(ctx: PanelContext<P>, panel: P, end: boolean): void {
        cancelFrame(panel, 'codeFrame');
        const sessionBuf = this.sessionBufferPath(ctx);
        if (sessionBuf !== null) {
            if (!end) {
                return;
            }
            const writes = this.kind.pendingWrites(panel);
            panel.pendingCode.clear();
            const hadLiveDrag = this.liveDirtyPanels.delete(panel);
            if (hadLiveDrag) {
                this.sendEngineNow(ctx, panel);
                this.broadcastPanelParams(sessionBuf, panel);
                clearLocalControlsDiverged();
            }
            if (writes.length === 0 || !this.kind.toSessionCommit) {
                return;
            }
            const target = this.sessionAnchor(ctx, panel, sessionBuf);
            if (!target) {
                panel.notice = this.notices.missing;
                ctx.render(panel);
                return;
            }
            const intent = this.kind.toSessionCommit(panel, writes, target);
            if (intent) {
                void commitSessionControl(intent).then((res) => {
                    if (
                        !res.applied &&
                        res.reason &&
                        res.reason !== 'no-change'
                    ) {
                        panel.notice =
                            res.reason === 'missing'
                                ? this.notices.missing
                                : this.notices.stale;
                        ctx.render(panel);
                    }
                });
            }
            return;
        }
        const writes = this.kind.pendingWrites(panel);
        panel.pendingCode.clear();
        const gesture = writes.length > 0 ? gestureOf(ctx, panel) : null;
        gesture?.writeLiterals(
            writes,
            (source) => {
                const anchor = callAnchor(ctx, panel, gesture.model);
                return anchor === null
                    ? new Map()
                    : this.kind.locate(
                          panel,
                          writes,
                          source,
                          anchor,
                          dialectForPath(gesture.model.uri?.toString()),
                      );
            },
            (write) =>
                this.applyEdit(
                    ctx,
                    panel,
                    this.kind.insert(panel, write),
                    true,
                ),
        );
        if (end) {
            this.kind.finish?.(ctx, panel);
            endGesture(panel);
        }
    }

    /**
     * Compute an edit at the panel's anchor and apply it, recording a notice
     * when the code can't take it. The edit is a gesture of its own, or part
     * of the open one when `inGesture`. Returns whether the code now holds
     * the change.
     */
    applyEdit(
        ctx: PanelContext<P>,
        panel: P,
        compute: ComputeEdit,
        inGesture = false,
        sessionIntent?: (
            anchor: SessionPanelAnchor,
        ) => SemanticControlIntent | null,
    ): boolean {
        const sessionBuf = this.sessionBufferPath(ctx);
        if (sessionBuf !== null) {
            const target = this.sessionAnchor(ctx, panel, sessionBuf);
            if (!target) {
                panel.notice = this.notices.missing;
                return false;
            }
            if (!sessionIntent) {
                return false;
            }
            const model = ctx.setup?.model;
            if (model && !model.isDisposed() && ctx.codeStyle) {
                const check = compute(
                    model.getValue(),
                    target.anchorOffset,
                    ctx.codeStyle,
                    dialectForPath(model.uri?.toString()),
                );
                if (!check.ok) {
                    panel.notice = this.notices[check.reason];
                    return false;
                }
            }
            const intent = sessionIntent(target);
            if (intent) {
                void commitSessionControl(intent).then((res) => {
                    if (
                        !res.applied &&
                        res.reason &&
                        res.reason !== 'no-change'
                    ) {
                        panel.notice =
                            res.reason === 'missing'
                                ? this.notices.missing
                                : this.notices.stale;
                        ctx.render(panel);
                    }
                });
                return true;
            }
            return false;
        }
        const gesture = gestureOf(ctx, panel);
        if (!ctx.codeStyle || !gesture) {
            return false;
        }
        const anchor = callAnchor(ctx, panel, gesture.model);
        if (anchor === null) {
            panel.notice = this.notices.missing;
            return false;
        }
        const result = compute(
            gesture.model.getValue(),
            anchor,
            ctx.codeStyle,
            dialectForPath(gesture.model.uri?.toString()),
        );
        if (!result.ok) {
            panel.notice = this.notices[result.reason];
            return false;
        }
        if (result.edit) {
            gesture.write(result.edit);
            if (!inGesture) {
                endGesture(panel);
            }
        }
        return true;
    }

    /**
     * Apply a change of the panel's list to the code first when the panel can
     * edit it; the engine follows only once the code holds the change.
     */
    structural(
        ctx: PanelContext<P>,
        panel: P,
        compute: ComputeEdit,
        apply: () => void,
        sessionIntent?: (
            anchor: SessionPanelAnchor,
        ) => SemanticControlIntent | null,
    ): void {
        const sessionBuf = this.sessionBufferPath(ctx);
        if (sessionBuf !== null) {
            this.flush(ctx, panel, true);
            if (editable(ctx, panel)) {
                const ok = this.applyEdit(
                    ctx,
                    panel,
                    compute,
                    false,
                    sessionIntent,
                );
                if (!ok) {
                    ctx.render(panel);
                    return;
                }
            }
            apply();
            this.kind.restructured?.(ctx, panel);
            this.sendEngineNow(ctx, panel);
            this.broadcastPanelParams(sessionBuf, panel);
            ctx.render(panel);
            return;
        }
        this.flush(ctx, panel, true);
        if (!editable(ctx, panel) || this.applyEdit(ctx, panel, compute)) {
            apply();
            this.kind.restructured?.(ctx, panel);
            this.sendEngineNow(ctx, panel);
        }
        ctx.render(panel);
    }

    /**
     * After a drag's change: the engine on the next frame when it changed
     * what plays, and the code on the next frame, or now on `commit`.
     */
    gestureEdited(
        ctx: PanelContext<P>,
        panel: P,
        phase: ChangePhase,
        changed: boolean,
    ): void {
        if (changed) {
            this.scheduleEngine(ctx, panel);
        }
        if (this.sessionBufferPath(ctx) !== null) {
            if (changed) {
                this.liveDirtyPanels.add(panel);
                markLocalControlsDiverged();
            }
            if (phase === 'commit') {
                if (editable(ctx, panel)) {
                    this.flush(ctx, panel, true);
                } else if (this.liveDirtyPanels.delete(panel)) {
                    this.sendEngineNow(ctx, panel);
                    const sessionBuf = this.sessionBufferPath(ctx);
                    if (sessionBuf !== null) {
                        this.broadcastPanelParams(sessionBuf, panel);
                    }
                    clearLocalControlsDiverged();
                }
            }
            ctx.render(panel);
            return;
        }
        if (editable(ctx, panel)) {
            if (phase === 'commit') {
                this.flush(ctx, panel, true);
            } else {
                scheduleFrame(panel, 'codeFrame', () =>
                    this.flush(ctx, panel, false),
                );
            }
        }
        ctx.render(panel);
    }

    private broadcastPanelParams(bufferPath: string, panel: P): void {
        const raw = panel.params as Record<string, unknown>;
        if (this.kind.moduleType === '$eq') {
            if (!Array.isArray(raw.sections)) {
                return;
            }
            sendSessionLiveControl({
                bufferPath,
                kind: 'inlinePanel',
                panelIndex: panel.index,
                panelKind: 'eq',
                params: { sections: structuredClone(raw.sections) },
            });
            return;
        }
        if (this.kind.moduleType === '$keyframes') {
            if (!Array.isArray(raw.keyframes)) {
                return;
            }
            const params: Record<string, unknown> = {
                keyframes: structuredClone(raw.keyframes),
            };
            if (typeof raw.wrap === 'boolean') {
                params.wrap = raw.wrap;
            }
            sendSessionLiveControl({
                bufferPath,
                kind: 'inlinePanel',
                panelIndex: panel.index,
                panelKind: 'keyframes',
                params,
            });
        }
    }

    private sessionBufferPath(ctx: PanelContext<P>): string | null {
        if (!isInMultiplayerSession()) {
            return null;
        }
        const model = ctx.setup?.model;
        if (!model || model.isDisposed()) {
            return null;
        }
        return modelUriToSessionBufferPath(model.uri);
    }

    private sessionAnchor(
        ctx: PanelContext<P>,
        panel: P,
        bufferPath: string,
    ): SessionPanelAnchor | null {
        const model = ctx.setup?.model;
        if (!model || model.isDisposed()) {
            return null;
        }
        const anchorOffset = callAnchor(ctx, panel, model);
        if (anchorOffset === null) {
            return null;
        }
        return {
            anchorOffset,
            anchorRelPos: encodeSessionRelPos(bufferPath, anchorOffset),
            bufferPath,
        };
    }
}
