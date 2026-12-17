import {
    CodeActionKind,
    type CodeAction,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import type { SourceEdit } from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { lspEdit, versionedWorkspaceEdit } from './lspHelpers';
import { addsSyntaxError } from './syntaxCheck';

/** The action that fixes `diagnostic` with `edit`, unless it adds a syntax error. */
export function diagnosticFix(
    doc: OpenDocumentState,
    diagnostic: Diagnostic,
    edit: SourceEdit,
    { isPreferred, title }: { isPreferred: boolean; title: string },
): CodeAction | null {
    return addsSyntaxError(
        doc.text,
        doc.parsed.diagnostics,
        edit,
        doc.parsed.dialect,
    )
        ? null
        : {
              diagnostics: [diagnostic],
              edit: versionedWorkspaceEdit(doc, [lspEdit(doc.lines, edit)]),
              isPreferred,
              kind: CodeActionKind.QuickFix,
              title,
          };
}
