import { LSPErrorCodes } from 'vscode-languageserver-protocol';
import type { Socket } from 'node:net';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
    freezeTsc,
    openBridge,
    openFake,
    outcome,
    posixTest,
    useFakeClock,
    WAITS_MS,
} from './tscFixtures';

posixTest(
    'a compile running when tsc stops runs again on the next tsc',
    async () => {
        const program = openFake(`
        answerApi = ({ method }) => {
            if (method !== 'transpileModule') {
                return { caseSensitivity: 'sensitive', currentDirectory: '/' };
            }
            if (!fs.existsSync(__dirname + '/stopped')) {
                fs.writeFileSync(__dirname + '/stopped', '');
                process.kill(process.pid, 'SIGKILL');
            }
            log('compiled');
            return { outputText: 'compiled' };
        };
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') openApi(id);
            else if (id !== undefined) send({ id, result: method });
        });
    `);
        const { bridge } = openBridge({ executablePath: program.executable });
        await bridge.start();
        const { pid } = bridge;
        expect((await bridge.transpileModule('1')).outputText).toBe('compiled');
        expect(bridge.pid).not.toBe(pid);
        expect(program.log()).toEqual(['started', 'started', 'compiled']);
    },
);

posixTest('a compile that stops two tscs in a row fails', async () => {
    const program = openFake(`
        answerApi = ({ method }) => {
            if (method === 'transpileModule') { log(method); process.exit(1); }
            return { caseSensitivity: 'sensitive', currentDirectory: '/' };
        };
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') openApi(id);
            else if (id !== undefined) send({ id, result: method });
        });
    `);
    const { bridge } = openBridge({ executablePath: program.executable });
    const { code, message } = await outcome(bridge.transpileModule('1'));
    expect(code).toBe(LSPErrorCodes.ContentModified);
    expect(message).toContain('stopped twice');
    expect(program.log().filter((line) => line !== 'started')).toEqual([
        'transpileModule',
        'transpileModule',
    ]);
});

posixTest(
    'a tsc that is stuck on a compile is replaced, and the compile runs again',
    async () => {
        const { bridge, statuses } = openBridge({ compileTimeoutMs: 300 });
        await bridge.transpileModule('1');
        const pid = bridge.pid;
        await freezeTsc(bridge);
        expect((await bridge.transpileModule('1')).outputText).toContain('1');
        expect(bridge.pid).not.toBe(pid);
        expect(statuses.map(({ message }) => message)).toContain(
            'tsc took too long to compile a patch',
        );
    },
    20_000,
);

posixTest(
    'a compile waits for tsc to restart, and fails once it is paused',
    async () => {
        const program = openFake('process.exit(1);');
        const { bridge, statuses } = openBridge({
            executablePath: program.executable,
        });
        useFakeClock();
        const compiling = outcome(bridge.transpileModule('1'));
        for (const wait of WAITS_MS) {
            // tsc ends in real time, which no fake timer waits for.
            await vi.waitFor(() => expect(bridge.pid).toBeUndefined(), {
                timeout: 10_000,
            });
            await vi.advanceTimersByTimeAsync(wait);
        }
        const { code, message } = await compiling;
        expect(statuses.at(-1)?.state).toBe('paused');
        expect(code).toBe(LSPErrorCodes.ServerCancelled);
        expect(message).toContain('stopped too many times');
        expect(program.log()).toHaveLength(6);
    },
);

function silenceErrors(): void {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => void vi.restoreAllMocks());
}

posixTest(
    'requests work when only the API connection fails, until it works',
    async () => {
        silenceErrors();
        const program = openFake(`
        onMessage(({ id, method }) => {
            if (id === undefined) return;
            if (method !== 'custom/initializeAPISession') {
                send({ id, result: method });
            } else if (fs.existsSync(__dirname + '/works')) {
                openApi(id);
            } else {
                log('refused');
                send({ id, result: { pipe: '/no/such/pipe.sock' } });
            }
        });
    `);
        const fixture = openBridge({
            compileTimeoutMs: 500,
            executablePath: program.executable,
        });
        const { bridge, statuses } = fixture;
        expect(await bridge.request('textDocument/hover', {})).toBe(
            'textDocument/hover',
        );
        expect(statuses.at(-1)?.state).toBe('ready');
        expect(await bridge.getApi()).toBeNull();
        expect((await outcome(bridge.transpileModule('1'))).code).toBe(
            LSPErrorCodes.ServerCancelled,
        );
        await vi.waitFor(() => expect(program.log()).toHaveLength(4));
        expect(await bridge.getApi()).toBeNull();
        expect(fixture.recoveryCount()).toBe(0);

        const pid = bridge.pid;
        const recovered = fixture.nextRecovery();
        program.write('works');
        await recovered;
        expect(await bridge.getApi()).not.toBeNull();
        expect((await outcome(bridge.transpileModule('1'))).code).toBeNull();
        expect(bridge.pid).toBe(pid);
        expect(statuses.map(({ state }) => state)).toEqual([
            'starting',
            'ready',
        ]);
    },
    20_000,
);

posixTest('requests do not wait for an API that never answers', async () => {
    silenceErrors();
    const program = openFake(`
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') log('asked');
            else if (id !== undefined) send({ id, result: method });
        });
    `);
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
        handshakeTimeoutMs: 3_000,
    });
    const answered: unknown[] = [];
    const api = bridge.getApi().then((value) => answered.push(value));
    const hover = bridge
        .request('hover', {})
        .then((value) => answered.push(value));
    await Promise.all([api, hover]);
    expect(answered).toEqual(['hover', null]);
    expect(statuses.at(-1)?.state).toBe('ready');
    expect(program.log()).toContain('asked');
});

posixTest('a wait for the API can be cancelled', async () => {
    const program = openFake(`
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') return;
            if (id !== undefined) send({ id, result: method });
        });
    `);
    const { bridge } = openBridge({ executablePath: program.executable });
    await bridge.start();
    for (const wait of [
        (signal: AbortSignal) => bridge.getApi(signal),
        (signal: AbortSignal) => bridge.getSyncedApi('file:///a.ts', signal),
    ]) {
        const controller = new AbortController();
        const waiting = outcome(wait(controller.signal));
        controller.abort();
        expect((await waiting).code).toBe(LSPErrorCodes.RequestCancelled);
    }
});

posixTest('an API that is still being attached is waited for', async () => {
    const program = openFake(`
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') setTimeout(openApi, 300, id);
            else if (id !== undefined) send({ id, result: method });
        });
    `);
    const { bridge } = openBridge({ executablePath: program.executable });
    await bridge.start();
    expect(await bridge.getApi()).not.toBeNull();
});

posixTest(
    'tsc restarts when an API that worked cannot be attached again',
    async () => {
        const program = openFake(`
        let sessions = 0;
        onMessage(({ id, method }) => {
            if (method === 'custom/initializeAPISession') {
                if (sessions++ === 0) openApi(id);
                else send({ id, result: { pipe: '/no/such/pipe.sock' } });
            } else if (id !== undefined) send({ id, result: method });
            if (method === 'lose') apiSocket.destroy();
        });
    `);
        const fixture = openBridge({ executablePath: program.executable });
        const { bridge, statuses } = fixture;
        expect(await bridge.getApi()).not.toBeNull();
        expect(fixture.recoveryCount()).toBe(0);
        const recovered = fixture.nextRecovery();
        await bridge.request('lose', {});
        await recovered;
        expect(program.log()).toEqual(['started', 'started']);
        expect(statuses.map(({ state }) => state)).toEqual([
            'starting',
            'ready',
            'restarting',
            'restarting',
            'ready',
        ]);
        expect(await bridge.getApi()).not.toBeNull();
    },
);

posixTest(
    'the API is attached again when only its connection is lost',
    async () => {
        const { bridge } = openBridge();
        const api = await bridge.getApi();
        const pid = bridge.pid;
        const { socket } = (api as unknown as { client: { socket: Socket } })
            .client;
        await freezeTsc(bridge);
        const running = outcome(bridge.transpileModule('1'));
        await new Promise(setImmediate);
        socket.destroy();
        process.kill(pid!, 'SIGCONT');
        expect((await running).code).toBeNull();
        await vi.waitFor(async () => {
            const next = await bridge.getApi();
            expect(next).not.toBeNull();
            expect(next).not.toBe(api);
        });
        expect(bridge.pid).toBe(pid);
        expect((await bridge.transpileModule('1')).outputText).toContain('1');
    },
    20_000,
);

test('compiled patches are plain scripts, whatever TypeScript they use', async () => {
    const { bridge } = openBridge();
    const { outputText, diagnostics } = await bridge.transpileModule(
        [
            'enum E { A = 3 }',
            'const enum F { B = 4 }',
            'namespace N { export const q = 5; }',
            'import z = N.q;',
            'class C { constructor(public p = 6) {} }',
            'out.push(E.A, F.B, z, new C().p, <any>7);',
        ].join('\n'),
    );
    expect(diagnostics ?? []).toEqual([]);
    expect(outputText).not.toContain('export {}');
    const out: number[] = [];
    // oxlint-disable-next-line no-new-func
    new Function('out', outputText)(out);
    expect(out).toEqual([3, 4, 5, 6, 7]);
});
