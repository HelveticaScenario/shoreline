import type { editor } from 'monaco-editor';
import {
    type CodeStyle,
    type ScopeConfigPatch,
    type SourceEdit,
    codeStyleFromPrettier,
    editScopeConfig,
    editScopeHeight,
} from '@shoreline/lang';
import { resolvePrettierOptions } from '../../../shared/dsl/prettierOptions';
import type { ModelRanges } from '../../app/modelAnchors';

const DEFAULT_CODE_STYLE: CodeStyle = codeStyleFromPrettier(
    resolvePrettierOptions(),
);

/** Writes a scope zone's controls back into its `.scope(...)` call, each
 *  write one undo step. */
export interface ScopeSourceWriter {
    writeHeight(
        decorationIndex: number | null,
        height: number,
        minHeight: number,
        maxHeight: number,
    ): void;
    writeConfig(decorationIndex: number | null, patch: ScopeConfigPatch): void;
}

export function createScopeSourceWriter(
    editorInstance: editor.IStandaloneCodeEditor,
    scopeDecorations: ModelRanges | null,
    getCodeStyle: (() => CodeStyle | undefined) | undefined,
): ScopeSourceWriter {
    const apply = (
        decorationIndex: number | null,
        compute: (
            source: string,
            anchor: number,
            layout: CodeStyle,
        ) => SourceEdit | null,
    ): void => {
        if (!scopeDecorations || decorationIndex === null) {
            return;
        }
        const model = editorInstance.getModel?.();
        if (!model || model.isDisposed()) {
            return;
        }
        const range = scopeDecorations.getRange(decorationIndex);
        if (!range || range.isEmpty()) {
            return;
        }
        const anchor = model.getOffsetAt(range.getStartPosition());
        const layout = getCodeStyle?.() ?? DEFAULT_CODE_STYLE;
        const edit = compute(model.getValue(), anchor, layout);
        if (!edit) {
            return;
        }
        const start = model.getPositionAt(edit.start);
        const end = model.getPositionAt(edit.end);
        const selections = editorInstance.getSelections?.() ?? [];
        model.pushStackElement();
        model.pushEditOperations(
            selections,
            [
                {
                    range: {
                        endColumn: end.column,
                        endLineNumber: end.lineNumber,
                        startColumn: start.column,
                        startLineNumber: start.lineNumber,
                    },
                    text: edit.text,
                },
            ],
            () => null,
        );
        model.pushStackElement();
    };

    return {
        writeConfig: (decorationIndex, patch) =>
            apply(decorationIndex, (src, anchor, layout) =>
                editScopeConfig(src, anchor, patch, layout),
            ),
        writeHeight: (decorationIndex, height, minHeight, maxHeight) =>
            apply(decorationIndex, (src, anchor, layout) =>
                editScopeHeight(
                    src,
                    anchor,
                    height,
                    layout,
                    minHeight,
                    maxHeight,
                ),
            ),
    };
}
