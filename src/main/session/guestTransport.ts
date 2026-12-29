import { randomUUID } from 'node:crypto';
import type { AssetBlobWriter } from './assetBlobWriter';
import type { AssetChunkMessage, SessionChannels } from './protocol';

const RPC_TIMEOUT_MS = 15_000;
const ASSET_INACTIVITY_TIMEOUT_MS = 45_000;

const NOT_CONNECTED =
    'Not connected to the host. Try again once the connection is back.';

interface PendingAssetDownload {
    writer: AssetBlobWriter;
    receivedWireBytes: number;
    writeQueue: Promise<void>;
    failed: boolean;
    resolve: () => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    resetTimer: () => void;
}

function unwrapRpcError(err: unknown): Error {
    if (err instanceof Error) {
        if (err.cause instanceof Error && err.cause.message) {
            return err.cause;
        }
        return err;
    }
    return new Error(String(err));
}

/**
 * Guest-side RPC wrapper (over `protomux-rpc`) and streaming asset downloader.
 */
export class GuestTransport {
    private readonly pendingAssets = new Map<string, PendingAssetDownload>();

    constructor(
        private readonly getChannels: () => SessionChannels | null,
        /** Whether the host has everything that was typed here. */
        private readonly isInSync: () => boolean,
    ) {}

    /**
     * Asks something of the host. It refuses while the guest is on its way
     * back, as an update or a save would leave out what was typed meanwhile.
     */
    async sendRpc(
        method: string,
        params: unknown,
        timeoutMs?: number,
    ): Promise<unknown> {
        if (!this.isInSync()) {
            throw new Error(NOT_CONNECTED);
        }
        return this.sendRpcBeforeSync(method, params, timeoutMs);
    }

    /** Asks something that does not depend on the text being in sync. */
    async sendRpcBeforeSync(
        method: string,
        params: unknown,
        timeoutMs = RPC_TIMEOUT_MS,
    ): Promise<unknown> {
        const channels = this.getChannels();
        if (!channels) {
            throw new Error(NOT_CONNECTED);
        }
        try {
            return await channels.rpc.request(method, params, {
                timeout: timeoutMs,
            });
        } catch (err) {
            throw unwrapRpcError(err);
        }
    }

    streamAssetFromHost(
        writer: AssetBlobWriter,
        signal?: AbortSignal,
    ): Promise<void> {
        const channels = this.getChannels();
        if (!channels) {
            return Promise.reject(new Error(NOT_CONNECTED));
        }
        if (signal?.aborted) {
            return Promise.reject(new Error('Asset sync cancelled'));
        }
        const reqId = randomUUID();
        return new Promise<void>((resolve, reject) => {
            const cleanupSignal = () => {
                signal?.removeEventListener('abort', onAbort);
            };
            const onAbort = () => {
                const active = this.pendingAssets.get(reqId);
                if (!active) {
                    return;
                }
                active.failed = true;
                this.pendingAssets.delete(reqId);
                clearTimeout(active.timer);
                this.getChannels()?.sendControl({
                    reqId,
                    type: 'assetCancel',
                });
                reject(new Error('Asset sync cancelled'));
            };
            const onTimeout = () => {
                const active = this.pendingAssets.get(reqId);
                if (!active) {
                    return;
                }
                cleanupSignal();
                active.failed = true;
                this.pendingAssets.delete(reqId);
                this.getChannels()?.sendControl({
                    reqId,
                    type: 'assetCancel',
                });
                reject(
                    new Error(
                        `Timed out downloading asset ${writer.expectedSha256}`,
                    ),
                );
            };
            const dl: PendingAssetDownload = {
                failed: false,
                receivedWireBytes: 0,
                reject: (err) => {
                    cleanupSignal();
                    reject(err);
                },
                resetTimer: () => {
                    clearTimeout(dl.timer);
                    dl.timer = setTimeout(
                        onTimeout,
                        ASSET_INACTIVITY_TIMEOUT_MS,
                    );
                },
                resolve: () => {
                    cleanupSignal();
                    resolve();
                },
                timer: setTimeout(onTimeout, ASSET_INACTIVITY_TIMEOUT_MS),
                writeQueue: Promise.resolve(),
                writer,
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            this.pendingAssets.set(reqId, dl);
            channels.sendControl({
                reqId,
                sha256: writer.expectedSha256,
                type: 'assetReq',
            });
        });
    }

    handleAssetChunk(msg: AssetChunkMessage): void {
        const dl = this.pendingAssets.get(msg.reqId);
        if (!dl || dl.failed) {
            return;
        }
        // Validate offset & size cap synchronously before copying into writeQueue
        // so a flood of oversized chunks can never exhaust RAM.
        const nextTotal = dl.receivedWireBytes + msg.data.byteLength;
        if (
            msg.offset !== dl.receivedWireBytes ||
            nextTotal > dl.writer.maxBytes
        ) {
            dl.failed = true;
            this.pendingAssets.delete(msg.reqId);
            clearTimeout(dl.timer);
            this.getChannels()?.sendControl({
                reqId: msg.reqId,
                type: 'assetCancel',
            });
            dl.reject(
                new Error(
                    `Invalid asset chunk offset/size (${msg.offset}, +${msg.data.byteLength})`,
                ),
            );
            return;
        }
        dl.receivedWireBytes = nextTotal;
        dl.resetTimer();

        const copy = new Uint8Array(msg.data);
        dl.writeQueue = dl.writeQueue.then(async () => {
            if (dl.failed) {
                return;
            }
            try {
                await dl.writer.writeChunk(msg.offset, copy);
            } catch (err) {
                dl.failed = true;
                this.pendingAssets.delete(msg.reqId);
                clearTimeout(dl.timer);
                this.getChannels()?.sendControl({
                    reqId: msg.reqId,
                    type: 'assetCancel',
                });
                dl.reject(err instanceof Error ? err : new Error(String(err)));
            }
        });
    }

    handleAssetEnd(reqId: string, ok: boolean, error?: string): void {
        const dl = this.pendingAssets.get(reqId);
        if (!dl) {
            return;
        }
        this.pendingAssets.delete(reqId);
        clearTimeout(dl.timer);
        if (!ok) {
            dl.failed = true;
            dl.reject(new Error(error ?? 'Asset transfer failed'));
            return;
        }
        void dl.writeQueue.then(
            () => {
                if (!dl.failed) {
                    dl.resolve();
                }
            },
            (err) => {
                if (!dl.failed) {
                    dl.failed = true;
                    dl.reject(
                        err instanceof Error ? err : new Error(String(err)),
                    );
                }
            },
        );
    }

    dispose(activeChannels?: SessionChannels | null): void {
        const channels = activeChannels ?? this.getChannels();
        channels?.rpc.destroy(new Error('Session closed'));
        this.failDownloads('Session closed', channels);
    }

    /** Ends every download, telling the host over `channels` if it is there. */
    failDownloads(reason: string, channels: SessionChannels | null): void {
        for (const [reqId, dl] of this.pendingAssets) {
            clearTimeout(dl.timer);
            dl.failed = true;
            channels?.sendControl({ reqId, type: 'assetCancel' });
            dl.reject(new Error(reason));
        }
        this.pendingAssets.clear();
    }
}
