/**
 * Writes what a grid plays into the patch: each steps string the grid session
 * sends replaces its `$grid`'s steps, one undo step at a time, without running
 * the patch. An undo or redo that changes a `$grid`'s steps tells the session,
 * which plays them.
 */
import { useEffect } from 'react';
import { gridStepsAt, gridStepsEdit } from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import { rangeOfSpan } from '../../components/monaco/positions';
import type { RunningPatchUi } from '../patchUi';

export function useGridSteps({
    controlAnchors: anchors,
    gridIds,
}: Pick<RunningPatchUi, 'controlAnchors' | 'gridIds'>): void {
    useEffect(() => {
        if (!anchors || gridIds.length === 0) {
            return;
        }
        const { model } = anchors;
        const stopSteps = electronAPI.grid.onSteps((moduleId, text) => {
            const offset = anchors.offsetOf(moduleId);
            const edit =
                offset === null || model.isDisposed()
                    ? null
                    : gridStepsEdit(model.getValue(), offset, text);
            if (!edit) {
                return;
            }
            model.pushStackElement();
            model.pushEditOperations(
                null,
                [{ range: rangeOfSpan(model, edit), text: edit.text }],
                () => null,
            );
            model.pushStackElement();
        });
        const undone = model.onDidChangeContent(({ isRedoing, isUndoing }) => {
            if (!isUndoing && !isRedoing) {
                return;
            }
            const source = model.getValue();
            for (const moduleId of gridIds) {
                const offset = anchors.offsetOf(moduleId);
                const steps =
                    offset === null ? null : gridStepsAt(source, offset);
                if (steps !== null) {
                    void electronAPI.grid.reverted(moduleId, steps);
                }
            }
        });
        return () => {
            stopSteps();
            undone.dispose();
        };
    }, [anchors, gridIds]);
}
