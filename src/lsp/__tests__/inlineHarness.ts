import { describe, expect, test } from 'vitest';
import type { CodeAction } from 'vscode-languageserver-protocol';
import { atCursor } from './cursorText';
import { applyCodeAction } from './lspTestHarness';
import { client } from './sharedClient';

let count = 0;

/**
 * Opens a patch, and gives the request for the ways to inline the name that
 * `|` is before.
 */
export function openInline(marked: string): {
    ask: () => Promise<CodeAction[]>;
    uri: string;
} {
    const uri = `file:///inline-${count++}.sl`;
    const { position, text } = atCursor(marked);
    client.open(uri, text);
    const ask = () =>
        client.request<CodeAction[]>('textDocument/codeAction', {
            context: {
                diagnostics: [],
                only: ['refactor.inline'],
                triggerKind: 1,
            },
            range: { end: position, start: position },
            textDocument: { uri },
        });
    return { ask, uri };
}

/**
 * The patch after inlining the name that `|` is before, or null when that is
 * not offered, and the errors that it adds.
 */
async function inline(marked: string): Promise<{
    text: string;
    added: string[];
} | null> {
    const { ask, uri } = openInline(marked);
    const actions = await ask();
    try {
        if (actions.length === 0) {
            return null;
        }
        expect(actions.map(({ kind }) => kind)).toEqual([
            'refactor.inline.variable',
        ]);
        const before = await client.diagnostics(uri);
        const { diagnostics, text } = await applyCodeAction(
            client,
            uri,
            actions[0],
        );
        const known = before.map(({ message }) => message);
        return {
            added: diagnostics
                .map(({ message }) => message)
                .filter((message) => !known.includes(message)) as string[],
            text,
        };
    } finally {
        client.close(uri);
    }
}

type InlineCase = [name: string, source: string, expected: string];

/** Tests the exact patch that inlining leaves. */
export function inlines(title: string, cases: readonly InlineCase[]): void {
    describe(title, () => {
        test.each(cases)('%s', async (_name, source, expected) => {
            expect(await inline(source)).toEqual({ added: [], text: expected });
        });
    });
}

/** Tests that inlining is not offered. */
export function refuses(
    title: string,
    cases: readonly (readonly [name: string, source: string])[],
): void {
    describe(title, () => {
        test.each(cases)('%s', async (_name, source) => {
            expect(await inline(source)).toBeNull();
        });
    });
}
