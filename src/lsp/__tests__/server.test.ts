import * as fs from 'node:fs';
import { expect, test, vi } from 'vitest';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import {
    LSPErrorCodes,
    type CodeAction,
    type CompletionList,
    type DocumentSymbol,
} from 'vscode-languageserver-protocol';
import {
    applyCodeAction,
    connectTestClient,
    createLspTestClient,
    getRealDeclarations,
} from './lspTestHarness';
import { EVERYTHING } from './cursorText';
import {
    POSITION,
    endRun,
    errorCodes,
    hintLabels,
    hoverAt,
    refreshes,
} from './serverRequests';
import { client, startClient } from './sharedClient';

startClient();

test('initialize names the server and what it can do', async () => {
    const own = await createLspTestClient();
    const again = connectTestClient(own.server);
    const { result } = again.start('initialize', { capabilities: {} });
    expect(await result).toEqual({
        capabilities: {
            codeActionProvider: {
                codeActionKinds: [
                    'quickfix',
                    'refactor.extract.constant',
                    'refactor.extract.function',
                    'refactor.inline.variable',
                ],
            },
            completionProvider: {
                resolveProvider: true,
                triggerCharacters: ['.', '"', "'", '`', '/', '#', ':', '~'],
            },
            definitionProvider: true,
            diagnosticProvider: {
                interFileDependencies: false,
                workspaceDiagnostics: false,
            },
            documentFormattingProvider: true,
            documentHighlightProvider: true,
            documentSymbolProvider: true,
            foldingRangeProvider: true,
            hoverProvider: true,
            implementationProvider: true,
            inlayHintProvider: true,
            positionEncoding: 'utf-16',
            referencesProvider: true,
            renameProvider: { prepareProvider: true },
            selectionRangeProvider: true,
            semanticTokensProvider: {
                full: true,
                legend: {
                    tokenModifiers: ['declaration', 'readonly'],
                    tokenTypes: ['variable'],
                },
            },
            signatureHelpProvider: {
                retriggerCharacters: [')'],
                triggerCharacters: ['(', ',', '<'],
            },
            textDocumentSync: { change: 2, openClose: true },
            typeDefinitionProvider: true,
        },
        serverInfo: { name: 'shoreline-lsp', version: '1.0.0' },
    });
    await own.dispose();
});

test('new declarations reach the checker without restarting it', async () => {
    const { libSource, docsIndex, schemas } = getRealDeclarations();
    const uri = 'file:///patch-hotreload.sl';
    client.open(uri, 'kick: $hotReloadTestGlobal()', 1);
    const { pid } = client.server.bridge;
    expect(pid).toBeDefined();
    const labels = async () =>
        (
            await client.request<CompletionList>('textDocument/completion', {
                position: { character: 7, line: 0 },
                textDocument: { uri },
            })
        ).items.map(({ label }) => label);

    expect(await errorCodes(client, uri)).toEqual([2304]);
    expect(await labels()).not.toContain('$hotReloadTestGlobal');

    const extended =
        libSource +
        '\ndeclare global { function $hotReloadTestGlobal(): Collection; }\n';
    const before = refreshes(client).length;
    client.server.updateDeclarations(extended, docsIndex, schemas);
    expect(refreshes(client).slice(before)).toEqual([
        'workspace/diagnostic/refresh',
        'workspace/inlayHint/refresh',
    ]);

    expect(await client.diagnostics(uri)).toEqual([]);
    expect(await labels()).toContain('$hotReloadTestGlobal');
    expect(client.server.bridge.pid).toBe(pid);

    client.server.updateDeclarations(libSource, docsIndex, schemas);
    client.close(uri);
});

test('a method the server does not have answers MethodNotFound', async () => {
    await expect(
        client.request('shoreline/noSuchMethod', {}),
    ).rejects.toMatchObject({ code: -32601 });
});

test('settings replace every setting before them', async () => {
    const uri = 'file:///patch-settings.sl';
    client.open(uri, "const n = 'a';\n");
    const formats = async () =>
        (
            await client.request<unknown[]>('textDocument/formatting', {
                options: { insertSpaces: true, tabSize: 2 },
                textDocument: { uri },
            })
        ).length > 0;
    expect(await formats()).toBe(true);
    try {
        client.server.updateSettings(resolvePrettierOptions({ semi: true }));
        expect(await formats()).toBe(false);
        client.server.updateSettings(
            resolvePrettierOptions({ printWidth: 80 }),
        );
        expect(await formats()).toBe(true);
    } finally {
        client.server.updateSettings(resolvePrettierOptions());
        client.close(uri);
    }
});

test('a code action edits the version it was asked about', async () => {
    const uri = 'file:///patch-action.sl';
    client.open(uri, 'const v = 220 + 1\nkick: $saw(v)', 7);
    const [action] = (
        await client.request<CodeAction[]>('textDocument/codeAction', {
            context: { diagnostics: [], only: ['refactor.extract.constant'] },
            range: {
                end: { character: 17, line: 0 },
                start: { character: 10, line: 0 },
            },
            textDocument: { uri },
        })
    ).filter(({ kind }) => kind === 'refactor.extract.constant');
    expect(action.edit?.documentChanges).toMatchObject([
        { textDocument: { uri, version: 7 } },
    ]);
    const { diagnostics } = await applyCodeAction(client, uri, action);
    expect(diagnostics).toEqual([]);
    client.close(uri);
});

/** A request tsc answers, and one the server answers alone. */
const REQUESTS: [string, object][] = [
    ['textDocument/documentSymbol', {}],
    ['textDocument/hover', POSITION],
];

/** Asks `method` about a patch, and returns before it can answer. */
function startOn(uri: string, method: string, params: object) {
    return client.start(method, {
        range: EVERYTHING,
        ...params,
        textDocument: { uri },
    });
}

test.each(REQUESTS)(
    '%s about text that changes under it answers ContentModified',
    async (method, params) => {
        const uri = `file:///patch-stale-${method}.sl`;
        client.open(uri, 'kick: $saw(220)');
        const { result } = startOn(uri, method, params);
        client.edit(uri, {
            range: {
                end: { character: 0, line: 0 },
                start: { character: 0, line: 0 },
            },
            text: '\n\n',
        });
        await expect(result).rejects.toMatchObject({
            code: LSPErrorCodes.ContentModified,
        });
        client.close(uri);
    },
);

test('a patch closed and opened again under a request is a changed patch', async () => {
    const uri = 'file:///patch-reopened.sl';
    client.open(uri, 'kick: $saw(220)');
    const { result } = startOn(uri, 'textDocument/documentSymbol', {});
    client.close(uri);
    client.open(uri, 'a: $saw(1)');
    await expect(result).rejects.toMatchObject({
        code: LSPErrorCodes.ContentModified,
    });
    const symbols = await client.request<DocumentSymbol[]>(
        'textDocument/documentSymbol',
        { textDocument: { uri } },
    );
    expect(symbols.map(({ name }) => name)).toEqual(['a']);
    client.close(uri);
});

test.each(REQUESTS)('%s can be cancelled', async (method, params) => {
    const uri = `file:///patch-cancel-${method}.sl`;
    client.open(uri, 'kick: $saw(220)');
    const { id, result } = startOn(uri, method, params);
    client.cancel(id);
    await expect(result).rejects.toMatchObject({
        code: LSPErrorCodes.RequestCancelled,
    });
    client.close(uri);
});

test('a cancelled request is cancelled in tsc too', async () => {
    const uri = 'file:///patch-cancel-tsc.sl';
    client.open(uri, 'kick: $saw(220)');
    const signals: AbortSignal[] = [];
    const asked = vi
        .spyOn(client.server.bridge, 'request')
        .mockImplementation((_method, _params, signal) => {
            signals.push(signal!);
            return new Promise(() => {});
        });
    const { id, result } = startOn(uri, 'textDocument/hover', POSITION);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    client.cancel(id);
    await expect(result).rejects.toMatchObject({
        code: LSPErrorCodes.RequestCancelled,
    });
    expect(signals[0].aborted).toBe(true);
    asked.mockRestore();
    client.close(uri);
});

test('run records follow their text, and go when it cannot be followed', async () => {
    const uri = 'file:///patch-records.sl';
    const text = 'const v: any = $perc(1)\nkick: $saw(1).amp(v)';
    const records = (version: number) => ({
        mono: [],
        outputs: [
            { callAnchor: text.indexOf('amp'), output: 'gate', slot: 'factor' },
        ],
        uri,
        version,
    });
    const shown = () => hintLabels(client, uri);
    client.open(uri, text, 3);

    client.server.updateRunRecords(records(3));
    expect(await shown()).toEqual(['._gate']);
    client.change(uri, `\n${text}`, 4);
    expect(await shown()).toEqual(['._gate']);

    client.server.updateRunRecords(records(9));
    expect(await shown()).toEqual([]);

    client.server.updateRunRecords(records(4));
    client.close(uri);
    client.open(uri, text, 1);
    expect(await shown()).toEqual([]);
    client.close(uri);

    // Records that come before their patch opens wait for it.
    client.server.updateRunRecords(records(5));
    client.open(uri, text, 5);
    expect(await shown()).toEqual(['._gate']);
    client.close(uri);

    client.server.updateRunRecords(records(57));
    client.open(uri, text, 1);
    client.change(uri, text, 57);
    expect(await shown()).toEqual([]);
    client.close(uri);
});

test('run records of an earlier opening of a patch are dropped', async () => {
    const own = await createLspTestClient();
    const uri = 'file:///patch-late-run.sl';
    const source = 'const v: any = $perc(1)\nkick: $saw(1).amp(v)';
    const unrelated = '// a totally unrelated new patch text\nk: $saw(1)';
    const startRun = (text: string) =>
        own.server.compileForRuntime({
            requestId: 'r',
            source: text,
            type: 'compileForRuntime',
            uri,
        });

    own.open(uri, source);
    await startRun(source);
    own.close(uri);
    endRun(own, uri);
    own.open(uri, unrelated);
    expect(await hintLabels(own, uri)).not.toContain('._gate');
    endRun(own, uri);
    expect(await hintLabels(own, uri)).not.toContain('._gate');
    own.close(uri);

    own.open(uri, source);
    await startRun(source);
    endRun(own, uri);
    expect(await hintLabels(own, uri)).toContain('._gate');
    await own.dispose();
});

test('a patch is checked and formatted without tsc', async () => {
    const own = await createLspTestClient({
        tscExecutablePath: '/no/such/tsc',
    });
    const uri = 'file:///patch-no-tsc.sl';
    own.open(uri, 'kick: $saw(1)\nconst = 1');
    expect(await own.diagnostics(uri)).toMatchObject([{ code: 'SL1000' }]);
    own.change(uri, 'const   n = 1', 2);
    expect(
        await own.request('textDocument/formatting', {
            options: { insertSpaces: true, tabSize: 2 },
            textDocument: { uri },
        }),
    ).not.toEqual([]);
    await expect(hoverAt(own, uri, 8)).rejects.toThrow();
    await own.dispose();
});

// Windows cannot delete a folder while tsc runs in it.
test.skipIf(process.platform === 'win32')(
    'tsc starts again after the system deletes the session folder',
    async () => {
        const own = await createLspTestClient();
        const uri = 'file:///patch-deleted-folder.sl';
        own.open(uri, 'kick: $saw(1)');
        expect(await hoverAt(own, uri, 8)).not.toBeNull();
        fs.rmSync(own.server.sessionDir.paths.root, { recursive: true });
        process.kill(own.server.bridge.pid!, 'SIGKILL');
        await vi.waitFor(
            async () => expect(await hoverAt(own, uri, 8)).not.toBeNull(),
            { interval: 50, timeout: 20_000 },
        );
        await own.dispose();
    },
    30_000,
);

test('disposing the server deletes its session folder', async () => {
    const own = await createLspTestClient();
    const { root } = own.server.sessionDir.paths;
    expect(fs.existsSync(root)).toBe(true);
    await own.dispose();
    expect(fs.existsSync(root)).toBe(false);
});
