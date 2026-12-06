import type { Socket } from 'node:net';
import { API } from 'typescript-7/async';
import { untilAborted } from './responseError';

/** The parts of an `API` that run its connection, which it keeps private. */
interface ApiConnection {
    client: {
        connect(): Promise<void>;
        close(): Promise<void>;
        socket?: Socket;
    };
    ensureInitialized(): Promise<void>;
}

/**
 * Opens the API session on `pipe`, guarding its socket before anything is
 * written to it.
 */
async function openApi(pipe: string): Promise<API<true>> {
    const api = new API({ pipe }) as API<true>;
    const connection = api as unknown as ApiConnection;
    await connection.client.connect();
    if (connection.client.socket) {
        ignoreFailedWrites(connection.client.socket);
    }
    await connection.ensureInitialized();
    return api;
}

/** An API session attached to a running `tsc --lsp`. */
export interface TscApi {
    readonly api: API<true>;
    /** Ends the session: every call still waiting rejects. */
    close(): void;
}

function closeClient(api: API<true>): void {
    const { client } = api as unknown as ApiConnection;
    // `API.close()` first asks tsc to release each snapshot, and a tsc that is
    // gone never answers. Closing the client needs no answer.
    void client.close().catch(() => {});
}

/**
 * The client rethrows a failed write where nothing can catch it. The socket
 * closes after one, which rejects the call that made the write.
 */
function ignoreFailedWrites(socket: Socket): void {
    const write = socket.write.bind(socket) as (
        chunk: string | Uint8Array,
        encoding: BufferEncoding | undefined,
        done: () => void,
    ) => boolean;
    const quietWrite = (
        chunk: string | Uint8Array,
        encoding?: BufferEncoding | (() => void),
        done?: () => void,
    ) =>
        typeof encoding === 'function'
            ? write(chunk, undefined, () => encoding())
            : write(chunk, encoding, () => done?.());
    Object.defineProperty(socket, 'write', {
        get: () => quietWrite,
        // Node assigns a write that fails once the other end has closed.
        set() {},
    });
}

/**
 * Attaches to the API session tsc serves on `pipe`. `onLost` runs once when the
 * connection ends for any reason but `close()`.
 */
export async function connectTscApi(
    pipe: string,
    timeoutMs: number,
    onLost: () => void,
): Promise<TscApi> {
    const connecting = openApi(pipe);
    const limit = AbortSignal.timeout(timeoutMs);
    const api = await untilAborted(connecting, limit).catch((err) => {
        // One that answers too late is of no use.
        connecting.then(closeClient, () => {});
        throw err;
    });

    const { socket } = (api as unknown as ApiConnection).client;
    if (!socket || socket.destroyed) {
        closeClient(api);
        throw new Error('The TypeScript API connection closed');
    }
    let open = true;
    const close = () => {
        if (open) {
            open = false;
            closeClient(api);
        }
    };
    socket.once('close', () => {
        if (open) {
            close();
            onLost();
        }
    });
    return { api, close };
}
