/**
 * Hosts the TypeScript 7 language server for patch buffers (see
 * serverProject). The server is a native process speaking LSP over stdio;
 * the renderer's language client reaches it through a message port.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, type MessagePortMain } from 'electron';
import { CheckerSession } from './checkerSession';
import { CONTENT_MAPPER_SWITCH } from './contentMapperSwitch';
import type { LanguageServerInfo } from '../../shared/ipcTypes';
import { JsonRpcConnection } from './jsonRpc';
import { serverExecutable, writeProject } from './serverProject';

/** The directory the server's project lives in, by its real path: the
 *  server names documents by it, so the renderer's URIs use it too. */
function projectRoot(): string {
    const dir = path.join(app.getPath('userData'), 'language-service');
    fs.mkdirSync(dir, { recursive: true });
    return fs.realpathSync(dir);
}

export function languageServerInfo(): LanguageServerInfo {
    const rootUri = pathToFileURL(projectRoot()).toString();
    return {
        buffersUri: `${rootUri}/buffers`,
        libUri: `${rootUri}/dsl-lib.d.ts`,
    };
}

/** How the server starts the content mapper: as the app itself. */
function mapperExec(): string[] {
    // Unpackaged, Electron is told which script is the app: the main bundle
    // beside this one.
    return [
        process.execPath,
        ...(app.isPackaged ? [] : [path.join(__dirname, 'main.cjs')]),
        `--${CONTENT_MAPPER_SWITCH}`,
    ];
}

function spawnServer(libSource: string): {
    child: ChildProcess;
    connection: JsonRpcConnection;
} {
    const root = projectRoot();
    writeProject(root, {
        libSource,
        mapperExec: mapperExec(),
        version: app.getVersion(),
    });

    // The mapper inherits the server's environment, and must start as the
    // app, not as plain Node.
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    const child = spawn(serverExecutable(__dirname), ['--lsp', '--stdio'], {
        cwd: root,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (data: Buffer) => {
        console.warn('[language-server]', data.toString().trimEnd());
    });
    child.on('error', (error) => {
        console.warn('[language-server] failed to start:', error.message);
    });
    child.on('exit', (code) => {
        console.warn('[language-server] exited with code', code);
    });

    app.on('will-quit', () => child.kill());
    return {
        child,
        connection: new JsonRpcConnection(child.stdout, child.stdin),
    };
}

let piped: ChildProcess | null = null;
let checker: Promise<CheckerSession | null> = Promise.resolve(null);

/** The request id main opens its API session with; the client's are numbers. */
const API_SESSION_ID = 'shoreline:api-session';

/** The checker of the server the renderer's client is talking to, once open. */
export function currentChecker(): Promise<CheckerSession | null> {
    return checker;
}

/** The server's formatting, which Prettier's takes the place of. */
const FORMATTING_CAPABILITIES = [
    'documentFormattingProvider',
    'documentRangeFormattingProvider',
    'documentOnTypeFormattingProvider',
];

/**
 * A server for a client of its own: messages pass through `port` as they
 * are, but for the formatting the server's answer to `initialize` offers.
 * The client initializes the server, so each port gets a fresh one. Once it
 * has, main opens the server's API session for its own questions, whose
 * answer never reaches the client.
 */
export function pipeLanguageServer(
    libSource: string,
    port: MessagePortMain,
): LanguageServerInfo {
    piped?.kill();
    void checker.then((session) => session?.close());
    const { child, connection } = spawnServer(libSource);
    piped = child;
    let openSession: (pipe: string | null) => void = () => {};
    checker = new Promise<string | null>((resolve) => {
        openSession = resolve;
    }).then((pipe) =>
        pipe
            ? CheckerSession.open(pipe).catch((error: unknown) => {
                  console.warn('[language-server] no API session:', error);
                  return null;
              })
            : null,
    );
    let initializeId: unknown;
    connection.onMessage((message) => {
        const reply = message as {
            id?: unknown;
            result?: { pipe?: string; capabilities?: Record<string, unknown> };
        };
        if (reply.id === API_SESSION_ID) {
            openSession(reply.result?.pipe ?? null);
            return;
        }
        if (reply.id === initializeId && reply.result?.capabilities) {
            for (const capability of FORMATTING_CAPABILITIES) {
                delete reply.result.capabilities[capability];
            }
        }
        port.postMessage(message);
    });
    port.on('message', (event) => {
        const request = event.data as { id?: unknown; method?: string };
        if (request.method === 'initialize') {
            initializeId = request.id;
        }
        connection.send(event.data);
        if (request.method === 'initialized') {
            connection.send({
                id: API_SESSION_ID,
                jsonrpc: '2.0',
                method: 'custom/initializeAPISession',
                params: {},
            });
        }
    });
    port.on('close', () => {
        child.kill();
        openSession(null);
    });
    port.start();
    return languageServerInfo();
}
