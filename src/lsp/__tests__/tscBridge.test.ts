import { LSPErrorCodes } from 'vscode-languageserver-protocol';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
    errorsOf,
    freezeTsc,
    killTsc,
    MISSPELLED,
    NO_SUCH_NAME,
    openBridge,
    openFake,
    outcome,
    posixTest,
    recordNotifications,
} from './tscFixtures';

posixTest(
    'a request running when tsc is killed answers ContentModified, and the open files come back once',
    async () => {
        const fixture = openBridge();
        const { bridge, session } = fixture;
        const uri = session.virtualUri('a');
        bridge.syncOverlay(uri, 1, MISSPELLED);
        expect(await errorsOf(fixture, uri)).toEqual(NO_SUCH_NAME);
        const firstPid = bridge.pid;

        const recovered = fixture.nextRecovery();
        const sent = await recordNotifications(async () => {
            await freezeTsc(bridge);
            const inFlight = outcome(
                bridge.request('textDocument/diagnostic', {
                    textDocument: { uri },
                }),
            );
            // The request is sent once its microtasks have run.
            await new Promise(setImmediate);
            killTsc(bridge);
            expect((await inFlight).code).toBe(LSPErrorCodes.ContentModified);
            expect(fixture.recoveryCount()).toBe(0);
            await recovered;
        });
        expect(bridge.pid).not.toBe(firstPid);
        expect(
            sent.filter(({ method }) => method === 'textDocument/didOpen'),
        ).toEqual([{ method: 'textDocument/didOpen', pid: bridge.pid, uri }]);
        expect(await errorsOf(fixture, uri)).toEqual(NO_SUCH_NAME);
        expect(fixture.statuses.map(({ state }) => state)).toEqual([
            'starting',
            'ready',
            'restarting',
            'restarting',
            'ready',
        ]);
    },
    20_000,
);

test('an edit sent right after tsc is killed is not lost', async () => {
    const fixture = openBridge();
    const { bridge, session } = fixture;
    const uri = session.virtualUri('a');
    bridge.syncOverlay(uri, 1, 'export {};\n');
    expect(await errorsOf(fixture, uri)).toEqual([]);
    const recovered = fixture.nextRecovery();
    killTsc(bridge);
    for (let version = 2; version < 50; version++) {
        bridge.syncOverlay(uri, version, MISSPELLED);
    }
    await recovered;
    expect(await errorsOf(fixture, uri)).toEqual(NO_SUCH_NAME);
}, 20_000);

posixTest(
    'a cancelled request rejects at once and is cancelled in tsc',
    async () => {
        const program = openFake(`
        onMessage(({ id, method, params }) => {
            if (method === '$/cancelRequest') log('cancel ' + params.id);
            else if (method === 'initialize' || method === 'custom/initializeAPISession')
                send({ id, result: {} });
            else if (id !== undefined) log(method + ' ' + id);
        });
    `);
        const { bridge } = openBridge({ executablePath: program.executable });
        await bridge.start();
        const controller = new AbortController();
        const running = outcome(bridge.request('slow', {}, controller.signal));
        await vi.waitFor(() => expect(program.log().at(-1)).toMatch(/^slow/));
        const id = program.log().at(-1)!.split(' ')[1];
        controller.abort();
        expect((await running).code).toBe(LSPErrorCodes.RequestCancelled);
        await vi.waitFor(() =>
            expect(program.log().at(-1)).toBe(`cancel ${id}`),
        );
        expect(
            (await outcome(bridge.request('slow', {}, controller.signal))).code,
        ).toBe(LSPErrorCodes.RequestCancelled);
    },
);

test('tsc is told of a file once, in order, whenever the edits come', async () => {
    const fixture = openBridge();
    const { bridge, session } = fixture;
    const [a, b, c] = ['a', 'b', 'c'].map((id) => session.virtualUri(id));
    const textDocuments = (
        sent: Awaited<ReturnType<typeof recordNotifications>>,
    ) =>
        sent
            .filter(({ method }) => method.startsWith('textDocument/'))
            .map(({ method, uri }) => [method.slice(13), uri]);

    const starting = await recordNotifications(async () => {
        const ready = bridge.start();
        bridge.syncOverlay(a, 1, 'export {};');
        bridge.syncOverlay(a, 2, MISSPELLED);
        bridge.syncOverlay(b, 1, 'export {};');
        bridge.closeOverlay(b);
        await ready;
    });
    expect(textDocuments(starting)).toEqual([['didOpen', a]]);

    const running = await recordNotifications(async () => {
        bridge.syncOverlay(c, 1, 'export {};');
        bridge.closeOverlay(c);
        bridge.syncOverlay(c, 1, MISSPELLED);
        bridge.syncOverlay(a, 3, 'export {};');
        await bridge.start();
    });
    expect(textDocuments(running)).toEqual([
        ['didOpen', c],
        ['didClose', c],
        ['didOpen', c],
        ['didChange', a],
    ]);
    expect(await errorsOf(fixture, c)).toEqual(NO_SUCH_NAME);
    expect(await errorsOf(fixture, a)).toEqual([]);

    const restarting = await recordNotifications(async () => {
        const recovered = fixture.nextRecovery();
        killTsc(bridge);
        await vi.waitFor(() =>
            expect(fixture.statuses.at(-1)?.state).toBe('restarting'),
        );
        bridge.closeOverlay(c);
        bridge.syncOverlay(b, 1, MISSPELLED);
        await recovered;
    });
    expect(textDocuments(restarting)).toEqual([
        ['didOpen', a],
        ['didOpen', b],
    ]);
}, 20_000);

test('disposing stops tsc and rejects whatever waits for it', async () => {
    const { bridge } = openBridge();
    const starting = outcome(bridge.start());
    const pid = bridge.pid!;
    await bridge.dispose();
    expect((await starting).code).toBe(LSPErrorCodes.ServerCancelled);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
    expect((await outcome(bridge.request('anything', {}))).code).toBe(
        LSPErrorCodes.ServerCancelled,
    );
    expect((await outcome(bridge.retry())).code).toBe(
        LSPErrorCodes.ServerCancelled,
    );
});

posixTest('disposing cancels a restart', async () => {
    const program = openFake('process.exit(1);');
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    await outcome(bridge.start());
    expect(statuses.at(-1)?.state).toBe('restarting');
    expect(vi.getTimerCount()).toBe(1);
    await bridge.dispose();
    expect(vi.getTimerCount()).toBe(0);
});

posixTest('crashes more than a minute old do not count', async () => {
    const program = openFake('process.exit(1);');
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    const crash = async (launch: () => unknown) => {
        const before = statuses.length;
        await launch();
        // The program exits in real time, which no fake timer waits for.
        while (statuses.length < before + 2) {
            await new Promise(setImmediate);
        }
        return statuses.slice(before).map(({ state }) => state);
    };
    const crashAfter = (ms: number) =>
        crash(() => vi.advanceTimersByTimeAsync(ms));
    const first = await crash(() => void bridge.start().catch(() => {}));
    expect(first).toEqual(['starting', 'restarting']);
    for (let i = 0; i < 3; i++) {
        expect(await crashAfter(2_000)).toEqual(['restarting', 'restarting']);
    }
    expect(program.log()).toHaveLength(4);
    vi.setSystemTime(Date.now() + 60_000);
    // Four crashes expired: the next wait is the first, and none pauses.
    expect(await crashAfter(2_000)).toEqual(['restarting', 'restarting']);
    expect(await crashAfter(100)).toEqual(['restarting', 'restarting']);
    expect(program.log()).toHaveLength(6);
});

test('a request cancelled before it starts waiting leaves nothing unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    onTestFinished(() => void process.off('unhandledRejection', unhandled));
    const { bridge, statuses } = openBridge({
        executablePath: '/no/such/tsc',
    });
    const signal = AbortSignal.abort();
    for (const run of [
        () => bridge.request('anything', {}, signal),
        () => bridge.request('anything', {}, signal),
        () => bridge.getApi(signal),
        () => bridge.getSyncedApi('file:///a.ts', signal),
    ]) {
        expect((await outcome(run())).code).toBe(
            LSPErrorCodes.RequestCancelled,
        );
        await new Promise(setImmediate);
    }
    await vi.waitFor(() => expect(statuses.at(-1)?.state).toBe('missing'));
    expect((await outcome(bridge.request('anything', {}, signal))).code).toBe(
        LSPErrorCodes.RequestCancelled,
    );
    await new Promise(setImmediate);
    expect(unhandled).not.toHaveBeenCalled();
});

posixTest('a request can be cancelled while tsc starts', async () => {
    const program = openFake(
        'onMessage(() => {}); setInterval(() => {}, 1e3);',
    );
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
    });
    const controller = new AbortController();
    const waiting = outcome(bridge.request('anything', {}, controller.signal));
    await vi.waitFor(() => expect(program.log()).toEqual(['started']));
    controller.abort();
    expect((await waiting).code).toBe(LSPErrorCodes.RequestCancelled);
    expect(statuses.map(({ state }) => state)).toEqual(['starting']);
});

posixTest.each([
    ...['{', 'null', '1', '[]'].map((body) => [
        `sends ${body}`,
        `process.stdout.write('Content-Length: ${body.length}\\r\\n\\r\\n${body}');`,
    ]),
    ['prints plain text', `process.stdout.write('panic: something\\n');`],
    [
        'closes its input',
        `process.stdin.destroy(); fs.closeSync(0); log('closed');`,
    ],
    ['closes its output', `fs.closeSync(1);`],
])('a running tsc that %s is restarted', async (_name, breakIt) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => void vi.restoreAllMocks());
    const program = openFake(`
        onMessage(({ id, method }) => {
            if (method === 'break') {
                ${breakIt}
            } else if (id !== undefined) send({ id, result: {} });
        });
        process.on('uncaughtException', () => {});
        setInterval(() => {}, 1e3);
    `);
    const { bridge } = openBridge({ executablePath: program.executable });
    const broken = outcome(bridge.request('break', {}));
    const pid = bridge.pid!;
    if (breakIt.includes('closed')) {
        await vi.waitFor(() => expect(program.log()).toContain('closed'));
        expect((await outcome(bridge.request('anything', {}))).code).toBe(
            LSPErrorCodes.ContentModified,
        );
    }
    expect((await broken).code).toBe(LSPErrorCodes.ContentModified);
    expect(await bridge.request('anything', {})).toEqual({});
    expect(bridge.pid).not.toBe(pid);
});

test('text that tsc cannot hold is checked in a form it can', async () => {
    const fixture = openBridge();
    const { bridge, session } = fixture;
    const uri = session.virtualUri('a');
    bridge.syncOverlay(uri, 1, `export const a = '\uD800';\n`);
    expect(await errorsOf(fixture, uri)).toEqual([]);
    bridge.syncOverlay(uri, 2, `export const a: string = 1;\n`);
    expect(await errorsOf(fixture, uri)).toEqual([
        "Type 'number' is not assignable to type 'string'.",
    ]);
});

test('the time limit of a compile ends with the compile', async () => {
    const { bridge } = openBridge({ compileTimeoutMs: 1_000 });
    await bridge.start();
    const { pid } = bridge;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    expect((await bridge.transpileModule('const a = 1')).outputText).toContain(
        'const a = 1',
    );
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await bridge.transpileModule('const b = 2');
    expect(bridge.pid).toBe(pid);
});
