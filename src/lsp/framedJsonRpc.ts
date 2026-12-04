import type { Readable, Writable } from 'node:stream';

export interface JsonRpcMessage {
    jsonrpc: '2.0';
    id?: number | string | null;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
}

/** The headers of a frame are `Content-Length` and `Content-Type`. */
const HEADER_START = 'content-';
const MAX_HEADER_BYTES = 1024;

/** Whether `buffer` starts like a frame, as far as it goes. */
function startsFrame(buffer: Buffer): boolean {
    const start = buffer.subarray(0, HEADER_START.length).toString('latin1');
    return HEADER_START.startsWith(start.toLowerCase());
}

export interface FrameHandlers {
    /** Takes each frame's JSON, which may be any value. */
    onMessage(msg: JsonRpcMessage): void;
    /** Called once, when a frame cannot be read: nothing after it is. */
    onBroken?(error: Error): void;
}

/** Content-Length framed JSON-RPC 2.0 stream transport. */
export class FramedJsonRpc {
    private buffer: Buffer = Buffer.alloc(0);
    private expectedLength: number | null = null;
    private broken = false;

    constructor(
        readable: Readable,
        private readonly writable: Writable,
        private readonly handlers: FrameHandlers,
    ) {
        readable.on('data', (chunk: Buffer) => this.onChunk(chunk));
        // A stream to a process that has just died emits an error, which throws
        // if nothing listens. The process's exit reports the death.
        readable.on('error', () => {});
        writable.on('error', () => {});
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
        if (this.broken) {
            return;
        }
        this.buffer =
            this.buffer.length === 0
                ? chunk
                : Buffer.concat([this.buffer, chunk]);
        while (true) {
            if (this.expectedLength === null) {
                const sep = this.buffer.indexOf('\r\n\r\n');
                const headerBytes = sep < 0 ? this.buffer.length : sep;
                if (
                    !startsFrame(this.buffer) ||
                    headerBytes > MAX_HEADER_BYTES
                ) {
                    this.break(new Error('JSON-RPC stream has other text'));
                    return;
                }
                if (sep < 0) {
                    return;
                }
                const header = this.buffer.subarray(0, sep).toString('ascii');
                const match = /Content-Length:\s*(\d+)/i.exec(header);
                this.buffer = this.buffer.subarray(sep + 4);
                if (!match) {
                    this.break(new Error('JSON-RPC frame without a length'));
                    return;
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
            let message: JsonRpcMessage;
            try {
                message = JSON.parse(body) as JsonRpcMessage;
            } catch (err) {
                this.break(
                    new Error(`JSON-RPC frame is not JSON: ${String(err)}`),
                );
                return;
            }
            try {
                this.handlers.onMessage(message);
            } catch (err) {
                console.error('JSON-RPC message handler failed:', err);
            }
        }
    }

    private break(error: Error): void {
        this.broken = true;
        this.buffer = Buffer.alloc(0);
        // Stdout carries frames in `--stdio` mode.
        console.error(error.message);
        this.handlers.onBroken?.(error);
    }
}
