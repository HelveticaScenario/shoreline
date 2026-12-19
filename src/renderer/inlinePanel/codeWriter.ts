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
import { syncCommittedControlIntent } from '../app/slotRunState';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import { applyParamOps, paramOps } from '../../shared/paramOps';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { SetModuleParam } from '../electronAPI';
import {
    applySessionCodePreview,
    clearLocalControlsDiverged,
    commitSessionControl,
    encodeSessionRelPos,
    getSessionModelText,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    modelUriToBufferId,
    modelUriToSessionBufferPath,
    resyncSessionModel,
    sendSessionLiveControl,
    syncLocalPreviewToYjs,
} from '../session/sessionBridge';

/** Minimum interval between live best-effort inline panel updates streamed to peers (~30 Hz). */
const LIVE_PANEL_THROTTLE_MS = 33;

type InlinePanelPreviewIntent = Extract<
    SemanticControlIntent,
    { kind: 'eq' | 'keyframes' }
>;

function asInlinePreviewIntent(
    intent: SemanticControlIntent | null,
): InlinePanelPreviewIntent | undefined {
    return intent && (intent.kind === 'eq' || intent.kind === 'keyframes')
        ? intent
        : undefined;
}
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
        isPreview?: boolean,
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
    /** Tracks panels currently previewing uncommitted edits directly in Monaco. */
    private readonly previewingPanels = new WeakMap<WritablePanel, string>();
    /** Leading+trailing throttle state for live mid-drag panel streaming. */
    private readonly liveBroadcasts = new WeakMap<
        WritablePanel,
        {
            lastSentAt: number;
            pending: {
                bufferPath: string;
                previewIntent?: InlinePanelPreviewIntent;
            } | null;
            timer: ReturnType<typeof setTimeout> | null;
        }
    >();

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
        this.clearLiveBroadcast(panel);
        panel.pendingCode.clear();
        this.liveDirtyPanels.delete(panel);
        this.previewingPanels.delete(panel);
    }

    /** Write pending code now; `end` closes the undo step. */
    flush(ctx: PanelContext<P>, panel: P, end: boolean): void {
        cancelFrame(panel, 'codeFrame');
        const sessionBuf = this.sessionBufferPath(ctx);
        const soloTarget = this.soloBufferId(ctx);
        if (sessionBuf !== null) {
            if (!end) {
                return;
            }
            this.clearLiveBroadcast(panel);
            const hadPreview = this.previewingPanels.delete(panel);
            const writes = this.kind.pendingWrites(panel);
            panel.pendingCode.clear();
            const hadLiveDrag = this.liveDirtyPanels.delete(panel);
            let intent: SemanticControlIntent | null = null;
            let previewApplied = false;
            if (writes.length > 0 && this.kind.toSessionCommit) {
                const target = this.sessionAnchor(ctx, panel, sessionBuf);
                if (!target) {
                    panel.notice = this.notices.missing;
                    ctx.render(panel);
                } else {
                    intent = this.kind.toSessionCommit(
                        panel,
                        writes,
                        target,
                        false,
                    );
                    if (intent) {
                        previewApplied = this.applyPreviewIntent(
                            ctx,
                            panel,
                            sessionBuf,
                            intent,
                        );
                    }
                }
            }
            if (hadLiveDrag) {
                this.sendEngineNow(ctx, panel);
                this.broadcastPanelParams(
                    sessionBuf,
                    panel,
                    false,
                    asInlinePreviewIntent(intent),
                );
                clearLocalControlsDiverged();
            }
            if (!intent) {
                return;
            }
            syncCommittedControlIntent(
                soloTarget,
                intent,
                ctx.codeStyle ?? undefined,
            );
            const synced =
                (previewApplied || hadPreview) &&
                syncLocalPreviewToYjs(sessionBuf);
            if (!synced) {
                void commitSessionControl(intent).then((res) => {
                    if (
                        !res.applied &&
                        res.reason &&
                        res.reason !== 'no-change'
                    ) {
                        if (previewApplied || hadPreview) {
                            resyncSessionModel(sessionBuf);
                        }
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
        if (!end && soloTarget && this.kind.toSessionCommit && ctx.codeStyle) {
            const writes = this.kind.pendingWrites(panel);
            const previewIntent = this.buildPanelIntent(
                ctx,
                panel,
                soloTarget,
                writes,
                true,
            );
            if (
                previewIntent &&
                this.applyPreviewIntent(ctx, panel, soloTarget, previewIntent)
            ) {
                this.previewingPanels.set(panel, soloTarget);
                syncCommittedControlIntent(
                    soloTarget,
                    previewIntent,
                    ctx.codeStyle,
                );
                return;
            }
        }
        const previewTarget = end
            ? this.previewingPanels.get(panel)
            : undefined;
        if (end && previewTarget) {
            this.previewingPanels.delete(panel);
            const writes = this.kind.pendingWrites(panel);
            panel.pendingCode.clear();
            const commitIntent = this.buildPanelIntent(
                ctx,
                panel,
                previewTarget,
                writes,
                false,
            );
            if (commitIntent) {
                this.applyPreviewIntent(
                    ctx,
                    panel,
                    previewTarget,
                    commitIntent,
                );
                syncCommittedControlIntent(
                    previewTarget,
                    commitIntent,
                    ctx.codeStyle ?? undefined,
                );
            }
            syncLocalPreviewToYjs(previewTarget);
            endGesture(panel);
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
        if (writes.length > 0 && soloTarget && this.kind.toSessionCommit) {
            const syncIntent = this.buildPanelIntent(
                ctx,
                panel,
                soloTarget,
                writes,
                !end,
            );
            if (syncIntent) {
                syncCommittedControlIntent(
                    soloTarget,
                    syncIntent,
                    ctx.codeStyle ?? undefined,
                );
            }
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
                syncCommittedControlIntent(
                    this.soloBufferId(ctx),
                    intent,
                    ctx.codeStyle ?? undefined,
                );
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
        const soloTarget = this.soloBufferId(ctx);
        if (sessionBuf !== null) {
            this.flush(ctx, panel, true);
            let builtIntent: SemanticControlIntent | null = null;
            if (editable(ctx, panel)) {
                const target = this.sessionAnchor(ctx, panel, sessionBuf);
                builtIntent =
                    target && sessionIntent ? sessionIntent(target) : null;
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
            this.broadcastPanelParams(
                sessionBuf,
                panel,
                false,
                asInlinePreviewIntent(builtIntent),
            );
            ctx.render(panel);
            return;
        }
        this.flush(ctx, panel, true);
        const soloIntent =
            soloTarget && sessionIntent && editable(ctx, panel)
                ? (() => {
                      const anchor = this.sessionAnchor(ctx, panel, soloTarget);
                      return anchor ? sessionIntent(anchor) : null;
                  })()
                : null;
        if (!editable(ctx, panel) || this.applyEdit(ctx, panel, compute)) {
            apply();
            this.kind.restructured?.(ctx, panel);
            this.sendEngineNow(ctx, panel);
            if (soloIntent) {
                syncCommittedControlIntent(
                    soloTarget,
                    soloIntent,
                    ctx.codeStyle ?? undefined,
                );
            }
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
        const sessionBuf = this.sessionBufferPath(ctx);
        if (sessionBuf !== null) {
            if (changed) {
                this.liveDirtyPanels.add(panel);
                markLocalControlsDiverged();
            }
            if (phase === 'commit') {
                this.clearLiveBroadcast(panel);
                if (editable(ctx, panel)) {
                    this.flush(ctx, panel, true);
                } else if (this.liveDirtyPanels.delete(panel)) {
                    this.sendEngineNow(ctx, panel);
                    this.broadcastPanelParams(sessionBuf, panel, false);
                    clearLocalControlsDiverged();
                }
            } else {
                scheduleFrame(panel, 'codeFrame', () => {
                    const activeBuf = this.sessionBufferPath(ctx);
                    if (activeBuf === null) {
                        return;
                    }
                    let previewIntent: SemanticControlIntent | null = null;
                    if (editable(ctx, panel)) {
                        const writes = this.kind.pendingWrites(panel);
                        previewIntent = this.buildPanelIntent(
                            ctx,
                            panel,
                            activeBuf,
                            writes,
                            true,
                        );
                        if (previewIntent) {
                            if (
                                this.applyPreviewIntent(
                                    ctx,
                                    panel,
                                    activeBuf,
                                    previewIntent,
                                )
                            ) {
                                this.previewingPanels.set(panel, activeBuf);
                            }
                            syncCommittedControlIntent(
                                this.soloBufferId(ctx),
                                previewIntent,
                                ctx.codeStyle ?? undefined,
                            );
                        }
                    }
                    if (this.liveDirtyPanels.has(panel)) {
                        this.queueLiveBroadcast(
                            activeBuf,
                            panel,
                            asInlinePreviewIntent(previewIntent),
                        );
                    }
                });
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

    private clearLiveBroadcast(panel: P): void {
        const state = this.liveBroadcasts.get(panel);
        if (!state) {
            return;
        }
        if (state.timer !== null) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        state.pending = null;
    }

    private queueLiveBroadcast(
        bufferPath: string,
        panel: P,
        previewIntent?: InlinePanelPreviewIntent,
    ): void {
        let state = this.liveBroadcasts.get(panel);
        if (!state) {
            state = { lastSentAt: 0, pending: null, timer: null };
            this.liveBroadcasts.set(panel, state);
        }
        const now = Date.now();
        const elapsed = now - state.lastSentAt;
        if (elapsed >= LIVE_PANEL_THROTTLE_MS && state.timer === null) {
            state.lastSentAt = now;
            state.pending = null;
            this.broadcastPanelParams(bufferPath, panel, true, previewIntent);
            return;
        }
        state.pending = { bufferPath, previewIntent };
        if (state.timer === null) {
            const wait = Math.max(1, LIVE_PANEL_THROTTLE_MS - elapsed);
            state.timer = setTimeout(() => {
                state.timer = null;
                const pending = state.pending;
                state.pending = null;
                if (!pending || !isInMultiplayerSession()) {
                    return;
                }
                state.lastSentAt = Date.now();
                this.broadcastPanelParams(
                    pending.bufferPath,
                    panel,
                    true,
                    pending.previewIntent,
                );
            }, wait);
        }
    }

    private broadcastPanelParams(
        bufferPath: string,
        panel: P,
        live = false,
        previewIntent?: InlinePanelPreviewIntent,
    ): void {
        const raw = panel.params as Record<string, unknown>;
        if (this.kind.moduleType === '$eq') {
            if (!Array.isArray(raw.sections)) {
                return;
            }
            sendSessionLiveControl({
                bufferPath,
                kind: 'inlinePanel',
                live: live || undefined,
                panelIndex: panel.index,
                panelKind: 'eq',
                params: { sections: structuredClone(raw.sections) },
                previewIntent,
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
                live: live || undefined,
                panelIndex: panel.index,
                panelKind: 'keyframes',
                params,
                previewIntent,
            });
        }
    }

    private soloBufferId(ctx: PanelContext<P>): string | null {
        const model = ctx.setup?.model;
        if (!model || model.isDisposed()) {
            return null;
        }
        return modelUriToBufferId(model.uri);
    }

    private buildPanelIntent(
        ctx: PanelContext<P>,
        panel: P,
        bufferPath: string,
        writes: readonly W[],
        isPreview: boolean,
    ): SemanticControlIntent | null {
        if (writes.length === 0 || !this.kind.toSessionCommit) {
            return null;
        }
        const anchor = this.sessionAnchor(ctx, panel, bufferPath);
        if (!anchor) {
            return null;
        }
        return this.kind.toSessionCommit(panel, writes, anchor, isPreview);
    }

    private applyPreviewIntent(
        ctx: PanelContext<P>,
        panel: P,
        target: string,
        intent: SemanticControlIntent,
    ): boolean {
        if (!ctx.codeStyle) {
            return false;
        }
        const source = getSessionModelText(target);
        if (source === null) {
            return false;
        }
        const model = ctx.setup?.model;
        const anchor =
            model && !model.isDisposed() ? callAnchor(ctx, panel, model) : null;
        if (anchor === null) {
            return false;
        }
        const computed = computeSemanticControlCommit(source, intent, {
            resolvedAnchor: anchor,
            style: ctx.codeStyle,
        });
        if (
            computed.result.applied &&
            computed.edits &&
            computed.edits.length > 0
        ) {
            return applySessionCodePreview(target, computed.edits);
        }
        if (computed.result.reason === 'no-change') {
            return applySessionCodePreview(target, []);
        }
        return false;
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
