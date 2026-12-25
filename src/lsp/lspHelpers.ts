import type {
    Range,
    TextEdit,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import type { LineIndex, SourceEdit, SourceSpan } from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';

export const FILE_START: Range = {
    end: { character: 0, line: 0 },
    start: { character: 0, line: 0 },
};

export function rangeFromOffsets(
    lines: LineIndex,
    { end, start }: SourceSpan,
): Range {
    return { end: lines.positionAt(end), start: lines.positionAt(start) };
}

/** Text that only the same range has. */
export function rangeKey({ end, start }: Range): string {
    return `${start.line}:${start.character}-${end.line}:${end.character}`;
}

export function offsetRangeFromLspRange(
    lines: LineIndex,
    range: Range,
): SourceSpan {
    return {
        end: lines.offsetAt(range.end.line, range.end.character),
        start: lines.offsetAt(range.start.line, range.start.character),
    };
}

/** `edit` of the text whose lines are `lines`. */
export function lspEdit(lines: LineIndex, edit: SourceEdit): TextEdit {
    return { newText: edit.text, range: rangeFromOffsets(lines, edit) };
}

export function versionedWorkspaceEdit(
    doc: OpenDocumentState,
    edits: TextEdit[],
): WorkspaceEdit {
    return {
        documentChanges: [
            {
                edits,
                textDocument: {
                    uri: doc.uri,
                    version: doc.version,
                },
            },
        ],
    };
}
