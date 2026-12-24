import * as vscode from 'vscode';

/**
 * `diagnostics` with what is reported about a `_`, which stands for code still
 * to be written, as one note at each.
 */
export function noteHoles<T extends vscode.Diagnostic>(
    document: Pick<vscode.TextDocument, 'getText'>,
    diagnostics: readonly T[],
): T[] {
    const noted = new Set<string>();
    return diagnostics.filter((diagnostic) => {
        const { range } = diagnostic;
        if (document.getText(range) !== '_') {
            return true;
        }
        const at = `${range.start.line}:${range.start.character}`;
        if (noted.has(at)) {
            return false;
        }
        noted.add(at);
        diagnostic.message = 'Still to be written';
        diagnostic.severity = vscode.DiagnosticSeverity.Hint;
        diagnostic.code = undefined;
        diagnostic.relatedInformation = undefined;
        return true;
    });
}
