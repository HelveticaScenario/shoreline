import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { builtinModules } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { build, type InlineConfig } from 'vite';
import { FramedJsonRpc, type JsonRpcMessage } from '../framedJsonRpc';
import {
    createRpcTestClient,
    getRealDeclarations,
    type RpcTestClient,
} from './lspTestHarness';

const root = path.resolve(import.meta.dirname, '../../..');

/** The bundled server and the files it starts with. */
export interface BuiltServer {
    dir: string;
    entry: string;
    remove(): void;
}

export async function buildServer(): Promise<BuiltServer> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-lsp-build-'));
    // The same settings Electron Forge adds to a main-process build.
    const forge: InlineConfig = {
        build: {
            copyPublicDir: false,
            emptyOutDir: false,
            minify: true,
            outDir: dir,
            rollupOptions: {
                external: [
                    'electron',
                    ...builtinModules.flatMap((m) => [m, `node:${m}`]),
                ],
            },
        },
        configFile: path.join(root, 'vite.lsp.config.mts'),
        logLevel: 'error',
        resolve: {
            conditions: ['node'],
            mainFields: ['module', 'jsnext:main', 'jsnext'],
        },
        root,
    };
    await build(forge);

    const { docsIndex, libSource, schemas } = getRealDeclarations();
    for (const [name, text] of [
        ['shoreline.d.ts', libSource],
        ['docs-index.json', JSON.stringify(docsIndex)],
        ['schemas.json', JSON.stringify(schemas)],
    ]) {
        fs.writeFileSync(path.join(dir, name), text);
    }
    return {
        dir,
        entry: path.join(dir, 'shoreline-lsp.mjs'),
        remove: () => fs.rmSync(dir, { force: true, recursive: true }),
    };
}

export interface StdioServer extends RpcTestClient {
    /** The process's exit code, or the signal that ended it. */
    readonly exited: Promise<number | NodeJS.Signals | null>;
    /** Everything written to stderr so far. */
    stderr(): string;
    /** Sends `message` as it is, whether or not it is JSON-RPC. */
    send(message: unknown): void;
    closeInput(): void;
    kill(): void;
}

/** Runs the bundled server in its own process, with its real tsc by default. */
export function spawnServer(
    { dir, entry }: BuiltServer,
    { tsc }: { tsc?: string } = {},
): StdioServer {
    const child = spawn(
        process.execPath,
        [
            entry,
            '--stdio',
            '--declarations',
            path.join(dir, 'shoreline.d.ts'),
            '--docs-index',
            path.join(dir, 'docs-index.json'),
            '--schemas',
            path.join(dir, 'schemas.json'),
            // The bundle is outside the project, where no tsc is installed.
            '--tsc',
            tsc ?? installedTsc(),
        ],
        { cwd: dir },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
    });
    const { client, fail, receive } = createRpcTestClient((msg) =>
        rpc.send(msg),
    );
    const rpc = new FramedJsonRpc(child.stdout, child.stdin, {
        onMessage: receive,
    });
    const exited = new Promise<number | NodeJS.Signals | null>((resolve) => {
        child.on('exit', (code, signal) => {
            fail(new Error(`The server exited (${code ?? signal}): ${stderr}`));
            resolve(code ?? signal);
        });
    });
    return {
        ...client,
        closeInput: () => void child.stdin.end(),
        exited,
        kill: () => void child.kill(),
        send: (message) => rpc.send(message as JsonRpcMessage),
        stderr: () => stderr,
    };
}

function installedTsc(): string {
    return path.join(
        root,
        'node_modules',
        `@typescript/typescript-${process.platform}-${process.arch}`,
        'lib',
        process.platform === 'win32' ? 'tsc.exe' : 'tsc',
    );
}
