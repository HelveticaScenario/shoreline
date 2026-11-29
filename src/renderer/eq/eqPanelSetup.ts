/**
 * The panels of one patch run, built when the run is submitted and
 * committed when the engine applies it (immediately, or at a queued
 * bar/beat).
 */
import type { editor } from 'monaco-editor';

import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import type { ModelRanges } from '../app/modelAnchors';
import { anchorPanels, disposeAnchors } from '../inlinePanel/panelSetup';
import type { RawEqParams } from './eqPanelModel';

export interface EqPanelSetup {
    defs: EqPanelDef[];
    params: Map<string, RawEqParams>;
    model: editor.ITextModel | null;
    /** One tracked range per def, from the callee to the call's last line. */
    decorations: ModelRanges | null;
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

/** Build the setup for a patch run, anchored in the editor's model. */
export function createEqPanelSetup(
    result: DSLExecuteResult,
    editorInstance: editor.IStandaloneCodeEditor | null,
    stagedSeq: number,
): EqPanelSetup {
    const defs = result.eqPanels ?? [];
    const params = new Map<string, RawEqParams>();
    for (const m of result.appliedPatch?.modules ?? []) {
        if (defs.some((d) => d.moduleId === m.id)) {
            const p = structuredClone(m.params) as RawEqParams;
            if (!Array.isArray(p.sections)) {
                p.sections = [];
            }
            params.set(m.id, p);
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

export function disposeEqPanelSetup(setup: EqPanelSetup | null): void {
    disposeAnchors(setup);
}
