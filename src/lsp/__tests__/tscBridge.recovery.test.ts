import { LSPErrorCodes } from 'vscode-languageserver-protocol';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
    killTsc,
    openBridge,
    openFake,
    outcome,
    posixTest,
    useFakeClock,
    WAITS_MS,
} from './tscFixtures';
import { createLspTestClient } from './lspTestHarness';

test('the server answers as before after tsc is killed mid-request', async () => {
    const client = await createLspTestClient();
    onTestFinished(() => client.dispose());
    const { bridge } = client.server;
    const uri = 'file:///patch-crash.sl';
    const text = 'kick: $sawXX(220)\nS_verb: $bus()';
    client.open(uri, text);
    const messages = async () =>
        (await client.diagnostics(uri))
            .map(({ message }) => JSON.stringify(message))
            .toSorted();
    const hover = () =>
        client.request('textDocument/hover', {
            position: { character: 1, line: 0 },
            textDocument: { uri },
        });
    // One error from each way of asking tsc: the language server and the API.
    const before = await messages();
    expect(before).toEqual([
        expect.stringContaining('$sawXX'),
        expect.stringContaining('cannot be soloed'),
    ]);
    const hoverBefore = await hover();
    expect(JSON.stringify(hoverBefore)).toContain('kick');

    const refreshes = () =>
        client.received.flatMap(({ method }) =>
            method?.endsWith('/refresh') ? [method] : [],
        );
    const refreshesBefore = refreshes().length;
    const pid = bridge.pid!;
    const inFlight = hover().catch((err: { code: number }) => err.code);
    await new Promise(setImmediate);
    process.kill(pid, 'SIGKILL');
    expect([hoverBefore, LSPErrorCodes.ContentModified]).toContainEqual(
        await inFlight,
    );

    await vi.waitFor(() =>
        expect(refreshes().slice(refreshesBefore)).toEqual([
            'workspace/diagnostic/refresh',
            'workspace/inlayHint/refresh',
        ]),
    );
    expect(bridge.pid).not.toBe(pid);
    expect(await messages()).toEqual(before);
    expect(await hover()).toEqual(hoverBefore);
}, 30_000);

/** A stand-in tsc that ends as it starts while a file named `crash` is beside it. */
function crashingFake() {
    const program = openFake(`
        if (fs.existsSync(__dirname + '/crash')) process.exit(1);
        onMessage(({ id, method }) => {
            if (id !== undefined) send({ id, result: method });
        });
        setInterval(() => {}, 1e3);
    `);
    program.write('crash');
    const crash = path.join(path.dirname(program.executable), 'crash');
    return { ...program, stopCrashing: () => fs.rmSync(crash) };
}

/** Resolves once the process has ended; a killed process takes a moment to exit. */
async function exited(pid: number): Promise<void> {
    while (true) {
        try {
            process.kill(pid, 0);
        } catch {
            return;
        }
        await new Promise((resolve) => setImmediate(resolve));
    }
}

posixTest(
    'tsc starts again only once each wait is over, however often it is asked for',
    async () => {
        const program = openFake('process.exit(1);');
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        useFakeClock();
        await outcome(bridge.start());
        for (const [i, wait] of WAITS_MS.entries()) {
            const asked = outcome(bridge.request('anything', {}));
            await vi.advanceTimersByTimeAsync(wait - 1);
            expect(bridge.pid).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(bridge.pid).toBeDefined();
            expect((await asked).code).toBe(LSPErrorCodes.ServerCancelled);
            expect(program.log()).toHaveLength(i + 2);
        }
        expect(statuses.at(-1)?.state).toBe('paused');
        expect((await outcome(bridge.request('anything', {}))).code).toBe(
            LSPErrorCodes.ServerCancelled,
        );
        await vi.advanceTimersByTimeAsync(60_000);
        expect(program.log()).toHaveLength(6);
    },
);

posixTest(
    'after five restarts in a minute the next crash pauses, and Retry resumes',
    async () => {
        const program = crashingFake();
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        useFakeClock();
        await outcome(bridge.start());
        for (const wait of WAITS_MS) {
            const asked = outcome(bridge.request('anything', {}));
            await vi.advanceTimersByTimeAsync(wait);
            await asked;
        }
        expect(statuses.at(-1)?.state).toBe('paused');
        expect((await outcome(bridge.request('anything', {}))).code).toBe(
            LSPErrorCodes.ServerCancelled,
        );
        expect((await outcome(bridge.transpileModule('1'))).code).toBe(
            LSPErrorCodes.ServerCancelled,
        );
        expect(bridge.pid).toBeUndefined();

        program.stopCrashing();
        await bridge.retry();
        expect(statuses.at(-1)?.state).toBe('ready');
        expect(await bridge.request('anything', {})).toBe('anything');

        // Retry starts the count of crashes over.
        program.write('crash');
        killTsc(bridge);
        await vi.waitFor(() =>
            expect(statuses.at(-1)?.state).toBe('restarting'),
        );
    },
);

posixTest(
    'Retry while tsc waits to start again starts it at once',
    async () => {
        const program = crashingFake();
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        useFakeClock();
        await outcome(bridge.start());
        expect(statuses.at(-1)?.state).toBe('restarting');
        program.stopCrashing();
        await bridge.retry();
        expect(statuses.at(-1)?.state).toBe('ready');
        await vi.advanceTimersByTimeAsync(WAITS_MS[0]);
        expect(program.log()).toHaveLength(2);
    },
);

posixTest(
    'a missing tsc fails every request at once, and Retry finds it later',
    async () => {
        const program = openFake(`
        onMessage(({ id, method }) => {
            if (id !== undefined) send({ id, result: method });
        });
    `);
        const moved = `${program.executable}-moved`;
        fs.renameSync(program.executable, moved);
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        // Under a clock that stands still, an answer that waited would never come.
        useFakeClock();
        for (const run of [
            () => bridge.request('anything', {}),
            () => bridge.transpileModule('1'),
            () => bridge.getApi(),
        ]) {
            expect((await outcome(run())).code).toBe(
                LSPErrorCodes.ServerCancelled,
            );
        }
        expect(statuses).toHaveLength(2);
        expect(statuses[1].state).toBe('missing');
        expect(statuses[1].message).toContain('ENOENT');

        fs.renameSync(moved, program.executable);
        await bridge.retry();
        expect(await bridge.request('anything', {})).toBe('anything');
    },
);

test('a start that fails before tsc runs fails at once', async () => {
    const { bridge, statuses } = openBridge({
        beforeSpawn() {
            throw new Error('the disk is full');
        },
    });
    useFakeClock();
    const { code, message } = await outcome(bridge.request('anything', {}));
    expect(code).toBe(LSPErrorCodes.ServerCancelled);
    expect(message).toBe('the disk is full');
    expect(statuses).toEqual([
        { message: 'the disk is full', state: 'missing' },
    ]);
});

test.skipIf(process.platform === 'win32')(
    'a tsc that may not be run is reported as missing',
    async () => {
        const program = openFake('');
        fs.chmodSync(program.executable, 0o644);
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        expect((await outcome(bridge.start())).code).toBe(
            LSPErrorCodes.ServerCancelled,
        );
        expect(statuses.at(-1)).toMatchObject({ state: 'missing' });
        expect(statuses.at(-1)?.message).toContain('EACCES');
    },
);

posixTest('a tsc that never answers is killed and restarted', async () => {
    const program = openFake(
        'onMessage(() => {}); setInterval(() => {}, 1000);',
    );
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
        handshakeTimeoutMs: 300,
    });
    useFakeClock();
    const starting = outcome(bridge.start());
    const pid = bridge.pid!;
    await vi.advanceTimersByTimeAsync(300);
    expect((await starting).code).toBe(LSPErrorCodes.ServerCancelled);
    expect(statuses.at(-1)?.state).toBe('restarting');
    expect(statuses.at(-1)?.message).toContain('did not answer');
    await exited(pid);
    await vi.advanceTimersByTimeAsync(WAITS_MS[0]);
    expect(bridge.pid).toBeDefined();
    expect(bridge.pid).not.toBe(pid);
});
