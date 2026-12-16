/**
 * Writes interactive scope option changes (height, timebase, range, trigger,
 * triggerSource) back to the `.scope(...)` call in the active Monaco buffer
 * using the tracked decoration range so edits stay anchored across typing.
 */
import {
    type CodeStyle,
    type ScopeConfigPatch,
    codeStyleFromPrettier,
    editScopeConfig,
} from '@shoreline/lang';
import type * as Monaco from 'monaco-editor';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import {
    commitSessionControl,
    findScopeCallIndex,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import { rangeOfSpan } from './positions';

const DEFAULT_CODE_STYLE = codeStyleFromPrettier(resolvePrettierOptions());

export type ScopeConfigWriter = (
    decorationIndex: number | null,
    patch: ScopeConfigPatch,
) => void;

export function createScopeConfigWriter(
    editorInstance: Monaco.editor.IStandaloneCodeEditor,
    getScopeDecorationRange: (index: number) => Monaco.Range | null,
    getCodeStyle?: () => CodeStyle | undefined,
): ScopeConfigWriter {
    return (decorationIndex, patch) => {
        if (decorationIndex === null) {
            return;
        }
        const model = editorInstance.getModel();
        if (!model || typeof model.pushEditOperations !== 'function') {
            return;
        }
        const range = getScopeDecorationRange(decorationIndex);
        if (!range || range.isEmpty()) {
            return;
        }
        const anchor = model.getOffsetAt(range.getStartPosition());
        if (isInMultiplayerSession()) {
            markLocalControlsDiverged();
            const bufferPath = toSessionBufferPath(
                model.uri?.fsPath ?? model.uri?.path,
            );
            const scopeIndex = findScopeCallIndex(model.getValue(), anchor);
            if (bufferPath && scopeIndex >= 0) {
                void commitSessionControl({
                    bufferPath,
                    kind: 'scope',
                    patch,
                    scopeIndex,
                });
            }
            return;
        }
        const layout = getCodeStyle?.() ?? DEFAULT_CODE_STYLE;
        const edit = editScopeConfig(model.getValue(), anchor, patch, layout);
        if (!edit) {
            return;
        }
        const selections = editorInstance.getSelections?.() ?? [];
        model.pushStackElement();
        model.pushEditOperations(
            selections,
            [{ range: rangeOfSpan(model, edit), text: edit.text }],
            () => null,
        );
        model.pushStackElement();
    };
}
