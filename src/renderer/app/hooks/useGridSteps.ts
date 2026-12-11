/**
 * Writes what a grid plays into the patch: each steps string the grid session
 * sends replaces its `$grid`'s steps, one undo step at a time, without running
 * the patch. An undo or redo that takes a `$grid`'s steps back to steps it
 * has played since the run tells the session, which plays them again; steps
 * written by hand and never run stay unheard.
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
        const stepsOf = (moduleId: string): string | null => {
            const offset = anchors.offsetOf(moduleId);
            return offset === null
                ? null
                : gridStepsAt(model.getValue(), offset);
        };
        const played = new Map(gridIds.map((id) => [id, stepsOf(id)]));
        const heard = new Map(
            gridIds.map((id) => [id, new Set([stepsOf(id)])]),
        );
        const stopSteps = electronAPI.grid.onSteps((moduleId, text) => {
            const offset = anchors.offsetOf(moduleId);
            const edit =
                offset === null || model.isDisposed()
                    ? null
                    : gridStepsEdit(model.getValue(), offset, text);
            if (!edit) {
                return;
            }
            played.set(moduleId, text);
            heard.get(moduleId)?.add(text);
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
            for (const moduleId of gridIds) {
                const steps = stepsOf(moduleId);
                if (
                    steps !== null &&
                    steps !== played.get(moduleId) &&
                    heard.get(moduleId)?.has(steps)
                ) {
                    played.set(moduleId, steps);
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
