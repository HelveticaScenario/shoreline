import { syncCommittedControlIntent } from '../app/slotRunState';
import type { LiveControlAnchor } from '../../shared/playingControls';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { LiteralWrite } from '../app/editGesture';
import {
    modelUriToBufferId,
    previewSemanticIntent,
} from '../session/sessionEditorBinding';
import type { PanelContext, PanelKind, WritablePanel } from './codeWriter';
import { callAnchor, sessionAnchor } from './panelAnchor';

export interface SessionCommit {
    intent: SemanticControlIntent | null;
    /** The model shows `intent` as a preview. */
    previewApplied: boolean;
    /** The panel's call has no anchor in the buffer. */
    anchorMissing: boolean;
}

/**
 * Panel edits a session's model shows as uncommitted previews, without
 * touching the buffer's `Y.Doc`, and the control intents of a panel's edits
 * for the slot run state.
 */
export class PanelPreviews<P extends WritablePanel, W extends LiteralWrite> {
    /** Panels whose session gesture the model previews. */
    private readonly previewing = new WeakSet<WritablePanel>();

    constructor(
        private readonly kind: Pick<
            PanelKind<P, W>,
            'pendingWrites' | 'toSessionCommit'
        >,
    ) {}

    /** Forget `panel`'s preview; returns whether it had one. */
    discard(panel: P): boolean {
        return this.previewing.delete(panel);
    }

    soloBufferId(ctx: PanelContext<P>): string | null {
        const model = ctx.setup?.model;
        if (!model || model.isDisposed()) {
            return null;
        }
        return modelUriToBufferId(model.uri);
    }

    /**
     * The panel's call in its model, which ties its intents to that one call.
     * It is read before an edit is written, as what plays lacks the edit too.
     */
    liveAnchor(ctx: PanelContext<P>, panel: P): LiveControlAnchor | undefined {
        const model = ctx.setup?.model;
        if (!model || model.isDisposed()) {
            return undefined;
        }
        const offset = callAnchor(ctx, panel, model);
        return offset === null
            ? undefined
            : { offset, source: model.getValue() };
    }

    buildIntent(
        ctx: PanelContext<P>,
        panel: P,
        bufferPath: string,
        writes: readonly W[],
        isPreview: boolean,
    ): SemanticControlIntent | null {
        if (writes.length === 0) {
            return null;
        }
        const anchor = sessionAnchor(ctx, panel, bufferPath);
        if (!anchor) {
            return null;
        }
        return this.kind.toSessionCommit(panel, writes, anchor, isPreview);
    }

    applyIntent(
        ctx: PanelContext<P>,
        panel: P,
        target: string,
        intent: SemanticControlIntent,
    ): boolean {
        if (!ctx.codeStyle) {
            return false;
        }
        const model = ctx.setup?.model;
        const anchor =
            model && !model.isDisposed() ? callAnchor(ctx, panel, model) : null;
        if (anchor === null) {
            return false;
        }
        return previewSemanticIntent(target, intent, {
            resolvedAnchor: anchor,
            style: ctx.codeStyle,
        });
    }

    /** The intent a session gesture's end commits, previewed in the model. */
    sessionCommit(
        ctx: PanelContext<P>,
        panel: P,
        sessionBuf: string,
        writes: readonly W[],
    ): SessionCommit {
        const none = {
            anchorMissing: false,
            intent: null,
            previewApplied: false,
        };
        if (writes.length === 0) {
            return none;
        }
        const target = sessionAnchor(ctx, panel, sessionBuf);
        if (!target) {
            return { ...none, anchorMissing: true };
        }
        const intent = this.kind.toSessionCommit(panel, writes, target, false);
        return {
            anchorMissing: false,
            intent,
            previewApplied:
                intent !== null &&
                this.applyIntent(ctx, panel, sessionBuf, intent),
        };
    }

    /**
     * Record the intent of `writes`, which a solo buffer's code and engine both
     * hold, to the call that was at `liveAnchor` before they were written.
     */
    syncSolo(
        ctx: PanelContext<P>,
        panel: P,
        soloTarget: string | null,
        writes: readonly W[],
        { end, liveAnchor }: { end: boolean; liveAnchor?: LiveControlAnchor },
    ): void {
        if (!soloTarget) {
            return;
        }
        const syncIntent = this.buildIntent(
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
                liveAnchor,
            );
        }
    }

    /**
     * Preview a session gesture step's pending writes in `activeBuf`; returns
     * their intent. Writes `heard` in the engine are recorded as applied.
     */
    previewSessionStep(
        ctx: PanelContext<P>,
        panel: P,
        activeBuf: string,
        heard: boolean,
    ): SemanticControlIntent | null {
        const writes = this.kind.pendingWrites(panel);
        const previewIntent = this.buildIntent(
            ctx,
            panel,
            activeBuf,
            writes,
            true,
        );
        if (previewIntent) {
            const liveAnchor = this.liveAnchor(ctx, panel);
            if (this.applyIntent(ctx, panel, activeBuf, previewIntent)) {
                this.previewing.add(panel);
            }
            if (heard) {
                syncCommittedControlIntent(
                    this.soloBufferId(ctx),
                    previewIntent,
                    ctx.codeStyle ?? undefined,
                    liveAnchor,
                );
            }
        }
        return previewIntent;
    }
}
