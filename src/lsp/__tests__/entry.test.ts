import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { LspToMainMessage, MainToLspMessage } from '../protocol';
import { completeAt } from './completionHarness';
import {
    createRpcTestClient,
    getRealDeclarations,
    initialize,
} from './lspTestHarness';
import { hintLabels } from './serverRequests';
import { openFake, posixTest } from './tscFixtures';

type Listener = (event: { data: unknown; ports?: unknown[] }) => void;

/** Main's end of a `utilityProcess`, or a window's end of a port. */
function fakePort() {
    const listeners: Record<string, Listener[]> = {};
    const sent: any[] = [];
    let onSent: (message: any) => void = () => {};
    const close = vi.fn();
    return {
        close,
        closed: () => close.mock.calls.length > 0,
        emit(event: string, data?: unknown, ports: unknown[] = []) {
            for (const listener of listeners[event] ?? []) {
                listener({ data, ports });
            }
        },
        on(event: string, listener: Listener) {
            (listeners[event] ??= []).push(listener);
        },
        onSent(listener: (message: any) => void) {
            onSent = listener;
        },
        postMessage(message: unknown) {
            sent.push(message);
            onSent(message);
        },
        sent,
        start() {},
    };
}

/** Starts the process's entry as Main does. The end of the test shuts it down. */
async function startProcess(...args: string[]) {
    const main = fakePort();
    const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);
    const argv = process.argv;
    process.argv = [...argv, ...args];
    Object.assign(process, { parentPort: main });
    vi.resetModules();
    try {
        await import('../entry');
    } finally {
        Reflect.deleteProperty(process, 'parentPort');
        process.argv = argv;
    }
    const send = (message: MainToLspMessage, ports?: unknown[]) =>
        main.emit('message', message, ports);
    const sentOf = <T extends LspToMainMessage['type']>(type: T) =>
        main.sent.filter(
            (msg): msg is Extract<LspToMainMessage, { type: T }> =>
                msg.type === type,
        );
    let isShutDown = false;
    const shutDown = async () => {
        if (!isShutDown) {
            isShutDown = true;
            send({ type: 'shutdown' });
        }
        await vi.waitFor(() => expect(exit).toHaveBeenCalled());
        return exit.mock.calls[0][0];
    };
    onTestFinished(async () => {
        await shutDown();
        exit.mockRestore();
    });
    return {
        exit,
        openWindow() {
            const port = fakePort();
            const { client, receive } = createRpcTestClient((msg) =>
                port.emit('message', msg),
            );
            port.onSent(receive);
            send({ clientId: 'w', type: 'portHandoff' }, [port]);
            return { client, port };
        },
        send,
        sentOf,
        shutDown,
    };
}

/** A process that knows the DSL, and one window of its editor. */
async function startWithWindow(...args: string[]) {
    const server = await startProcess(...args);
    server.send({ type: 'declarationsUpdated', ...getRealDeclarations() });
    const window = server.openWindow();
    await initialize(window.client);
    return { ...server, ...window };
}

test('ready names the session folder, which a shutdown deletes', async () => {
    const { sentOf, shutDown } = await startProcess();
    const [{ sessionDir }] = sentOf('ready');
    expect(fs.existsSync(path.join(sessionDir, 'prelude.d.ts'))).toBe(true);
    expect(await shutDown()).toBe(0);
    expect(fs.existsSync(sessionDir)).toBe(false);
});

test('a ping is answered by its id', async () => {
    const { send, sentOf } = await startProcess();
    send({ id: 4, type: 'ping' });
    expect(sentOf('pong')).toEqual([{ id: 4, type: 'pong' }]);
});

test('Main is told as tsc starts and once it is ready', async () => {
    const { client, sentOf } = await startWithWindow();
    client.open('file:///a.sl', 'kick: $saw(1)');
    await client.diagnostics('file:///a.sl');
    const pid = sentOf('typeChecker')[0].pid;
    expect(sentOf('typeChecker')).toEqual([
        { message: undefined, pid, state: 'starting', type: 'typeChecker' },
        { message: undefined, pid, state: 'ready', type: 'typeChecker' },
    ]);
    expect(pid).toBeGreaterThan(0);
});

posixTest(
    'Main is told that tsc is missing, and a retry starts it',
    async () => {
        const program = openFake(`
        onMessage(({ id, method }) => {
            if (id !== undefined) send({ id, result: method });
        });
    `);
        const moved = `${program.executable}-moved`;
        fs.renameSync(program.executable, moved);
        const { send, sentOf } = await startWithWindow(
            '--tsc',
            program.executable,
        );
        const last = () => sentOf('typeChecker').at(-1);
        await vi.waitFor(() =>
            expect(last()).toEqual({
                message: expect.stringContaining('ENOENT'),
                pid: null,
                state: 'missing',
                type: 'typeChecker',
            }),
        );
        fs.renameSync(moved, program.executable);
        send({ type: 'retryTypeChecker' });
        // tsc starts in real time, slower on a busy machine.
        await vi.waitFor(() => expect(last()?.state).toBe('ready'), {
            timeout: 20_000,
        });
    },
);

test('new declarations reach the checker', async () => {
    const { client, send } = await startWithWindow();
    const uri = 'file:///a.sl';
    client.open(uri, 'kick: $added()');
    const { libSource, libSourceV2, ...rest } = getRealDeclarations();
    const extra = '\ndeclare global { function $added(): Collection; }\n';
    send({
        ...rest,
        libSource: `${libSource}${extra}`,
        libSourceV2: `${libSourceV2}${extra}`,
        type: 'declarationsUpdated',
    });
    expect(await client.diagnostics(uri)).toEqual([]);
});

test('formatting follows new settings', async () => {
    const { client, send } = await startWithWindow();
    const uri = 'file:///a.sl';
    client.open(uri, "const n = 'a';\n");
    send({
        settings: resolvePrettierOptions({ semi: true }),
        type: 'settingsUpdated',
    });
    expect(
        await client.request('textDocument/formatting', {
            options: { insertSpaces: true, tabSize: 2 },
            textDocument: { uri },
        }),
    ).toEqual([]);
});

test('MIDI inputs are offered as devices', async () => {
    const { client, send } = await startWithWindow();
    send({ inputs: ['KeyStep 37'], type: 'midiInputsChanged' });
    const { labels } = await completeAt(client, '$midiCV({ device: "|" })');
    expect(labels).toEqual(['KeyStep 37']);
});

test('assets are offered as paths', async () => {
    const { client, send } = await startWithWindow();
    send({
        assets: [{ kind: 'wav', path: '/wavs/kick.wav' }],
        type: 'assetsChanged',
    });
    const { labels } = await completeAt(client, "$sampler('/|', 5)");
    expect(labels).toEqual(['/wavs/kick.wav']);
});

test('what a run recorded is hinted', async () => {
    const { client, send } = await startWithWindow();
    const uri = 'file:///a.sl';
    const text = 'const v: any = $perc(1)\nkick: $saw(1).amp(v)';
    client.open(uri, text);
    send({
        records: {
            mono: [],
            outputs: [
                {
                    callAnchor: text.indexOf('amp'),
                    output: 'gate',
                    slot: 'factor',
                },
            ],
            uri,
            version: 1,
        },
        type: 'runResultsUpdated',
    });
    expect(await hintLabels(client, uri)).toEqual(['._gate']);
});

test('a patch is compiled for Main, by the id of its request', async () => {
    const { send, sentOf } = await startWithWindow();
    send({
        requestId: 'r1',
        source: 'kick: $saw(1)',
        type: 'compileForRuntime',
    });
    await vi.waitFor(
        () =>
            expect(sentOf('compileForRuntimeResult')).toMatchObject([
                { requestId: 'r1', result: { status: 'ok' } },
            ]),
        { timeout: 10_000 },
    );
});

test('a new window takes the place of the one before it', async () => {
    const started = await startWithWindow();
    const second = started.openWindow();
    expect(started.port.closed()).toBe(true);
    await initialize(second.client);
    second.client.open('file:///a.sl', 'kick: $nope()');
    expect(await second.client.diagnostics('file:///a.sl')).toMatchObject([
        { code: 2552 },
    ]);
});

test('the process stays when its window goes away', async () => {
    const { exit, port, send, sentOf } = await startWithWindow();
    port.emit('close');
    send({ id: 1, type: 'ping' });
    expect(sentOf('pong')).toHaveLength(1);
    expect(exit).not.toHaveBeenCalled();
});
