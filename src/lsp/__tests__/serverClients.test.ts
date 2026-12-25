import { ErrorCodes, LSPErrorCodes } from 'vscode-languageserver-protocol';
import { expect, onTestFinished, test } from 'vitest';
import {
    connectTestClient,
    createLspTestClient,
    getRealDeclarations,
    initialize,
    type LspTestClient,
    type RpcTestClient,
} from './lspTestHarness';
import {
    POSITION,
    endRun,
    errorCodes,
    hintLabels,
    hoverAt,
    refreshes,
} from './serverRequests';

/** A patch whose global name every other open patch can read. */
const DECLARES_GLOBAL = 'declare global { const fromOther: number }';
const READS_GLOBAL = 'kick: $saw(fromOther)';
const RAN = 'const v: any = $perc(1)\nkick: $saw(1).amp(v)';

/** A server for one test, which the test's end disposes. */
async function ownServer(): Promise<LspTestClient> {
    const own = await createLspTestClient();
    onTestFinished(() => own.dispose());
    return own;
}

/** Another client of `own`'s server, initialized. */
async function nextClient(own: LspTestClient) {
    const next = connectTestClient(own.server);
    await initialize(next);
    return next;
}

/** The errors `client` sees in a patch that reads `fromOther`. */
async function readsGlobal(client: RpcTestClient): Promise<unknown[]> {
    client.open('file:///reads.sl', READS_GLOBAL);
    return errorCodes(client, 'file:///reads.sl');
}

test.each([
    ['before its patch opens', true],
    ['after its patch opens', false],
])(
    'records of a run that a reload outlives, %s, are dropped',
    async (_name, endsBeforeOpen) => {
        const own = await ownServer();
        const uri = 'file:///late.sl';
        own.open(uri, RAN);
        if (!endsBeforeOpen) {
            // The compile tells the run's opening, whenever its records come.
            await own.server.compileForRuntime({
                requestId: 'r',
                source: RAN,
                type: 'compileForRuntime',
                uri,
            });
        }
        const second = await nextClient(own);
        if (endsBeforeOpen) {
            endRun(own, uri);
        }
        second.open(uri, '// a totally unrelated new patch text\nk: $saw(1)');
        if (!endsBeforeOpen) {
            endRun(own, uri);
        }
        expect(await hintLabels(second, uri)).toEqual([]);
    },
);

test('a port whose client shut down closes when another replaces it', async () => {
    const own = await ownServer();
    const first = await nextClient(own);
    await first.request('shutdown');
    expect(first.closed).toBe(false);
    const second = await nextClient(own);
    expect(first.closed).toBe(true);

    const uri = 'file:///patch-after-shutdown.sl';
    second.open(uri, 'kick: $saw(1)');
    first.disconnect();
    expect(await hoverAt(second, uri, 7)).not.toBeNull();
});

test('disposing the server closes the port of a client that shut down', async () => {
    const own = await createLspTestClient();
    const client = await nextClient(own);
    await client.request('shutdown');
    expect(client.closed).toBe(false);
    await own.dispose();
    expect(client.closed).toBe(true);
});

test('a client that shuts down and connects again gets every answer', async () => {
    const own = await ownServer();
    const uri = 'file:///patch-reconnect.sl';
    const { pid } = own.server.bridge;
    const useAndShutDown = async (each: RpcTestClient) => {
        each.open(uri, 'kick: $saw("c2").nope()');
        expect(await hoverAt(each, uri, 7)).not.toBeNull();
        expect(await errorCodes(each, uri)).toEqual([2339]);
        expect(await own.compile('kick: $saw(1)')).toMatchObject({
            status: 'ok',
        });
        expect(await each.request('shutdown')).toBeNull();
        await expect(hoverAt(each, uri, 7)).rejects.toMatchObject({
            code: ErrorCodes.InvalidRequest,
        });
        each.notify('exit');
    };
    await useAndShutDown(own);
    await useAndShutDown(await nextClient(own));
    expect(own.server.bridge.pid).toBe(pid);
});

test('a shutdown stops the requests before it', async () => {
    const own = await ownServer();
    const uri = 'file:///patch-shutdown.sl';
    own.open(uri, 'kick: $saw(220)');
    const { result } = own.start('textDocument/hover', {
        ...POSITION,
        textDocument: { uri },
    });
    const answered = expect(result).rejects.toMatchObject({
        code: LSPErrorCodes.RequestCancelled,
    });
    await own.request('shutdown');
    await answered;
});

test('a patch opened after a shutdown is not checked', async () => {
    const own = await ownServer();
    const first = await nextClient(own);
    await first.request('shutdown');
    first.open('file:///declares.sl', DECLARES_GLOBAL);
    expect(await readsGlobal(await nextClient(own))).toEqual([2304]);
});

test('a failure with no code of its own answers InternalError', async () => {
    const own = await ownServer();
    await expect(
        own.request('textDocument/hover', { position: POSITION }),
    ).rejects.toMatchObject({ code: ErrorCodes.InternalError });
});

test.each([
    ['replaced', false],
    ['closed', true],
])('a port that is %s is closed', async (_name, disconnects) => {
    const own = await ownServer();
    const first = await nextClient(own);
    if (disconnects) {
        first.disconnect();
    }
    await nextClient(own);
    expect(first.closed).toBe(true);
});

test.each([
    ['replaced', false],
    ['closed', true],
])(
    'a port that is %s takes its patches with it',
    async (_name, disconnects) => {
        const own = await ownServer();
        const first = await nextClient(own);
        first.open('file:///declares.sl', DECLARES_GLOBAL);
        expect(await readsGlobal(first)).toEqual([]);
        if (disconnects) {
            first.disconnect();
        }
        expect(await readsGlobal(await nextClient(own))).toEqual([2304]);
    },
);

test.each([
    ['replaced', false],
    ['closed', true],
])(
    'a port that is %s takes the records of its runs with it',
    async (_name, disconnects) => {
        const own = await ownServer();
        const first = await nextClient(own);
        const uri = 'file:///patch-port.sl';
        first.open(uri, RAN);
        endRun(own, uri);
        expect(await hintLabels(first, uri)).toEqual(['._gate']);
        if (disconnects) {
            first.disconnect();
        }
        const second = await nextClient(own);
        second.open(uri, RAN);
        expect(await hintLabels(second, uri)).toEqual([]);
    },
);

test('a port that is replaced gets no answer to what it asked', async () => {
    const own = await ownServer();
    const first = await nextClient(own);
    const uri = 'file:///patch-port.sl';
    first.open(uri, RAN);
    first.start('textDocument/diagnostic', { textDocument: { uri } });
    const before = first.received.length;
    const second = await nextClient(own);
    second.open(uri, RAN);
    expect(await second.diagnostics(uri)).toEqual([]);
    expect(first.received).toHaveLength(before);
});

test('a cancel sent before a request does not stop it', async () => {
    const own = await ownServer();
    const first = await nextClient(own);
    const uri = 'file:///patch-port.sl';
    first.open(uri, RAN);
    // Both clients count their requests from 0, so the new client's next request takes this id.
    const { id } = first.start('textDocument/diagnostic', {
        textDocument: { uri },
    });
    const second = await nextClient(own);
    second.cancel(id);
    second.open(uri, RAN);
    expect(await second.diagnostics(uri)).toEqual([]);
});

test('a client takes no requests before it is initialized', async () => {
    const { docsIndex, libSource, schemas } = getRealDeclarations();
    const own = await ownServer();
    const late = connectTestClient(own.server);
    own.server.updateDeclarations(libSource, docsIndex, schemas);
    expect(late.received).toEqual([]);
    await initialize(late);
    own.server.updateDeclarations(libSource, docsIndex, schemas);
    expect(refreshes(late)).toEqual([
        'workspace/diagnostic/refresh',
        'workspace/inlayHint/refresh',
    ]);
});
