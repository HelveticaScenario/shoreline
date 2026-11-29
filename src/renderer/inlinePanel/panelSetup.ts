/**
 * Anchoring a patch run's panels in the editor's model: each panel tracks
 * the range of its call, from the callee to the call's last line.
 */
import type { editor, IRange } from 'monaco-editor';

import { FIRST_LINE_COLUMN_OFFSET } from '../../shared/dsl/spanTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { createModelRanges } from '../app/modelAnchors';
import { resolveScopeCallRange } from '../app/scopeCallRange';
import type { AnchoredSetup } from './zoneHost';

/** Where a panel's call sits in the DSL source. */
export interface PanelLocation {
    zoneLocation?: { line: number; column: number };
}

/** One tracked range per def, in the order given. */
export function anchorPanels(
    result: DSLExecuteResult,
    defs: PanelLocation[],
    editorInstance: editor.IStandaloneCodeEditor | null,
): AnchoredSetup {
    const model = editorInstance?.getModel() ?? null;
    if (!editorInstance || !model || defs.length === 0) {
        return { decorations: null, model };
    }
    const ranges: IRange[] = defs.map((def) => {
        const loc = def.zoneLocation;
        const range = loc
            ? resolveScopeCallRange(
                  model,
                  {
                      column:
                          loc.line === 1
                              ? loc.column - FIRST_LINE_COLUMN_OFFSET
                              : loc.column,
                      line: loc.line,
                  },
                  result.callSiteSpans?.[`${loc.line}:${loc.column}`],
              )
            : null;
        return (
            range ?? {
                endColumn: 1,
                endLineNumber: 1,
                startColumn: 1,
                startLineNumber: 1,
            }
        );
    });
    return { decorations: createModelRanges(model, ranges), model };
}

export function disposeAnchors(setup: AnchoredSetup | null): void {
    setup?.decorations?.clear();
}

/**
 * The id a new setup's module had in the previous run, following the
 * engine's remap; null when that id now names a different instance.
 */
export function previousModuleId(
    setup: { moduleIdRemap: Record<string, string> },
    moduleId: string,
): string | null {
    for (const [from, to] of Object.entries(setup.moduleIdRemap)) {
        if (to === moduleId) {
            return from;
        }
    }
    return moduleId in setup.moduleIdRemap ? null : moduleId;
}
