import type { CompletionItem } from 'vscode-languageserver-protocol';
import { quoteFreely, type StringAtCursor } from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';

/**
 * An item that puts `value` in place of the whole of `string`, whose quotes
 * change when `value` holds them.
 */
export function stringItem(
    doc: Pick<OpenDocumentState, 'lines'>,
    string: StringAtCursor,
    value: string,
    item: Omit<CompletionItem, 'label'>,
): CompletionItem {
    return {
        ...item,
        filterText: `${string.quote}${value}`,
        label: value,
        textEdit: {
            newText: quoteFreely(value, string.quote),
            range: rangeFromOffsets(doc.lines, string.span),
        },
    };
}
