import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';

export interface JsonRpcMessage {
    jsonrpc: '2.0';
    id?: number | string | null;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
}

/** Content-Length framed JSON-RPC 2.0 stream transport. */
export class FramedJsonRpc {
    private buffer: Buffer = Buffer.alloc(0);
    private expectedLength: number | null = null;
    private readonly handlers: ((msg: JsonRpcMessage) => void)[] = [];

    constructor(
        readable: Readable,
        private readonly writable: Writable,
    ) {
        readable.on('data', (chunk: Buffer) => this.onChunk(chunk));
    }

    onMessage(handler: (msg: JsonRpcMessage) => void): void {
        this.handlers.push(handler);
    }

    send(message: JsonRpcMessage): void {
        if (this.writable.destroyed || !this.writable.writable) {
            return;
        }
        const body = Buffer.from(JSON.stringify(message), 'utf8');
        const header = Buffer.from(
            `Content-Length: ${body.length}\r\n\r\n`,
            'ascii',
        );
        this.writable.write(Buffer.concat([header, body]));
    }

    private onChunk(chunk: Buffer): void {
        this.buffer =
            this.buffer.length === 0
                ? chunk
                : Buffer.concat([this.buffer, chunk]);
        for (;;) {
            if (this.expectedLength === null) {
                const sep = this.buffer.indexOf('\r\n\r\n');
                if (sep < 0) {
                    return;
                }
                const header = this.buffer.subarray(0, sep).toString('ascii');
                const match = /Content-Length:\s*(\d+)/i.exec(header);
                this.buffer = this.buffer.subarray(sep + 4);
                if (!match) {
                    continue;
                }
                this.expectedLength = Number(match[1]);
            }
            if (this.buffer.length < this.expectedLength) {
                return;
            }
            const body = this.buffer
                .subarray(0, this.expectedLength)
                .toString('utf8');
            this.buffer = this.buffer.subarray(this.expectedLength);
            this.expectedLength = null;
            try {
                const parsed = JSON.parse(body) as JsonRpcMessage;
                for (const handler of this.handlers) {
                    handler(parsed);
                }
            } catch {
                // Ignore malformed frames.
            }
        }
    }
}

/**
 * Resolves the native TypeScript 7 `tsc` binary, rewriting `app.asar` to
 * `app.asar.unpacked` for packaged Electron builds.
 */
export function resolveTscExecutable(searchFrom?: string): string {
    const exeName = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
    const pkgDir = `@typescript/typescript-${process.platform}-${process.arch}`;
    const rel = path.join('node_modules', pkgDir, 'lib', exeName);

    const resourcesPath = (process as unknown as { resourcesPath?: string })
        .resourcesPath;
    const roots = [
        searchFrom,
        typeof __dirname === 'string' ? __dirname : undefined,
        process.cwd(),
        resourcesPath
            ? path.join(resourcesPath, 'app.asar.unpacked')
            : undefined,
    ].filter((r): r is string => typeof r === 'string' && r.length > 0);

    for (const startDir of roots) {
        let dir = path.resolve(startDir);
        for (let i = 0; i < 12; i++) {
            const candidate = path
                .join(dir, rel)
                .replace(
                    `${path.sep}app.asar${path.sep}`,
                    `${path.sep}app.asar.unpacked${path.sep}`,
                );
            if (fs.existsSync(candidate)) {
                return candidate;
            }
            const rawCandidate = path.join(dir, rel);
            if (fs.existsSync(rawCandidate)) {
                return rawCandidate;
            }
            const parent = path.dirname(dir);
            if (parent === dir) {
                break;
            }
            dir = parent;
        }
    }

    throw new Error(
        `TypeScript 7 native binary not found (${rel}). Ensure ${pkgDir} is installed and unpacked.`,
    );
}
