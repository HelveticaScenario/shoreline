/**
 * Length-prefixed binary framing over Hyperswarm duplex streams.
 *
 * Wire format per frame:
 *   [4 bytes u32be payloadLength][1 byte tag][payload bytes]
 *
 * Tags:
 *   0x01 = JSON control/RPC message
 *   0x02 = Raw Yjs update: [2 bytes u16be pathLen][utf8 path][yjs update bytes]
 *   0x03 = Raw asset chunk: [2 bytes u16be reqIdLen][utf8 reqId][4 bytes u32be offset][chunk bytes]
 */

export const TAG_JSON = 0x01;
export const TAG_YJS = 0x02;
export const TAG_ASSET_CHUNK = 0x03;

/** Guard against corrupt or hostile frame lengths (16 MiB). */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

export type DecodedFrame =
    | { tag: typeof TAG_JSON; json: unknown }
    | { tag: typeof TAG_YJS; filePath: string; update: Uint8Array }
    | {
          tag: typeof TAG_ASSET_CHUNK;
          reqId: string;
          offset: number;
          data: Uint8Array;
      };

function wrapPayload(tag: number, body: Uint8Array): Buffer {
    const total = 1 + body.byteLength;
    const out = Buffer.allocUnsafe(4 + total);
    out.writeUInt32BE(total, 0);
    out[4] = tag;
    out.set(body, 5);
    return out;
}

export function encodeJsonFrame(payload: unknown): Buffer {
    return wrapPayload(TAG_JSON, Buffer.from(JSON.stringify(payload), 'utf8'));
}

export function encodeYjsFrame(filePath: string, update: Uint8Array): Buffer {
    const pathBuf = Buffer.from(filePath, 'utf8');
    const body = Buffer.allocUnsafe(2 + pathBuf.byteLength + update.byteLength);
    body.writeUInt16BE(pathBuf.byteLength, 0);
    pathBuf.copy(body, 2);
    body.set(update, 2 + pathBuf.byteLength);
    return wrapPayload(TAG_YJS, body);
}

export function encodeAssetChunkFrame(
    reqId: string,
    offset: number,
    data: Uint8Array,
): Buffer {
    const idBuf = Buffer.from(reqId, 'utf8');
    const body = Buffer.allocUnsafe(2 + idBuf.byteLength + 4 + data.byteLength);
    body.writeUInt16BE(idBuf.byteLength, 0);
    idBuf.copy(body, 2);
    body.writeUInt32BE(offset >>> 0, 2 + idBuf.byteLength);
    body.set(data, 6 + idBuf.byteLength);
    return wrapPayload(TAG_ASSET_CHUNK, body);
}

function parseFrame(tag: number, body: Buffer): DecodedFrame | null {
    if (tag === TAG_JSON) {
        try {
            return { tag: TAG_JSON, json: JSON.parse(body.toString('utf8')) };
        } catch {
            return null;
        }
    }
    if (tag === TAG_YJS) {
        if (body.byteLength < 2) {
            return null;
        }
        const pathLen = body.readUInt16BE(0);
        if (body.byteLength < 2 + pathLen) {
            return null;
        }
        const filePath = body.subarray(2, 2 + pathLen).toString('utf8');
        const update = new Uint8Array(
            body.buffer,
            body.byteOffset + 2 + pathLen,
            body.byteLength - 2 - pathLen,
        );
        return { tag: TAG_YJS, filePath, update: update.slice() };
    }
    if (tag === TAG_ASSET_CHUNK) {
        if (body.byteLength < 6) {
            return null;
        }
        const idLen = body.readUInt16BE(0);
        if (body.byteLength < 6 + idLen) {
            return null;
        }
        const reqId = body.subarray(2, 2 + idLen).toString('utf8');
        const offset = body.readUInt32BE(2 + idLen);
        const data = new Uint8Array(
            body.buffer,
            body.byteOffset + 6 + idLen,
            body.byteLength - 6 - idLen,
        );
        return { tag: TAG_ASSET_CHUNK, reqId, offset, data: data.slice() };
    }
    return null;
}

/** Streaming decoder that reassembles length-prefixed frames from arbitrary chunks. */
export class FrameDecoder {
    private buffer: Buffer = Buffer.alloc(0);

    push(chunk: Uint8Array): DecodedFrame[] {
        const next = Buffer.from(
            chunk.buffer,
            chunk.byteOffset,
            chunk.byteLength,
        );
        this.buffer =
            this.buffer.byteLength === 0
                ? next
                : Buffer.concat([this.buffer, next]);

        const frames: DecodedFrame[] = [];
        let offset = 0;
        while (this.buffer.byteLength - offset >= 4) {
            const len = this.buffer.readUInt32BE(offset);
            if (len < 1 || len > MAX_FRAME_BYTES) {
                throw new Error(`Invalid session frame length: ${len}`);
            }
            if (this.buffer.byteLength - offset < 4 + len) {
                break;
            }
            const tag = this.buffer[offset + 4];
            const body = this.buffer.subarray(offset + 5, offset + 4 + len);
            const decoded = parseFrame(tag, body);
            if (decoded) {
                frames.push(decoded);
            }
            offset += 4 + len;
        }
        if (offset > 0) {
            this.buffer =
                offset === this.buffer.byteLength
                    ? Buffer.alloc(0)
                    : Buffer.from(this.buffer.subarray(offset));
        }
        return frames;
    }
}
