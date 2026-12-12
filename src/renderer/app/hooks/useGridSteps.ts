/**
 * Writes what a grid plays into the patch: each steps string, scale and
 * struct the grid session sends replaces its `$grid`'s, one undo step at a
 * time, without running the patch. An undo or redo that takes a `$grid` back
 * to steps, a scale and a struct it has played since the run tells the
 * session, which plays them again; steps written by hand and never run stay
 * unheard. The `$grid` the grid plays shows a badge in the gutter.
 */
import { useEffect } from 'react';
import {
    codeStyleFromPrettier,
    gridOptionAt,
    gridOptionEdit,
    gridStepsAt,
    gridStepsEdit,
    type SourceEdit,
} from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import { rangeOfSpan } from '../../components/monaco/positions';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type { GridWrite } from '../../../shared/grid/model';
import type { RunningPatchUi } from '../patchUi';

const CODE_STYLE = codeStyleFromPrettier(resolvePrettierOptions());

/** The `$grid` the grid plays, as the session last said, kept across runs:
 *  the session says so only when it changes. */
let lastSelected: string | null = null;

/** A write as one string, to compare writes by. */
const keyOf = ({ scale, steps, struct }: GridWrite): string =>
    JSON.stringify([steps, scale, struct]);

export function useGridSteps({
    controlAnchors: anchors,
    gridIds,
}: Pick<RunningPatchUi, 'controlAnchors' | 'gridIds'>): void {
    useEffect(() => {
        if (!anchors || gridIds.length === 0) {
            return;
        }
        const { model } = anchors;
        /** What the `$grid` holds, or null when the grid can't write it. */
        const writeOf = (moduleId: string): GridWrite | null => {
            const offset = anchors.offsetOf(moduleId);
            if (offset === null) {
                return null;
            }
            const source = model.getValue();
            const steps = gridStepsAt(source, offset);
            const scale = gridOptionAt(source, offset, 'scale');
            const struct = gridOptionAt(source, offset, 'struct');
            return steps === null || scale === undefined || struct === undefined
                ? null
                : { scale, steps, struct };
        };
        const keyAt = (moduleId: string): string | null => {
            const write = writeOf(moduleId);
            return write && keyOf(write);
        };
        const played = new Map(gridIds.map((id) => [id, keyAt(id)]));
        const heard = new Map(gridIds.map((id) => [id, new Set([keyAt(id)])]));
        /** Apply the edit `next` makes of the source, if any. */
        const apply = (next: (source: string) => SourceEdit | null): void => {
            const edit = next(model.getValue());
            if (edit) {
                model.pushEditOperations(
                    null,
                    [{ range: rangeOfSpan(model, edit), text: edit.text }],
                    () => null,
                );
            }
        };
        const stopSteps = electronAPI.grid.onSteps((moduleId, write) => {
            const offset = anchors.offsetOf(moduleId);
            if (offset === null || model.isDisposed() || !writeOf(moduleId)) {
                return;
            }
            model.pushStackElement();
            apply((source) => gridStepsEdit(source, offset, write.steps));
            for (const name of ['scale', 'struct'] as const) {
                apply((source) =>
                    gridOptionEdit(
                        source,
                        offset,
                        name,
                        write[name],
                        CODE_STYLE,
                    ),
                );
            }
            model.pushStackElement();
            // The editor may indent the steps, so what it holds is what played.
            const written = keyAt(moduleId) ?? keyOf(write);
            played.set(moduleId, written);
            heard.get(moduleId)?.add(written);
        });
        const undone = model.onDidChangeContent(({ isRedoing, isUndoing }) => {
            if (!isUndoing && !isRedoing) {
                return;
            }
            for (const moduleId of gridIds) {
                const write = writeOf(moduleId);
                const key = write && keyOf(write);
                if (
                    write &&
                    key !== played.get(moduleId) &&
                    heard.get(moduleId)?.has(key)
                ) {
                    played.set(moduleId, key);
                    void electronAPI.grid.reverted(moduleId, write);
                }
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
            stopSelected();
            undone.dispose();
            moved.dispose();
            if (!model.isDisposed()) {
                model.deltaDecorations(badge, []);
            }
        };
    }, [anchors, gridIds]);
}
