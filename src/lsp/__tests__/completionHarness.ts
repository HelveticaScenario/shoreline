import type {
    CompletionContext,
    CompletionItem,
    CompletionList,
    TextEdit,
} from 'vscode-languageserver-protocol';
import { atCursor } from './cursorText';
import { applyEdits, type RpcTestClient } from './lspTestHarness';

export interface Completed {
    /** Whether more may be offered as typing goes on. */
    isIncomplete: boolean;
    items: CompletionItem[];
    labels: string[];
    /** The patch after `label` is accepted. */
    accept: (label: string) => string;
}

const uris = new WeakMap<RpcTestClient, string>();
let opened = 0;

/**
 * What `client` is offered at the `|` in `patch`, which stays open until it
 * asks about another.
 */
export async function completeAt(
    client: RpcTestClient,
    patch: string,
    context?: CompletionContext,
): Promise<Completed> {
    const { position, text } = atCursor(patch);
    const last = uris.get(client);
    if (last) {
        client.close(last);
    }
    const uri = `file:///complete-${opened++}.sl`;
    uris.set(client, uri);
    client.open(uri, text);
    const { isIncomplete, items } = await client.request<CompletionList>(
        'textDocument/completion',
        {
            context,
            position,
            textDocument: { uri },
        },
    );
    return {
        accept: (label) => {
            const item = items.find((i) => i.label === label);
            return applyEdits(text, [item!.textEdit as TextEdit]);
        },
        isIncomplete,
        items,
        labels: items.map(({ label }) => label),
    };
}

/** A trigger character that was typed. */
export function typed(triggerCharacter: string): CompletionContext {
    return { triggerCharacter, triggerKind: 2 };
}
