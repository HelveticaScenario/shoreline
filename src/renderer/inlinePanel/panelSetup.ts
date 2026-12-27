/**
 * Anchoring a patch run's panels in the editor's model: each panel tracks
 * the range of its call, from the callee to the call's last line.
 */
import type { editor } from 'monaco-editor';

import type { PatchLocation } from '@shoreline/lang';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { createModelRanges } from '../app/modelAnchors';
import { resolveScopeCallRange } from '../app/scopeCallRange';
import type { WritablePanel } from './codeWriter';
import type { AnchoredSetup } from './zoneHost';

/** Where a panel's call sits in the DSL source. */
export interface PanelLocation {
    zoneLocation?: PatchLocation;
}

/** What every panel kind's def carries. */
export interface PanelDef extends PanelLocation {
    key: string;
    moduleId: string;
    sourceLocation?: PatchLocation;
}

/**
 * The panels of one patch run, built when the run is submitted and
 * committed when the engine applies it (immediately, or at a queued
 * bar/beat).
 */
export interface PanelSetup<P extends WritablePanel> extends AnchoredSetup {
    /** The buffer the patch was run from. */
    sourceId: string | null;
    defs: P['def'][];
    params: Map<string, P['params']>;
    /**
     * Old module id → new module id for instances the engine carried over
     * under a new id; panels follow these so their state stays with the same
     * engine instance.
     */
    moduleIdRemap: Record<string, string>;
}

/**
 * The setup for a patch run, anchored in the editor's model: each def's
 * module params as the run applied them, with a list under `listKey`.
 */
export function createPanelSetup<P extends WritablePanel>(
    result: DSLExecuteResult,
    defs: P['def'][],
    editorInstance: editor.IStandaloneCodeEditor | null,
    listKey: keyof P['params'],
    sourceId: string | null,
): PanelSetup<P> {
    const params: PanelSetup<P>['params'] = new Map();
    for (const m of result.appliedPatch?.modules ?? []) {
        if (defs.some((d) => d.moduleId === m.id)) {
            params.set(m.id, withList(m.params as P['params'], listKey));
        }
    }
    const { decorations, model } = anchorPanels(result, defs, editorInstance);
    return {
        decorations,
        defs,
        // The ranges move to another model when their buffer's path changes.
        get model() {
            return decorations?.model ?? model;
        },
        moduleIdRemap: result.moduleIdRemap ?? {},
        params,
        sourceId,
    };
}

/** A copy of a module's params whose `listKey` is a list, empty when unset. */
export function withList<Params extends object>(
    params: Params,
    listKey: keyof Params,
): Params {
    const own = structuredClone(params);
    if (!Array.isArray(own[listKey])) {
        Object.assign(own, { [listKey]: [] });
    }
    return own;
}

/** One tracked range per def, in the order given. */
function anchorPanels(
    result: DSLExecuteResult,
    defs: PanelLocation[],
    editorInstance: editor.IStandaloneCodeEditor | null,
): AnchoredSetup {
    const model = editorInstance?.getModel() ?? null;
    if (!editorInstance || !model || defs.length === 0) {
        return { decorations: null, model };
    }
    const ranges = defs.map((def) => {
        const loc = def.zoneLocation;
        return loc
            ? resolveScopeCallRange(
                  model,
                  loc,
                  result.callEndLines?.[loc.offset],
              )
            : null;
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
