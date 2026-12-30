import { Event } from '@codingame/monaco-vscode-api/vscode/vs/base/common/event';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { TextModel } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/model/textModel';
import { TokenizationTextModelPart } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/model/tokens/tokenizationTextModelPart';
import { LanguageIdCodec } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/services/languagesRegistry';
import { UndoRedoService } from '@codingame/monaco-vscode-api/vscode/vs/platform/undoRedo/common/undoRedoService';
import type { editor } from 'monaco-editor';
import { rangeOfSpan } from '../../components/monaco/positions';

const languages = {
    languageIdCodec: new LanguageIdCodec(),
    requestRichLanguageFeatures: () => {},
} as never;
const configurations = {
    getLanguageConfiguration: () => ({
        brackets: null,
        bracketsNew: { closingBrackets: [], openingBrackets: [] },
    }),
    onDidChange: Event.None,
} as never;

/** The services a model's tokens ask for, with no language behind them. */
const instantiation = {
    createInstance: (
        Part: typeof TokenizationTextModelPart,
        ...args: [never, never, never, never]
    ) =>
        new Part(...args, languages, configurations, instantiation, {
            supportsLanguage: () => false,
        } as never),
} as never;

/**
 * The editor's own text model holding `source`, with its undo stack. `type`
 * puts text in, over what is there up to `end`, as the user's typing does,
 * joining an open undo step.
 */
export function realTextModel(source: string, uri?: string) {
    const model = new TextModel(
        source,
        'shoreline',
        TextModel.DEFAULT_CREATION_OPTIONS,
        uri === undefined ? null : URI.parse(uri),
        new UndoRedoService(null as never, null as never),
        languages,
        configurations,
        instantiation,
    ) as unknown as editor.ITextModel;
    return {
        model,
        redo: () => (model as unknown as { redo(): unknown }).redo(),
        text: () => model.getValue(),
        type: (offset: number, text: string, end = offset) => {
            const range = rangeOfSpan(model, { end, start: offset });
            model.pushEditOperations(null, [{ range, text }], () => null);
        },
        undo: () => (model as unknown as { undo(): unknown }).undo(),
    };
}

/** The highlighted steps of `model` in order: where each starts, and its text. */
export const highlights = (model: editor.ITextModel) =>
    model
        .getAllDecorations()
        .filter((d) => d.options.className === 'active-seq-step')
        .map(({ range }): [offset: number, text: string] => [
            model.getOffsetAt(range.getStartPosition()),
            model.getValueInRange(range),
        ])
        .sort(([a], [b]) => a - b);
