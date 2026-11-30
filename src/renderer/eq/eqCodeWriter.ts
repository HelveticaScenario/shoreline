/**
 * How an EQ panel's changes reach the running module and the code, through
 * the shared panel writer.
 */
import { EQ_MODULE_TYPE } from '../../shared/dsl/eqPanelTypes';
import type { CodeStyle } from '../dsl/listEdits';
import * as writer from '../inlinePanel/codeWriter';
import { isPerLane, sectionLists } from './eqPanelModel';
import {
    type EqPanelContext,
    NOTICES,
    type PanelRuntime,
    parseSectionKey,
} from './eqPanelRuntime';
import { type EqSourceOp, computeEqSourceEdit } from './eqSourceEdit';
import type { EqListTarget, EqSourceEditResult } from './eqSourceLocate';

export function scheduleEngine(ctx: EqPanelContext, panel: PanelRuntime): void {
    writer.scheduleEngine(panel, () => sendEngine(ctx, panel));
}

export function sendEngineNow(ctx: EqPanelContext, panel: PanelRuntime): void {
    writer.sendEngineNow(panel, () => sendEngine(ctx, panel));
}

function sendEngine(ctx: EqPanelContext, panel: PanelRuntime): void {
    ctx.setModuleParam(panel.def.moduleId, EQ_MODULE_TYPE, panel.params).catch(
        (err) => {
            console.error('EQ panel update failed:', err);
        },
    );
}

export function scheduleCode(ctx: EqPanelContext, panel: PanelRuntime): void {
    writer.scheduleCode(panel, () => flushCode(ctx, panel, false));
}

/** Write pending literals now; `endGesture` closes the undo step. */
export function flushCode(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    endGesture: boolean,
): void {
    writer.cancelCodeTimer(panel);
    if (panel.pendingCode.size > 0) {
        panel.lastCodeWrite = performance.now();
        const pending = [...panel.pendingCode];
        panel.pendingCode.clear();
        const lists = sectionLists(panel.params);
        const perLane = isPerLane(panel.params);
        for (const [key, fields] of pending) {
            const { list, index } = parseSectionKey(key);
            applySourceOp(
                ctx,
                panel,
                {
                    count: lists[list]?.length ?? 0,
                    list: perLane ? list : null,
                    listCount: lists.length,
                },
                { fields, index, kind: 'set' },
                false,
            );
        }
    }
    if (endGesture) {
        ctx.setup?.model?.pushStackElement();
    }
}

/** Apply one section-list op at the panel's anchor; see `applyEdit`. */
export function applySourceOp(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    target: EqListTarget,
    op: EqSourceOp,
    closeUndo = true,
): boolean {
    return applyEdit(
        ctx,
        panel,
        (source, anchor, layout) =>
            computeEqSourceEdit(source, anchor, target, op, layout),
        closeUndo,
    );
}

/** Apply an EQ edit at the panel's anchor; see the shared `applyEdit`. */
export function applyEdit(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    compute: (
        source: string,
        anchor: number,
        layout: CodeStyle,
    ) => EqSourceEditResult,
    closeUndo = true,
): boolean {
    return writer.applyEdit(ctx, panel, NOTICES, compute, closeUndo);
}
