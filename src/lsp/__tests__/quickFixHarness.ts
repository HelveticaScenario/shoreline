import type { CodeAction, Diagnostic } from 'vscode-languageserver-protocol';
import { client } from './sharedClient';

let opened = 0;

export function open(text: string): string {
    const uri = `file:///quick-fix-${opened++}.sl`;
    client.open(uri, text);
    return uri;
}

export function quickFixes(
    uri: string,
    range: Diagnostic['range'],
    diagnostics: Diagnostic[],
): Promise<CodeAction[]> {
    return client.request('textDocument/codeAction', {
        context: { diagnostics, only: ['quickfix'] },
        range,
        textDocument: { uri },
    });
}
