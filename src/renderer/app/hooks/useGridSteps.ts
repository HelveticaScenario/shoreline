/**
 * Writes what a grid plays into the patch: each steps string the grid session
 * sends replaces its `$grid`'s steps, one undo step at a time, without running
 * the patch. An undo or redo that takes a `$grid`'s steps back to steps it
 * has played since the run tells the session, which plays them again; steps
 * written by hand and never run stay unheard. The grid's undo key undoes the
 * editor, and the `$grid` the grid plays shows a badge in the gutter.
 */
import { useEffect } from 'react';
import { gridStepsAt, gridStepsEdit } from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import { rangeOfSpan } from '../../components/monaco/positions';
import type { RunningPatchUi } from '../patchUi';

/** The `$grid` the grid plays, as the session last said, kept across runs:
 *  the session says so only when it changes. */
let lastSelected: string | null = null;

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
            model.pushStackElement();
            model.pushEditOperations(
                null,
                [{ range: rangeOfSpan(model, edit), text: edit.text }],
                () => null,
            );
            model.pushStackElement();
            // The editor may indent the steps, so what it holds is what played.
            const written = stepsOf(moduleId) ?? text;
            played.set(moduleId, written);
            heard.get(moduleId)?.add(written);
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
        const stopUndo = electronAPI.grid.onUndo((moduleId) => {
            if (gridIds.includes(moduleId) && !model.isDisposed()) {
                void model.undo();
            }
        });
        let selected = gridIds.includes(lastSelected ?? '')
            ? lastSelected
            : null;
        const badge: string[] = [];
        const drawBadge = (): void => {
            const offset =
                selected === null ? null : anchors.offsetOf(selected);
            const line =
                offset === null ? null : model.getPositionAt(offset).lineNumber;
            badge.splice(
                0,
                badge.length,
                ...model.deltaDecorations(
                    badge,
                    line === null
                        ? []
                        : [
                              {
                                  options: {
                                      linesDecorationsClassName:
                                          'grid-selected-badge',
                                  },
                                  range: {
                                      endColumn: 1,
                                      endLineNumber: line,
                                      startColumn: 1,
                                      startLineNumber: line,
                                  },
                              },
                          ],
                ),
            );
        };
        const stopSelected = electronAPI.grid.onSelected((moduleId) => {
            lastSelected = moduleId;
            selected =
                moduleId !== null && gridIds.includes(moduleId)
                    ? moduleId
                    : null;
            drawBadge();
        });
        const moved = model.onDidChangeContent(drawBadge);
        drawBadge();
        return () => {
            stopSteps();
            stopUndo();
            stopSelected();
            undone.dispose();
            moved.dispose();
            if (!model.isDisposed()) {
                model.deltaDecorations(badge, []);
            }
        };
    }, [anchors, gridIds]);
}
