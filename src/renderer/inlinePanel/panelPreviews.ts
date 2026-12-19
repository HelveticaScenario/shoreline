import { syncCommittedControlIntent } from '../app/slotRunState';
import type { LiveControlAnchor } from '../../shared/liveControlSlotSync';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import {
    modelUriToBufferId,
    previewSemanticIntent,
    syncLocalPreviewToYjs,
} from '../session/sessionEditorBinding';
import type {
    PanelContext,
    SessionPanelAnchor,
    WritablePanel,
} from './codeWriter';
import { callAnchor, sessionAnchor } from './panelAnchor';

/** The part of a panel kind that turns its pending writes into a control intent. */
interface IntentKind<P, W> {
    pendingWrites(panel: P): W[];
    toSessionCommit?(
        panel: P,
        writes: readonly W[],
        anchor: SessionPanelAnchor,
        isPreview?: boolean,
    ): SemanticControlIntent | null;
}

export interface SessionCommit {
    intent: SemanticControlIntent | null;
    /** The model shows `intent` as a preview. */
    previewApplied: boolean;
    /** The panel's call has no anchor in the buffer. */
    anchorMissing: boolean;
}

/**
 * Panel edits shown in the model as uncommitted previews, without touching
 * the buffer's `Y.Doc`, and their control intents for the slot run state.
 */
export class PanelPreviews<P extends WritablePanel, W> {
    /** Panels currently previewing uncommitted edits, with the buffer they preview in. */
    private readonly previewing = new WeakMap<WritablePanel, string>();

    constructor(private readonly kind: IntentKind<P, W>) {}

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

    /** The panel's call in its model, which ties its intents to that one call. */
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
        if (writes.length === 0 || !this.kind.toSessionCommit) {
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
        if (writes.length === 0 || !this.kind.toSessionCommit) {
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

    /** Preview a solo gesture step's pending writes; returns whether the model shows them. */
    previewSolo(ctx: PanelContext<P>, panel: P, soloTarget: string): boolean {
        if (!this.kind.toSessionCommit || !ctx.codeStyle) {
            return false;
        }
        const writes = this.kind.pendingWrites(panel);
        const previewIntent = this.buildIntent(
            ctx,
            panel,
            soloTarget,
            writes,
            true,
        );
        if (
            !previewIntent ||
            !this.applyIntent(ctx, panel, soloTarget, previewIntent)
        ) {
            return false;
        }
        this.previewing.set(panel, soloTarget);
        syncCommittedControlIntent(
            soloTarget,
            previewIntent,
            ctx.codeStyle,
            this.liveAnchor(ctx, panel),
        );
        return true;
    }

    /** Land a solo preview's final writes in its doc; returns false when `panel` shows none. */
    commitSolo(ctx: PanelContext<P>, panel: P): boolean {
        const previewTarget = this.previewing.get(panel);
        if (!previewTarget) {
            return false;
        }
        this.previewing.delete(panel);
        const writes = this.kind.pendingWrites(panel);
        panel.pendingCode.clear();
        const commitIntent = this.buildIntent(
            ctx,
            panel,
            previewTarget,
            writes,
            false,
        );
        if (commitIntent) {
            this.applyIntent(ctx, panel, previewTarget, commitIntent);
            syncCommittedControlIntent(
                previewTarget,
                commitIntent,
                ctx.codeStyle ?? undefined,
                this.liveAnchor(ctx, panel),
            );
        }
        syncLocalPreviewToYjs(previewTarget);
        return true;
    }

    /** Record the intent of `writes` written straight into a solo buffer. */
    syncSolo(
        ctx: PanelContext<P>,
        panel: P,
        soloTarget: string | null,
        writes: readonly W[],
        end: boolean,
    ): void {
        if (writes.length === 0 || !soloTarget || !this.kind.toSessionCommit) {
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
                this.liveAnchor(ctx, panel),
            );
        }
    }

    /** Preview a session gesture step's pending writes in `activeBuf`; returns their intent. */
    previewSessionStep(
        ctx: PanelContext<P>,
        panel: P,
        activeBuf: string,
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
            if (this.applyIntent(ctx, panel, activeBuf, previewIntent)) {
                this.previewing.set(panel, activeBuf);
            }
            syncCommittedControlIntent(
                this.soloBufferId(ctx),
                previewIntent,
                ctx.codeStyle ?? undefined,
                this.liveAnchor(ctx, panel),
            );
        }
        return previewIntent;
    }
}
