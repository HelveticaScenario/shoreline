import * as crypto from 'node:crypto';
import type { TranspileResult } from '@shoreline/lang';
import type { CompileForRuntimeRequest } from '../../lsp/protocol';

/**
 * How long a run waits for its patch to compile: long enough for a language
 * server that freezes to be noticed and another to start.
 */
export const COMPILE_TIMEOUT_MS = 30_000;

/** How many language servers may stop while they compile one patch. */
const MAX_LOST_SERVERS = 2;

interface Waiting {
    message: CompileForRuntimeRequest;
    /** Whether the running server has it. */
    sent: boolean;
    lostServers: number;
    settle: (result: TranspileResult) => void;
}

const unavailable = (reason: string): TranspileResult => ({
    reason,
    status: 'unavailable',
});

/**
 * Compile requests waiting on the language server. They wait for a server that
 * starts or restarts, and one that a server had when it stopped goes to the
 * next.
 */
export class CompileRequests {
    private readonly waiting = new Map<string, Waiting>();
    private ready = false;
    /** Why no server will answer, while none will. */
    private failure: string | null = null;

    constructor(
        private readonly send: (message: CompileForRuntimeRequest) => void,
    ) {}

    /** Settles at once, as unavailable, when `signal` aborts. */
    request(
        req: Pick<CompileForRuntimeRequest, 'kind' | 'source' | 'uri'>,
        signal?: AbortSignal,
    ): Promise<TranspileResult> {
        if (this.failure !== null) {
            return Promise.resolve(unavailable(this.failure));
        }
        const requestId = crypto.randomUUID();
        return new Promise((resolve) => {
            const settle = (result: TranspileResult) => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', cancel);
                this.waiting.delete(requestId);
                resolve(result);
            };
            const cancel = () => settle(unavailable('The run was cancelled.'));
            const timer = setTimeout(
                () =>
                    settle(
                        unavailable(
                            this.ready
                                ? 'The language service took too long to answer.'
                                : 'The language service took too long to start.',
                        ),
                    ),
                COMPILE_TIMEOUT_MS,
            );
            signal?.addEventListener('abort', cancel, { once: true });
            const entry: Waiting = {
                lostServers: 0,
                message: { ...req, requestId, type: 'compileForRuntime' },
                sent: false,
                settle,
            };
            this.waiting.set(requestId, entry);
            if (this.ready) {
                this.dispatch(entry);
            }
        });
    }

    private dispatch(entry: Waiting): void {
        entry.sent = true;
        this.send(entry.message);
    }

    /** Takes the server's answer, which may come after its request gave up. */
    answer(requestId: string, result: TranspileResult): void {
        this.waiting.get(requestId)?.settle(result);
    }

    /** A server answers from now on. */
    serverReady(): void {
        this.ready = true;
        this.failure = null;
        for (const entry of this.waiting.values()) {
            this.dispatch(entry);
        }
    }

    /** The server is gone, and another may come. */
    serverLost(): void {
        this.ready = false;
        for (const entry of this.waiting.values()) {
            if (!entry.sent) {
                continue;
            }
            entry.sent = false;
            entry.lostServers++;
            if (entry.lostServers === MAX_LOST_SERVERS) {
                entry.settle(
                    unavailable(
                        'The language service stopped twice while it compiled this patch.',
                    ),
                );
            }
        }
    }

    /** No server comes until another `serverStarting`. */
    serverFailed(reason: string): void {
        this.ready = false;
        this.failure = reason;
        for (const entry of this.waiting.values()) {
            entry.settle(unavailable(reason));
        }
    }

    /** A server comes after all. */
    serverStarting(): void {
        this.failure = null;
    }
}
