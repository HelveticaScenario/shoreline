import { ErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import type { JsonRpcMessage } from './framedJsonRpc';
import { untilAborted } from './responseError';

/** One end of a connection to an editor. */
export interface LspTransport {
    onMessage(handler: (msg: JsonRpcMessage) => void): void;
    /** Calls `handler` when the other end goes away. */
    onClose(handler: () => void): void;
    send(msg: JsonRpcMessage): void;
    close(): void;
}

export interface ClientSessionHandlers {
    request(
        method: string,
        params: unknown,
        signal: AbortSignal,
    ): Promise<unknown>;
    notification(method: string, params: unknown): void;
    /** The client shut down, exited or went away. Called once. */
    ended(): void;
    exited(afterShutdown: boolean): void;
}

/**
 * One client's connection. Replies go only to the transport that asked, and
 * the client's requests stop when the connection ends.
 */
export class ClientSession {
    private readonly inFlight = new Map<string | number, AbortController>();
    private nextId = 1;
    private state: 'starting' | 'running' | 'shutDown' | 'closed' = 'starting';

    constructor(
        private readonly transport: LspTransport,
        private readonly handlers: ClientSessionHandlers,
    ) {
        transport.onMessage((msg) => {
            this.handleMessage(msg).catch((err) =>
                console.error(
                    `[shoreline-lsp] ${msg?.method ?? 'A message'} failed:`,
                    err,
                ),
            );
        });
        transport.onClose(() => this.close());
    }

    /** Asks the client to do something, such as refresh its hints. */
    request(method: string): void {
        // A client takes no requests before it says it is initialized.
        if (this.state === 'running') {
            const id = this.nextId++;
            this.send({ id, jsonrpc: '2.0', method, params: null });
        }
    }

    close(): void {
        if (this.state === 'closed') {
            return;
        }
        this.end('closed');
        this.transport.close();
    }

    private end(state: 'shutDown' | 'closed'): void {
        const alreadyEnded = this.state === 'shutDown';
        this.state = state;
        for (const controller of this.inFlight.values()) {
            controller.abort();
        }
        if (!alreadyEnded) {
            this.handlers.ended();
        }
    }

    private send(msg: JsonRpcMessage): void {
        if (this.state !== 'closed') {
            this.transport.send(msg);
        }
    }

    private async handleMessage(msg: JsonRpcMessage): Promise<void> {
        const { id, method, params } = msg;
        if (!method || this.state === 'closed') {
            return;
        }
        if (id === undefined || id === null) {
            this.handleNotification(method, params);
            return;
        }
        const controller = new AbortController();
        this.inFlight.set(id, controller);
        try {
            const result = await this.answer(method, params, controller.signal);
            this.send({ id, jsonrpc: '2.0', result: result ?? null });
        } catch (err) {
            const { code, message } = err as { code?: number } & Error;
            this.send({
                error: {
                    code: code ?? ErrorCodes.InternalError,
                    message: message ?? String(err),
                },
                id,
                jsonrpc: '2.0',
            });
        } finally {
            this.inFlight.delete(id);
        }
    }

    private answer(
        method: string,
        params: unknown,
        signal: AbortSignal,
    ): Promise<unknown> {
        if (this.state === 'shutDown') {
            throw new ResponseError(
                ErrorCodes.InvalidRequest,
                'The client shut down',
            );
        }
        if (method === 'shutdown') {
            this.end('shutDown');
            return Promise.resolve(null);
        }
        return untilAborted(
            this.handlers.request(method, params, signal),
            signal,
        );
    }

    private handleNotification(method: string, params: unknown): void {
        if (method === 'exit') {
            const afterShutdown = this.state === 'shutDown';
            this.close();
            this.handlers.exited(afterShutdown);
            return;
        }
        if (this.state === 'shutDown') {
            return;
        }
        if (method === '$/cancelRequest') {
            const { id } = params as { id: string | number };
            this.inFlight.get(id)?.abort();
            return;
        }
        if (method === 'initialized') {
            this.state = 'running';
            return;
        }
        this.handlers.notification(method, params);
    }
}
