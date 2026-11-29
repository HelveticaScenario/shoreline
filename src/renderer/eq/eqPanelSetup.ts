import type { editor } from 'monaco-editor';

import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { type PanelSetup, createPanelSetup } from '../inlinePanel/panelSetup';
import type { RawEqParams } from './eqPanelModel';

export type EqPanelSetup = PanelSetup<EqPanelDef, RawEqParams>;

/** Build the setup for a patch run, anchored in the editor's model. */
export function createEqPanelSetup(
    result: DSLExecuteResult,
    editorInstance: editor.IStandaloneCodeEditor | null,
    stagedSeq: number,
): EqPanelSetup {
    return createPanelSetup(
        result,
        result.eqPanels ?? [],
        editorInstance,
        stagedSeq,
        (raw) => {
            const p = raw as RawEqParams;
            if (!Array.isArray(p.sections)) {
                p.sections = [];
            }
            return p;
        },
    );
}
