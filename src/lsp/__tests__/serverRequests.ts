import type { Hover, InlayHint } from 'vscode-languageserver-protocol';
import { EVERYTHING } from './cursorText';
import type { LspTestClient, RpcTestClient } from './lspTestHarness';

export const POSITION = { position: { character: 7, line: 0 } };

export async function errorCodes(from: RpcTestClient, uri: string) {
    const items = await from.diagnostics(uri);
    return items.filter((d) => d.severity === 1).map((d) => d.code);
}

export function hoverAt(from: RpcTestClient, uri: string, character: number) {
    return from.request<Hover | null>('textDocument/hover', {
        position: { character, line: 0 },
        textDocument: { uri },
    });
}

export function hintLabels(from: RpcTestClient, uri: string) {
    return from
        .request<InlayHint[]>('textDocument/inlayHint', {
            range: EVERYTHING,
            textDocument: { uri },
        })
        .then((hints) => hints.map(({ label }) => label));
}

/** Sends the records of a run of `const v: any = $perc(1)\nkick: $saw(1).amp(v)`. */
export function endRun({ server }: LspTestClient, uri: string): void {
    server.updateRunRecords({
        mono: [],
        outputs: [{ callAnchor: 38, output: 'gate', slot: 'factor' }],
        uri,
        version: 1,
    });
}

export function refreshes({ received }: RpcTestClient): (string | undefined)[] {
    return received
        .map(({ method }) => method)
        .filter((method) => method !== undefined);
}
