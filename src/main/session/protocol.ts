import type { Duplex } from 'node:stream';
import c, { type Encoder } from 'compact-encoding';
import Protomux, { type ProtomuxChannel } from 'protomux';
import ProtomuxRPC from 'protomux-rpc';
import { EDIT_KINDS, type EditKind } from '../../shared/sessionTypes';
import { MAX_CONTROL_MESSAGE_BYTES } from './protocolControlSchemas';
import {
    CONTROL_CHUNK_THRESHOLD_BYTES,
    controlChunkEncoding,
    createControlChunkAssembler,
    dispatchControlJson,
    sendChunkedControl,
    type ControlChunkMessage,
} from './controlChunks';
import type { ControlMessage } from './protocolSchemas';

const PROTOCOL_CONTROL = 'shoreline/control';
const PROTOCOL_YJS = 'shoreline/yjs';
const PROTOCOL_ASSETS = 'shoreline/assets';
const PROTOCOL_RPC = 'shoreline/rpc';

/** Maximum binary payload size for a single Yjs sync/update message (8 MiB). */
const MAX_YJS_MESSAGE_BYTES = 8 * 1024 * 1024;
/** Maximum UTF-8 byte size for a single JSON RPC request/response (8 MiB, covers 4 MiB files + JSON escaping). */
const MAX_RPC_MESSAGE_BYTES = 8 * 1024 * 1024;
/** Maximum binary chunk size for a single asset chunk message (256 KiB). */
const MAX_ASSET_CHUNK_BYTES = 256 * 1024;
const MAX_FILE_PATH_BYTES = 4096;
const MAX_REQ_ID_BYTES = 256;

export interface YjsWireMessage {
    filePath: string;
    payload: Uint8Array;
    /** What made the edit; left out, it was typed. */
    kind?: EditKind;
}

export interface AssetChunkMessage {
    reqId: string;
    offset: number;
    data: Uint8Array;
}

function decodeBoundedString(
    state: Parameters<Encoder<string>['decode']>[0],
    maxBytes: number,
    label: string,
): string {
    const len = c.uint.decode(state);
    if (len > maxBytes) {
        throw new Error(`${label} exceeds size limit`);
    }
    const buf = state.buffer;
    if (!buf || state.start + len > state.end) {
        throw new Error(`Truncated ${label}`);
    }
    const start = state.start;
    state.start += len;
    return Buffer.from(buf.buffer, buf.byteOffset + start, len).toString(
        'utf8',
    );
}

const kindOf = ({ kind = 'typing' }: YjsWireMessage) =>
    EDIT_KINDS.indexOf(kind);

const yjsWireEncoding: Encoder<YjsWireMessage> = {
    decode(state): YjsWireMessage {
        const filePath = decodeBoundedString(
            state,
            MAX_FILE_PATH_BYTES,
            'Yjs file path',
        );
        const payload = c.uint8array.decode(state);
        if (payload.byteLength > MAX_YJS_MESSAGE_BYTES) {
            throw new Error('Yjs message exceeds size limit');
        }
        // Only an edit that was not typed has anything after its payload.
        const kind = state.start < state.end ? c.uint.decode(state) : 0;
        return { filePath, kind: EDIT_KINDS[kind] ?? 'typing', payload };
    },
    encode(state, m): void {
        c.string.encode(state, m.filePath);
        c.uint8array.encode(state, m.payload);
        if (kindOf(m) > 0) {
            c.uint.encode(state, kindOf(m));
        }
    },
    preencode(state, m): void {
        c.string.preencode(state, m.filePath);
        c.uint8array.preencode(state, m.payload);
        if (kindOf(m) > 0) {
            c.uint.preencode(state, kindOf(m));
        }
    },
};

const assetChunkEncoding: Encoder<AssetChunkMessage> = {
    decode(state): AssetChunkMessage {
        const reqId = decodeBoundedString(
            state,
            MAX_REQ_ID_BYTES,
            'Asset request id',
        );
        const offset = c.uint.decode(state);
        const data = c.uint8array.decode(state);
        if (data.byteLength > MAX_ASSET_CHUNK_BYTES) {
            throw new Error('Asset chunk exceeds size limit');
        }
        return { data, offset, reqId };
    },
    encode(state, m): void {
        c.string.encode(state, m.reqId);
        c.uint.encode(state, m.offset);
        c.uint8array.encode(state, m.data);
    },
    preencode(state, m): void {
        c.string.preencode(state, m.reqId);
        c.uint.preencode(state, m.offset);
        c.uint8array.preencode(state, m.data);
    },
};

const boundedControlStringEncoding: Encoder<string> = {
    decode(state): string {
        return decodeBoundedString(
            state,
            MAX_CONTROL_MESSAGE_BYTES,
            'Control message',
        );
    },
    encode(state, s): void {
        c.string.encode(state, s);
    },
    preencode(state, s): void {
        c.string.preencode(state, s);
    },
};

let lastRpcValue: unknown = undefined;
let lastRpcBuf: Buffer | null = null;

function serializeBoundedRpcJson(value: unknown): Buffer {
    const normalized = value ?? null;
    if (lastRpcBuf !== null && Object.is(lastRpcValue, normalized)) {
        const cached = lastRpcBuf;
        lastRpcBuf = null;
        lastRpcValue = undefined;
        return cached;
    }
    const buf = Buffer.from(JSON.stringify(normalized), 'utf8');
    if (buf.byteLength > MAX_RPC_MESSAGE_BYTES) {
        throw new Error('RPC payload exceeds size limit');
    }
    return buf;
}

const boundedJsonEncoding: Encoder = {
    decode(state): unknown {
        const raw = decodeBoundedString(
            state,
            MAX_RPC_MESSAGE_BYTES,
            'RPC payload',
        );
        return JSON.parse(raw);
    },
    encode(state, value): void {
        c.buffer.encode(state, serializeBoundedRpcJson(value));
    },
    preencode(state, value): void {
        const normalized = value ?? null;
        const buf = Buffer.from(JSON.stringify(normalized), 'utf8');
        if (buf.byteLength > MAX_RPC_MESSAGE_BYTES) {
            throw new Error('RPC payload exceeds size limit');
        }
        lastRpcValue = normalized;
        lastRpcBuf = buf;
        c.buffer.preencode(state, buf);
    },
};

export interface SessionChannelHandlers {
    onControl: (msg: ControlMessage) => void;
    /**
     * Whether to take large, compressed control messages, which are expensive
     * to unpack, from this peer yet.
     */
    acceptsLargeControl: () => boolean;
    onYjs: (msg: YjsWireMessage) => void;
    onAssetChunk?: (msg: AssetChunkMessage) => void;
    onClose?: (error?: Error) => void;
}

export interface SessionChannels {
    readonly mux: Protomux;
    readonly socket: Duplex;
    readonly controlChannel: ProtomuxChannel;
    readonly yjsChannel: ProtomuxChannel;
    readonly assetsChannel: ProtomuxChannel;
    readonly rpc: ProtomuxRPC;
    sendControl: (msg: ControlMessage) => boolean;
    /** Drop non-critical frames (like cursor telemetry) when the transport is backpressured. */
    sendControlBestEffort: (msg: ControlMessage) => boolean;
    sendYjs: (msg: YjsWireMessage) => boolean;
    sendAssetChunk: (msg: AssetChunkMessage) => boolean;
    waitForDrain: (signal?: AbortSignal) => Promise<boolean>;
}

/**
 * Attach Shoreline's four `protomux` channels (`shoreline/yjs`, `shoreline/assets`,
 * `shoreline/control`, and `shoreline/rpc`) onto a Hyperswarm secret-stream (or
 * any message-framed Duplex).
 *
 * Opens `yjs` and `assets` before `control` and `rpc` so binary frames always
 * arrive on an opened channel in exact stream order ahead of RPC replies.
 */
export function attachSessionChannels(
    socket: Duplex,
    handlers: SessionChannelHandlers,
): SessionChannels {
    const mux = Protomux.from(socket);
    const drainWaiters = new Set<() => void>();

    const notifyDrain = () => {
        for (const waiter of [...drainWaiters]) {
            drainWaiters.delete(waiter);
            waiter();
        }
    };

    let closed = false;
    let closeError: Error | undefined;
    const handleControlJson = (raw: string) =>
        dispatchControlJson(raw, (msg) => handlers.onControl(msg));
    const chunkAssembler = createControlChunkAssembler(handleControlJson);
    let nextControlChunkId = 1;

    const handleClose = (err?: Error) => {
        if (err && !closeError) {
            closeError = err;
        }
        if (closed) {
            return;
        }
        closed = true;
        chunkAssembler.clear();
        notifyDrain();
        handlers.onClose?.(closeError);
    };

    socket.on('close', () => handleClose());
    socket.on('error', (err: Error) => {
        console.warn('[session] socket error:', err.message);
        handleClose(err);
    });

    const yjsChannel = mux.createChannel({
        onclose: () => {},
        protocol: PROTOCOL_YJS,
    });
    const assetsChannel = mux.createChannel({
        onclose: notifyDrain,
        ondrain: notifyDrain,
        protocol: PROTOCOL_ASSETS,
    });
    const controlChannel = mux.createChannel({
        onclose: notifyDrain,
        ondrain: notifyDrain,
        protocol: PROTOCOL_CONTROL,
    });

    if (!yjsChannel || !assetsChannel || !controlChannel) {
        throw new Error('Failed to open protomux session channels');
    }

    const yjsMsg = yjsChannel.addMessage<YjsWireMessage>({
        encoding: yjsWireEncoding,
        onmessage: (msg) => {
            try {
                handlers.onYjs(msg);
            } catch {
                // Ignore malformed individual Yjs message without tearing down main.
            }
        },
    });

    const assetMsg = assetsChannel.addMessage<AssetChunkMessage>({
        encoding: assetChunkEncoding,
        onmessage: (msg) => {
            try {
                handlers.onAssetChunk?.(msg);
            } catch {
                // Ignore malformed individual asset chunk.
            }
        },
    });

    const controlMsg = controlChannel.addMessage<string>({
        encoding: boundedControlStringEncoding,
        onmessage: handleControlJson,
    });

    const controlChunkMsg = controlChannel.addMessage<ControlChunkMessage>({
        encoding: controlChunkEncoding,
        onmessage: (chunk) => {
            if (handlers.acceptsLargeControl()) {
                chunkAssembler.accept(chunk);
            }
        },
    });

    // Open binary channels before control and RPC so replies (e.g. `openFile`)
    // never race channel pairing on the receiving peer.
    yjsChannel.open();
    assetsChannel.open();
    controlChannel.open();

    const rpc = new ProtomuxRPC(mux, {
        protocol: PROTOCOL_RPC,
        valueEncoding: boundedJsonEncoding,
    });

    const canSend = (channel: ProtomuxChannel): boolean =>
        !closed && !channel.closed && !socket.destroyed && socket.writable;

    const sendControl = (msg: ControlMessage): boolean => {
        if (!canSend(controlChannel)) {
            return false;
        }
        const json = JSON.stringify(msg);
        const utf8Bytes = Buffer.byteLength(json, 'utf8');
        if (utf8Bytes <= CONTROL_CHUNK_THRESHOLD_BYTES) {
            return controlMsg.send(json);
        }
        return sendChunkedControl(
            json,
            utf8Bytes,
            msg.type,
            () => nextControlChunkId++,
            (chunk) => controlChunkMsg.send(chunk),
        );
    };

    const sendControlBestEffort = (msg: ControlMessage): boolean => {
        if (!canSend(controlChannel) || !controlChannel.drained) {
            return false;
        }
        return controlMsg.send(JSON.stringify(msg));
    };

    const sendYjs = (msg: YjsWireMessage): boolean => {
        if (!canSend(yjsChannel)) {
            return false;
        }
        return yjsMsg.send(msg);
    };

    const sendAssetChunk = (msg: AssetChunkMessage): boolean => {
        if (!canSend(assetsChannel)) {
            return false;
        }
        return assetMsg.send(msg);
    };

    const waitForDrain = (signal?: AbortSignal): Promise<boolean> => {
        if (!canSend(assetsChannel) || signal?.aborted) {
            return Promise.resolve(false);
        }
        if (assetsChannel.drained) {
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            const onDone = () => {
                signal?.removeEventListener('abort', onAbort);
                drainWaiters.delete(onDone);
                resolve(canSend(assetsChannel) && !signal?.aborted);
            };
            const onAbort = () => {
                drainWaiters.delete(onDone);
                resolve(false);
            };
            drainWaiters.add(onDone);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    };

    return {
        assetsChannel,
        controlChannel,
        mux,
        rpc,
        sendAssetChunk,
        sendControl,
        sendControlBestEffort,
        sendYjs,
        socket,
        waitForDrain,
        yjsChannel,
    };
}
