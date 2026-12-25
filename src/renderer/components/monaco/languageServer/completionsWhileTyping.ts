import * as vscode from 'vscode';
import type { ProvideCompletionItemsSignature } from 'vscode-languageclient';

/** `range` in the text before `typed` characters followed `position`. */
function beforeTyping(
    range: vscode.Range,
    position: vscode.Position,
    typed: number,
): vscode.Range {
    const { end } = range;
    return end.line === position.line && end.isAfter(position)
        ? new vscode.Range(
              range.start,
              end.with({
                  character: Math.max(
                      position.character,
                      end.character - typed,
                  ),
              }),
          )
        : range;
}

/**
 * The completions at `position`, asked for again for as long as typing after
 * it leaves them unanswered: the server answers nothing about text that has
 * changed, and the editor would close the list it is waiting to show. The
 * editor filters the answer by what was typed, and takes ranges in the text
 * it asked about.
 */
export async function completionsWhileTyping(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.CompletionContext,
    token: vscode.CancellationToken,
    next: ProvideCompletionItemsSignature,
): Promise<vscode.CompletionItem[] | vscode.CompletionList | null | undefined> {
    const line = () =>
        document.lineCount > position.line
            ? document.lineAt(position.line).text
            : '';
    const asked = line();
    const before = asked.slice(0, position.character);
    while (true) {
        const { version } = document;
        const typed = line().length - asked.length;
        const result = await next(document, position, context, token);
        if (result) {
            const items = Array.isArray(result) ? result : result.items;
            for (const item of typed > 0 ? items : []) {
                if (item.range instanceof vscode.Range) {
                    item.range = beforeTyping(item.range, position, typed);
                } else if (item.range) {
                    const { inserting, replacing } = item.range;
                    item.range = {
                        inserting: beforeTyping(inserting, position, typed),
                        replacing: beforeTyping(replacing, position, typed),
                    };
                }
            }
            return result;
        }
        if (
            token.isCancellationRequested ||
            document.version === version ||
            !line().startsWith(before)
        ) {
            return result;
        }
    }
}
