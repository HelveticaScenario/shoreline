import { gunzipSync, gzipSync } from 'node:zlib';
import c, { type Encoder } from 'compact-encoding';
import { ControlMessageSchema, type ControlMessage } from './protocolSchemas';

/** Threshold above which control JSON is gzip-compressed and chunked (128 KiB). */
export const CONTROL_CHUNK_THRESHOLD_BYTES = 128 * 1024;
/** Maximum compressed payload size per control chunk (256 KiB). */
const CONTROL_CHUNK_BYTES = 256 * 1024;
/** Maximum decompressed UTF-8 byte size for a chunked control message (64 MiB). */
const MAX_LARGE_CONTROL_MESSAGE_BYTES = 64 * 1024 * 1024;
/** Maximum number of chunks allowed in a single chunked control message. */
const MAX_CONTROL_CHUNKS = 256;
/** Maximum concurrent partial control chunk assemblies per peer. */
const MAX_INFLIGHT_CONTROL_ASSEMBLIES = 4;

export interface ControlChunkMessage {
    id: number;
    index: number;
    total: number;
    data: Uint8Array;
}

export const controlChunkEncoding: Encoder<ControlChunkMessage> = {
    decode(state): ControlChunkMessage {
        const id = c.uint.decode(state);
        const index = c.uint.decode(state);
        const total = c.uint.decode(state);
        if (total < 1 || total > MAX_CONTROL_CHUNKS || index >= total) {
            throw new Error('Invalid control chunk header');
        }
        const data = c.uint8array.decode(state);
        if (data.byteLength > CONTROL_CHUNK_BYTES) {
            throw new Error('Control chunk exceeds size limit');
        }
        return { data, id, index, total };
    },
    encode(state, m): void {
        c.uint.encode(state, m.id);
        c.uint.encode(state, m.index);
        c.uint.encode(state, m.total);
        c.uint8array.encode(state, m.data);
    },
    preencode(state, m): void {
        c.uint.preencode(state, m.id);
        c.uint.preencode(state, m.index);
        c.uint.preencode(state, m.total);
        c.uint8array.preencode(state, m.data);
    },
};

/**
 * Parses and validates one control message's JSON, then hands it to
 * `onControl`. Malformed or invalid messages and handler errors are logged
 * and dropped.
 */
export function dispatchControlJson(
    raw: string,
    onControl: (msg: ControlMessage) => void,
): void {
    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(raw);
    } catch (err) {
        console.warn('[session] malformed control JSON:', err);
        return;
    }
    const validated = ControlMessageSchema.safeParse(parsedJson);
    if (!validated.success) {
        const msgType =
            parsedJson && typeof parsedJson === 'object' && 'type' in parsedJson
                ? String((parsedJson as { type: unknown }).type)
                : 'unknown';
        console.warn(
            `[session] dropped invalid "${msgType}" control message:`,
            validated.error.issues[0],
        );
        return;
    }
    try {
        onControl(validated.data);
    } catch (err) {
        console.warn(
            `[session] control handler threw on "${validated.data.type}":`,
            err,
        );
    }
}

/**
 * Reassembles chunked control messages and passes each completed message's
 * JSON to `onComplete`. At most four messages assemble at once; a new one
 * past that drops the oldest.
 */
export function createControlChunkAssembler(
    onComplete: (raw: string) => void,
): { accept: (chunk: ControlChunkMessage) => void; clear: () => void } {
    const chunkAssemblies = new Map<
        number,
        {
            parts: Array<Uint8Array | undefined>;
            received: number;
            total: number;
        }
    >();
    const accept = (chunk: ControlChunkMessage) => {
        let entry = chunkAssemblies.get(chunk.id);
        if (!entry) {
            if (chunkAssemblies.size >= MAX_INFLIGHT_CONTROL_ASSEMBLIES) {
                const oldest = chunkAssemblies.keys().next().value;
                if (oldest !== undefined) {
                    chunkAssemblies.delete(oldest);
                }
            }
            entry = {
                parts: new Array<Uint8Array | undefined>(chunk.total),
                received: 0,
                total: chunk.total,
            };
            chunkAssemblies.set(chunk.id, entry);
        } else if (entry.total !== chunk.total) {
            chunkAssemblies.delete(chunk.id);
            return;
        }
        if (entry.parts[chunk.index] === undefined) {
            entry.parts[chunk.index] = chunk.data;
            entry.received += 1;
        }
        if (entry.received === entry.total) {
            chunkAssemblies.delete(chunk.id);
            try {
                const compressed = Buffer.concat(entry.parts as Uint8Array[]);
                const raw = gunzipSync(compressed, {
                    maxOutputLength: MAX_LARGE_CONTROL_MESSAGE_BYTES,
                }).toString('utf8');
                onComplete(raw);
            } catch (err) {
                console.warn(
                    '[session] failed to decode chunked control message:',
                    err,
                );
            }
        }
    };
    return { accept, clear: () => chunkAssemblies.clear() };
}

/**
 * Sends control JSON over `utf8Bytes` bytes as gzip-compressed chunks under
 * the next id from `nextId`. Returns `false` when it is too large to send,
 * or when any chunk did not send.
 */
export function sendChunkedControl(
    json: string,
    utf8Bytes: number,
    msgType: string,
    nextId: () => number,
    sendChunk: (chunk: ControlChunkMessage) => boolean,
): boolean {
    if (utf8Bytes > MAX_LARGE_CONTROL_MESSAGE_BYTES) {
        console.warn(
            `[session] control message "${msgType}" (${utf8Bytes} bytes) exceeds ${MAX_LARGE_CONTROL_MESSAGE_BYTES}-byte limit`,
        );
        return false;
    }
    const compressed = gzipSync(Buffer.from(json, 'utf8'), { level: 1 });
    const total = Math.max(
        1,
        Math.ceil(compressed.byteLength / CONTROL_CHUNK_BYTES),
    );
    if (total > MAX_CONTROL_CHUNKS) {
        console.warn(
            `[session] compressed control message "${msgType}" (${compressed.byteLength} bytes) exceeds chunk limit`,
        );
        return false;
    }
    const id = nextId();
    let ok = true;
    for (let index = 0; index < total; index++) {
        const start = index * CONTROL_CHUNK_BYTES;
        const end = Math.min(
            start + CONTROL_CHUNK_BYTES,
            compressed.byteLength,
        );
        const sent = sendChunk({
            data: compressed.subarray(start, end),
            id,
            index,
            total,
        });
        ok = ok && sent;
    }
    return ok;
}
