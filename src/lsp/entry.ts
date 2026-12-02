/**
 * Dual-mode entry point for `shoreline-lsp`:
 *   1. Electron `utilityProcess` (`process.parentPort` present): receives control
 *      messages and transferred renderer `MessagePort`s over `parentPort`.
 *   2. Standalone CLI (`--stdio`): speaks standard LSP 3.17 over `stdin`/`stdout`
 *      for Vitest integration tests and external editors.
 */
import * as fs from 'node:fs';
import { ShorelineLspServer, type LspTransport } from './server';
import type { LspToMainMessage, MainToLspMessage } from './protocol';
import { FramedJsonRpc, type JsonRpcMessage } from './tscBridge';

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
    const handlers: ((msg: JsonRpcMessage) => void)[] = [];
    port.on('message', (event) => {
        const msg = event.data as JsonRpcMessage;
        for (const handler of handlers) {
            handler(msg);
        }
    });
    port.start();
    return {
        onMessage(handler) {
            handlers.push(handler);
        },
        send(msg) {
            port.postMessage(msg);
        },
    };
}

function parseCliFlag(name: string): string | undefined {
    const idx = process.argv.indexOf(name);
    if (idx >= 0 && idx + 1 < process.argv.length) {
        return process.argv[idx + 1];
    }
    return undefined;
}

function runUtilityProcess(parentPort: ElectronParentPort): void {
    const post = (msg: LspToMainMessage) => parentPort.postMessage(msg);
    const server = new ShorelineLspServer({
        onStatus(state, message) {
            post({ message, state, type: 'status' });
        },
    });

    let activePort: ElectronMessagePort | null = null;

    parentPort.on('message', (event) => {
        const msg = event.data;
        switch (msg.type) {
            case 'portHandoff': {
                const transferred = event.ports?.[0];
                if (!transferred) {
                    return;
                }
                if (activePort) {
                    try {
                        activePort.close();
                    } catch {
                        // Ignore already closed port.
                    }
                }
                activePort = transferred;
                server.attachTransport(messagePortTransport(transferred));
                return;
            }
            case 'declarationsUpdated':
                void server.updateDeclarations(
                    msg.libSource,
                    msg.docsIndex,
                    msg.schemas,
                );
                return;
            case 'midiDevicesChanged':
                server.updateMidiDevices(msg.devices);
                return;
            case 'assetsChanged':
                server.updateAssets(msg.assets);
                return;
            case 'runResultsUpdated':
                server.updateRunResults(msg.uri, msg.records);
                return;
            case 'settingsUpdated':
                server.updateSettings(msg.settings);
                return;
            case 'compileForRuntime':
                void server.compileForRuntime(msg).then((res) => post(res));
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
    const docsIndexPath = parseCliFlag('--docs-index');
    const schemasPath = parseCliFlag('--schemas');

    const server = new ShorelineLspServer();
    if (declarationsPath && fs.existsSync(declarationsPath)) {
        const libSource = fs.readFileSync(declarationsPath, 'utf8');
        const docsIndex =
            docsIndexPath && fs.existsSync(docsIndexPath)
                ? JSON.parse(fs.readFileSync(docsIndexPath, 'utf8'))
                : { bySymbol: {}, entries: [] };
        const schemas =
            schemasPath && fs.existsSync(schemasPath)
                ? JSON.parse(fs.readFileSync(schemasPath, 'utf8'))
                : [];
        void server.updateDeclarations(libSource, docsIndex, schemas);
    }

    const framed = new FramedJsonRpc(process.stdin, process.stdout);
    server.attachTransport({
        onMessage: (handler) => framed.onMessage(handler),
        send: (msg) => framed.send(msg),
    });

    process.stdin.on('end', () => {
        void server.dispose().finally(() => process.exit(0));
    });
}

const parentPort = getParentPort();
if (parentPort) {
    runUtilityProcess(parentPort);
} else {
    runStdio();
}
