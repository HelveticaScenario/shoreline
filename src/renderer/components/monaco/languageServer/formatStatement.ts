import type { editor } from 'monaco-editor';
import type {
    FormatStatementParams,
    FormatStatementResult,
} from '../../../../lsp/protocol';
import { FORMAT_STATEMENT_REQUEST } from '../../../../shared/languageTooling';
import { toLspPosition, toMonacoRange } from '../positions';
import { activeLanguageClient } from './languageClient';

/**
 * The edits that format the statement at `offset`, or null when there are none
 * to make, the server cannot answer, or `model` changed while it did.
 */
export async function requestStatementFormat(
    model: editor.ITextModel,
    offset: number,
): Promise<editor.ISingleEditOperation[] | null> {
    const client = activeLanguageClient();
    if (!client) {
        return null;
    }
    const version = model.getVersionId();
    const params: FormatStatementParams = {
        position: toLspPosition(model.getPositionAt(offset)),
        textDocument: { uri: model.uri.toString(), version },
    };
    const result = await client
        .sendRequest<FormatStatementResult | null>(
            FORMAT_STATEMENT_REQUEST,
            params,
        )
        .catch(() => null);
    if (
        !result ||
        result.version !== version ||
        model.isDisposed() ||
        model.getVersionId() !== version
    ) {
        return null;
    }
    return result.edits.map(({ newText, range }) => ({
        range: toMonacoRange(range),
        text: newText,
    }));
}
