import {
    CompletionItemKind,
    type CompletionItem,
} from 'vscode-languageserver-protocol';
import {
    isGlobal,
    labelParts,
    leadingWord,
    rootOf,
    trackNameError,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';

/**
 * The groups that can go after the `$` of a track's label at `offset`. `only`
 * is whether the text is sure to be a label, rather than a variable.
 */
export function groupCompletions(
    doc: OpenDocumentState,
    offset: number,
): { items: CompletionItem[]; only: boolean } | null {
    const word = leadingWord(doc.parsed.program, offset);
    if (!word) {
        return null;
    }
    const text = doc.text.slice(word.start, word.end);
    const { name, prefixLength, suffix } = labelParts(text);
    const suffixStart = word.start + prefixLength + name.length + 1;
    if (
        suffix === null ||
        offset < suffixStart ||
        trackNameError(name) !== null
    ) {
        return null;
    }
    const range = rangeFromOffsets(doc.lines, {
        end: word.end,
        start: suffixStart,
    });
    const groups = doc.validation.validTracks.filter(
        ({ body, name: { value } }) => {
            const root = rootOf(body, doc.scopes);
            return (
                value !== name &&
                isGlobal(root, doc.scopes) &&
                root.name === '$group'
            );
        },
    );
    return {
        items: groups.map(({ name: { value } }) => ({
            detail: 'Track group',
            kind: CompletionItemKind.Variable,
            label: value,
            sortText: '0',
            textEdit: { newText: value, range },
        })),
        only: word.isLabel,
    };
}
