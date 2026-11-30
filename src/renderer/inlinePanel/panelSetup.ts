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

/** What every panel kind's def carries. */
export interface PanelDef extends PanelLocation {
    key: string;
    moduleId: string;
    sourceLocation?: { line: number; column: number };
}

/**
 * The panels of one patch run, built when the run is submitted and
 * committed when the engine applies it (immediately, or at a queued
 * bar/beat).
 */
export interface PanelSetup<
    Def extends PanelDef,
    Params,
> extends AnchoredSetup {
    defs: Def[];
    params: Map<string, Params>;
    /**
     * Old module id → new module id for instances the engine carried over
     * under a new id; panels follow these so their state stays with the same
     * engine instance.
     */
    moduleIdRemap: Record<string, string>;
    /** The panel edit sequence when the run was submitted; edits after it are
     *  missing from this setup's params. */
    stagedSeq: number;
}

/**
 * The setup for a patch run, anchored in the editor's model: each def's
 * module params as the run applied them, through `normalize`.
 */
export function createPanelSetup<Def extends PanelDef, Params>(
    result: DSLExecuteResult,
    defs: Def[],
    editorInstance: editor.IStandaloneCodeEditor | null,
    stagedSeq: number,
    normalize: (raw: unknown) => Params,
): PanelSetup<Def, Params> {
    const params = new Map<string, Params>();
    for (const m of result.appliedPatch?.modules ?? []) {
        if (defs.some((d) => d.moduleId === m.id)) {
            params.set(m.id, normalize(structuredClone(m.params)));
        }
    }
    return {
        defs,
        moduleIdRemap: result.moduleIdRemap ?? {},
        params,
        stagedSeq,
        ...anchorPanels(result, defs, editorInstance),
    };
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
