import { expect, vi } from 'vitest';
import type { InlayHint } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { EVERYTHING } from './cursorText';
import { applyEdits } from './lspTestHarness';
import { runRecords } from './runRecords';
import { client, startClient } from './sharedClient';

/** A server for the tests of a file, and what they ask it about hints. */
export function setUpInlayHints() {
    let opened = 0;

    startClient();

    function open(source: string): string {
        const uri = `file:///hints-${opened++}.sl`;
        client.open(uri, source);
        return uri;
    }

    function hintsOf(uri: string, range = EVERYTHING): Promise<InlayHint[]> {
        return client.request('textDocument/inlayHint', {
            range,
            textDocument: { uri },
        });
    }

    /** The patch as the editor shows it, with each hint as `‹label›`. */
    async function shown(uri: string, range = EVERYTHING): Promise<string> {
        const hints = await hintsOf(uri, range);
        return applyEdits(
            client.document(uri).text,
            hints.map(({ label, position }) => ({
                newText: `‹${label as string}›`,
                range: { end: position, start: position },
            })),
        );
    }

    /** Sends the server what a run of the open text recorded. */
    function run(uri: string): void {
        const { text, version } = client.document(uri);
        client.server.updateRunRecords(runRecords(text, { uri, version }));
    }

    /** The API a request about the open `uri` asks tsc through. */
    async function apiOf(uri: string) {
        const { bridge } = client.server;
        const doc = client.server['services'].docs.get(uri)!;
        const api = await bridge.getSyncedApi(doc.virtualUri);
        return (api as any).client as {
            apiRequest(method: string): Promise<unknown>;
            sendRequestWithTiming(): Promise<unknown>;
        };
    }

    /** Calls `onAsk` as `api` asks tsc each question, until the spy is restored. */
    function watchQuestions(
        api: Awaited<ReturnType<typeof apiOf>>,
        onAsk: (method: string) => void,
    ) {
        const ask = api.apiRequest.bind(api);
        return vi
            .spyOn(api, 'apiRequest')
            .mockImplementation((method, ...rest: unknown[]) => {
                onAsk(method);
                return (ask as any)(method, ...rest);
            });
    }

    /** Asks for hints of `uri`, whose text `edit` changes before the checker answers. */
    async function editWhileAsking(
        uri: string,
        edit: () => void,
    ): Promise<void> {
        let edited = false;
        const questions = watchQuestions(await apiOf(uri), (method) => {
            if (method === 'getTypeAtLocations' && !edited) {
                edited = true;
                edit();
            }
        });
        await expect(hintsOf(uri)).rejects.toMatchObject({ code: -32801 });
        expect(edited).toBe(true);
        questions.mockRestore();
    }

    /** Replaces the first `from` in the open text with `to`, as typing does. */
    function replace(uri: string, from: string, to: string): void {
        const { text } = client.document(uri);
        const lines = new LineIndex(text);
        const start = text.indexOf(from);
        client.edit(uri, {
            range: {
                end: lines.positionAt(start + from.length),
                start: lines.positionAt(start),
            },
            text: to,
        });
    }

    /** Types `text` before the first `before` in the open text. */
    function type(uri: string, before: string, text: string): void {
        const doc = client.document(uri);
        const at = new LineIndex(doc.text).positionAt(doc.text.indexOf(before));
        client.edit(uri, { range: { end: at, start: at }, text });
    }

    return {
        apiOf,
        get client() {
            return client;
        },
        editWhileAsking,
        hintsOf,
        open,
        replace,
        run,
        shown,
        type,
        watchQuestions,
    };
}
