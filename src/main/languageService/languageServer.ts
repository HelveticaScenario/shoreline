/**
 * Hosts the TypeScript 7 language server for patch buffers. The server is a
 * native process speaking LSP over stdio; the renderer's language client
 * reaches it through a message port. Buffers are virtual `.sl` documents inside a project directory
 * that holds only the DSL's declarations and the content mapper that reads
 * track labels (see slContentMapper).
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

const MAPPER_PACKAGE = 'shoreline-content-mapper';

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

function serverExecutable(): string {
    const name = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
    const relative = path.join(
        'node_modules',
        '@typescript',
        `typescript-${process.platform}-${process.arch}`,
        'lib',
        name,
    );
    // The app's directory is the build output in development and the
    // package root once packaged; the server sits in an ancestor's modules.
    for (let dir = __dirname; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, relative);
        if (fs.existsSync(candidate)) {
            // Packaged, the binary sits outside the archive, where it can run.
            return candidate.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
        }
        if (dir === path.dirname(dir)) {
            throw new Error(
                `TypeScript language server not found: ${relative}`,
            );
        }
    }
}

/** Writes the project the server reads: config, declarations and mapper. */
function writeProject(root: string, libSource: string): void {
    const mapperDir = path.join(root, 'node_modules', MAPPER_PACKAGE);
    fs.mkdirSync(mapperDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'buffers'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dsl-lib.d.ts'), libSource);
    fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify(
            {
                compilerOptions: {
                    allowJs: true,
                    allowUnusedLabels: true,
                    checkJs: true,
                    erasableSyntaxOnly: true,
                    lib: ['esnext'],
                    module: 'esnext',
                    moduleResolution: 'bundler',
                    noEmit: true,
                    skipLibCheck: true,
                    strict: false,
                    target: 'es2020',
                    types: [],
                },
                contentMappers: [
                    { extensions: ['.sl'], package: MAPPER_PACKAGE },
                ],
                include: ['dsl-lib.d.ts', 'buffers/*.sl'],
            },
            null,
            2,
        ),
    );
    fs.writeFileSync(
        path.join(mapperDir, 'package.json'),
        JSON.stringify({
            name: MAPPER_PACKAGE,
            typescript: {
                contentMapper: {
                    // The app itself, started as the mapper. Unpackaged,
                    // Electron is told which script is the app: the main
                    // bundle beside this one.
                    exec: [
                        process.execPath,
                        ...(app.isPackaged
                            ? []
                            : [path.join(__dirname, 'main.js')]),
                        `--${CONTENT_MAPPER_SWITCH}`,
                    ],
                },
            },
            version: app.getVersion(),
        }),
    );
}

function spawnServer(libSource: string): {
    child: ChildProcess;
    connection: JsonRpcConnection;
} {
    const root = projectRoot();
    writeProject(root, libSource);

    // The mapper inherits the server's environment, and must start as the
    // app, not as plain Node.
    const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
    const child = spawn(serverExecutable(), ['--lsp', '--stdio'], {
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

/**
 * A server for a client of its own: every message passes through `port`
 * unread. The client initializes the server, so each port gets a fresh one.
 * Once it has, main opens the server's API session for its own questions,
 * whose answer never reaches the client.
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
    connection.onMessage((message) => {
        const reply = message as { id?: unknown; result?: { pipe?: string } };
        if (reply.id === API_SESSION_ID) {
            openSession(reply.result?.pipe ?? null);
            return;
        }
        port.postMessage(message);
    });
    port.on('message', (event) => {
        connection.send(event.data);
        if ((event.data as { method?: string }).method === 'initialized') {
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
