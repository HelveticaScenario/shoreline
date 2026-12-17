/**
 * Dual-mode entry point for `shoreline-lsp`:
 *   1. Electron `utilityProcess` (`process.parentPort` present): receives control
 *      messages and transferred renderer `MessagePort`s over `parentPort`.
 *   2. Standalone CLI (`--stdio`): speaks standard LSP 3.17 over `stdin`/`stdout`
 *      for Vitest integration tests and external editors.
 */
import * as fs from 'node:fs';
import type { LspTransport } from './clientSession';
import { FramedJsonRpc, type JsonRpcMessage } from './framedJsonRpc';
import type { LspToMainMessage, MainToLspMessage } from './protocol';
import { ShorelineLspServer } from './server';

interface ElectronParentPort {
    on(
        event: 'message',
        listener: (event: {
            data: MainToLspMessage;
            ports?: ElectronMessagePort[];
        }) => void,
    ): void;
    postMessage(message: LspToMainMessage): void;
}

interface ElectronMessagePort {
    on(event: 'message', listener: (event: { data: unknown }) => void): void;
    on(event: 'close', listener: () => void): void;
    postMessage(message: unknown): void;
    start(): void;
    close(): void;
}

function getParentPort(): ElectronParentPort | undefined {
    return (process as unknown as { parentPort?: ElectronParentPort })
        .parentPort;
}

function messagePortTransport(port: ElectronMessagePort): LspTransport {
    return {
        close: () => port.close(),
        onClose: (handler) => port.on('close', handler),
        onMessage(handler) {
            port.on('message', (event) =>
                handler(event.data as JsonRpcMessage),
            );
            port.start();
        },
        send: (msg) => port.postMessage(msg),
    };
}

function parseCliFlag(name: string): string | undefined {
    const idx = process.argv.indexOf(name);
    if (idx >= 0 && idx + 1 < process.argv.length) {
        return process.argv[idx + 1];
    }
    return undefined;
}

/** Reports a failure the server survives. */
function logFailure(err: unknown): void {
    console.error('[shoreline-lsp]', err);
}

function runUtilityProcess(parentPort: ElectronParentPort): void {
    const post = (msg: LspToMainMessage) => parentPort.postMessage(msg);
    const server = new ShorelineLspServer({
        tscExecutablePath: parseCliFlag('--tsc'),
        onStatus(state, message) {
            post({
                message,
                pid: server.bridge.pid ?? null,
                state,
                type: 'typeChecker',
            });
        },
    });

    parentPort.on('message', (event) => {
        const msg = event.data;
        switch (msg.type) {
            case 'portHandoff': {
                const transferred = event.ports?.[0];
                if (transferred) {
                    server.attachTransport(messagePortTransport(transferred));
                }
                return;
            }
            case 'declarationsUpdated':
                try {
                    server.updateDeclarations(
                        msg.libSource,
                        msg.docsIndex,
                        msg.schemas,
                        msg.libSourceV2,
                    );
                } catch (err) {
                    logFailure(err);
                }
                return;
            case 'midiInputsChanged':
                server.updateMidiInputs(msg.inputs);
                return;
            case 'assetsChanged':
                server.updateAssets(msg.assets);
                return;
            case 'runResultsUpdated':
                server.updateRunRecords(msg.records);
                return;
            case 'settingsUpdated':
                server.updateSettings(msg.settings);
                return;
            case 'compileForRuntime':
                void server.compileForRuntime(msg).then((result) =>
                    post({
                        requestId: msg.requestId,
                        result,
                        type: 'compileForRuntimeResult',
                    }),
                );
                return;
            case 'ping':
                post({ id: msg.id, type: 'pong' });
                return;
            case 'retryTypeChecker':
                server.bridge.retry().catch(logFailure);
                return;
            case 'shutdown':
                void server.dispose().finally(() => process.exit(0));
                return;
        }
    });

    post({ sessionDir: server.sessionDir.paths.root, type: 'ready' });
}

function runStdio(): void {
    const declarationsPath = parseCliFlag('--declarations');
    const declarationsV2Path = parseCliFlag('--declarations-v2');
    const docsIndexPath = parseCliFlag('--docs-index');
    const schemasPath = parseCliFlag('--schemas');

    const server = new ShorelineLspServer({
        onExit: (afterShutdown) => end(afterShutdown ? 0 : 1),
        tscExecutablePath: parseCliFlag('--tsc'),
    });
    let ending = false;
    // A client may send `exit` and then close stdin; the first decides the code.
    const end = (code: number) => {
        if (!ending) {
            ending = true;
            void server.dispose().finally(() => process.exit(code));
        }
    };
    if (declarationsPath && fs.existsSync(declarationsPath)) {
        const libSource = fs.readFileSync(declarationsPath, 'utf8');
        const libSourceV2 =
            declarationsV2Path && fs.existsSync(declarationsV2Path)
                ? fs.readFileSync(declarationsV2Path, 'utf8')
                : undefined;
        const docsIndex =
            docsIndexPath && fs.existsSync(docsIndexPath)
                ? JSON.parse(fs.readFileSync(docsIndexPath, 'utf8'))
                : { bySymbol: {}, entries: [] };
        const schemas =
            schemasPath && fs.existsSync(schemasPath)
                ? JSON.parse(fs.readFileSync(schemasPath, 'utf8'))
                : [];
        server.updateDeclarations(libSource, docsIndex, schemas, libSourceV2);
    }

    let framed: FramedJsonRpc;
    server.attachTransport({
        close() {},
        onClose: (handler) => process.stdin.on('end', handler),
        onMessage(handler) {
            framed = new FramedJsonRpc(process.stdin, process.stdout, {
                onBroken: () => end(1),
                onMessage: handler,
            });
        },
        send: (msg) => framed.send(msg),
    });
    process.stdin.on('end', () => end(0));
}

const parentPort = getParentPort();
if (parentPort) {
    runUtilityProcess(parentPort);
} else {
    runStdio();
}
