import type { AssetBlobWriter, StreamBlobToWriter } from './assetBlobWriter';

/** How one caller follows a download it shares with others. */
export interface BlobFetchOptions {
    /** Called with each chunk's size, first with the bytes already received. */
    onChunkBytes?: (delta: number) => void;
    /** Ends this caller's wait; the download goes on while others still wait. */
    signal?: AbortSignal;
}

interface BlobDownload {
    /** Settles with the blob's path once it is verified and saved. */
    saved: Promise<string>;
    receivedBytes: number;
    /** Everyone waiting for the blob, by how they follow its bytes. */
    readonly waiters: Set<{ onChunkBytes?: (delta: number) => void }>;
    readonly abort: AbortController;
}

/**
 * The blob downloads in flight, by SHA-256. A download belongs to its blob
 * rather than to whoever asked first: every caller that wants the blob
 * meanwhile joins it, and it is aborted only once nobody waits for it.
 */
export class GuestBlobDownloads {
    private readonly inFlight = new Map<string, BlobDownload>();

    constructor(
        private readonly createWriter: (
            sha256: string,
            maxBytes: number,
        ) => Promise<AssetBlobWriter>,
    ) {}

    has(sha256: string): boolean {
        return this.inFlight.has(sha256);
    }

    /** Joins the download of `sha256`, starting it with `streamBlob` if none runs. */
    fetch(
        sha256: string,
        maxBytes: number,
        streamBlob: StreamBlobToWriter,
        { onChunkBytes, signal }: BlobFetchOptions,
    ): Promise<string> {
        if (signal?.aborted) {
            return Promise.reject(new Error('Asset sync cancelled'));
        }
        const download =
            this.inFlight.get(sha256) ??
            this.start(sha256, maxBytes, streamBlob);
        const waiter = { onChunkBytes };
        download.waiters.add(waiter);
        if (download.receivedBytes > 0) {
            onChunkBytes?.(download.receivedBytes);
        }
        return new Promise<string>((resolve, reject) => {
            const leave = () => {
                signal?.removeEventListener('abort', onAbort);
                download.waiters.delete(waiter);
            };
            const onAbort = () => {
                leave();
                if (download.waiters.size === 0) {
                    this.forget(sha256, download);
                    download.abort.abort();
                }
                reject(new Error('Asset sync cancelled'));
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            download.saved.then(
                (blobFile) => {
                    leave();
                    resolve(blobFile);
                },
                (err) => {
                    leave();
                    reject(err);
                },
            );
        });
    }

    private start(
        sha256: string,
        maxBytes: number,
        streamBlob: StreamBlobToWriter,
    ): BlobDownload {
        const download: BlobDownload = {
            abort: new AbortController(),
            receivedBytes: 0,
            saved: Promise.resolve(''),
            waiters: new Set(),
        };
        download.saved = (async () => {
            const writer = await this.createWriter(sha256, maxBytes);
            try {
                await streamBlob(
                    progressReportingWriter(writer, download),
                    download.abort.signal,
                );
                return await writer.finish();
            } catch (err) {
                await writer.abort();
                throw err;
            }
        })().finally(() => this.forget(sha256, download));
        this.inFlight.set(sha256, download);
        return download;
    }

    /** Stops new callers from joining `download`, leaving any newer one alone. */
    private forget(sha256: string, download: BlobDownload): void {
        if (this.inFlight.get(sha256) === download) {
            this.inFlight.delete(sha256);
        }
    }
}

/** `writer`, reporting each written chunk's size to everyone waiting on `download`. */
function progressReportingWriter(
    writer: AssetBlobWriter,
    download: BlobDownload,
): AssetBlobWriter {
    return {
        abort: writer.abort,
        expectedSha256: writer.expectedSha256,
        finish: writer.finish,
        maxBytes: writer.maxBytes,
        get receivedBytes() {
            return writer.receivedBytes;
        },
        writeChunk: async (offset, data) => {
            await writer.writeChunk(offset, data);
            if (data.byteLength > 0) {
                download.receivedBytes += data.byteLength;
                for (const { onChunkBytes } of download.waiters) {
                    onChunkBytes?.(data.byteLength);
                }
            }
        },
    };
}
