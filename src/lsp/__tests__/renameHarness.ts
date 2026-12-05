import { describe, expect, test } from 'vitest';
import {
    LSPErrorCodes,
    type TextEdit,
    type WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { atCursor } from './cursorText';
import { applyEdits } from './lspTestHarness';
import { client } from './sharedClient';

let opened = 0;

export async function ask<T>(
    method: string,
    marked: string,
    params: object = {},
): Promise<{ answer: T; text: string; uri: string }> {
    const { position, text } = atCursor(marked);
    const uri = `file:///rename-${opened++}.sl`;
    client.open(uri, text, 7);
    try {
        const answer = await client.request<T>(`textDocument/${method}`, {
            ...params,
            position,
            textDocument: { uri },
        });
        return { answer, text, uri };
    } finally {
        client.close(uri);
    }
}

/** The patch after a rename. */
export async function renamed(
    marked: string,
    newName: string,
): Promise<string> {
    const { answer, text, uri } = await ask<WorkspaceEdit>('rename', marked, {
        newName,
    });
    expect(answer.documentChanges).toHaveLength(1);
    const [change] = answer.documentChanges as {
        edits: TextEdit[];
        textDocument: object;
    }[];
    expect(change.textDocument).toEqual({ uri, version: 7 });
    return applyEdits(text, change.edits);
}

async function errorsIn(text: string): Promise<unknown[]> {
    const uri = `file:///renamed-${opened++}.sl`;
    client.open(uri, text);
    const items = await client.diagnostics(uri);
    client.close(uri);
    return items.filter((d) => d.severity === 1).map((d) => d.message);
}

type Row = readonly [
    name: string,
    /** `|` marks where the rename is asked for. */
    marked: string,
    newName: string,
    /** The patch after the rename, or why it is refused. */
    expected: string,
];

/** Tests the patch that each rename leaves, which has no errors. */
export function renames(title: string, rows: readonly Row[]): void {
    describe(title, () => {
        test.each(rows)('%s', async (_name, marked, newName, expected) => {
            expect(await renamed(marked, newName)).toBe(expected);
            expect(await errorsIn(expected)).toEqual([]);
        });
    });
}

/** Tests the reason each rename is refused for. */
export function refusesRename(title: string, rows: readonly Row[]): void {
    describe(title, () => {
        test.each(rows)('%s', async (_name, marked, newName, message) => {
            await expect(ask('rename', marked, { newName })).rejects.toEqual(
                refusal(message),
            );
        });
    });
}

export const refusal = (message: string) =>
    expect.objectContaining({ code: LSPErrorCodes.RequestFailed, message });

export const taken = (name: string) =>
    `${name} already names something else here`;

export const NOT_OURS = 'Only a name the patch declares can be renamed';
export const NO_NAME = 'There is no name to rename here';
export const CHANNEL = "Rename a track from its name, not its label's channel";

/** Why a track cannot have a name, or another name cannot be a track's. */
export const declared = (name: string) =>
    `${name} cannot be used here: \`${name}\`: ${name} is already declared, and a track label declares its name too`;
