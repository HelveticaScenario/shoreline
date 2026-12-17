import type { Duplex } from 'node:stream';
import c, { type Encoder } from 'compact-encoding';
import Protomux, { type ProtomuxChannel } from 'protomux';
import { z } from 'zod';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    RemoteCursorState,
    SessionClockState,
    SessionPeer,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';

export const PROTOCOL_CONTROL = 'shoreline/control';
export const PROTOCOL_YJS = 'shoreline/yjs';
export const PROTOCOL_ASSETS = 'shoreline/assets';

/** Maximum UTF-8 byte size for a single JSON control message (4 MiB). */
export const MAX_CONTROL_MESSAGE_BYTES = 4 * 1024 * 1024;

const AssetKindSchema = z.enum(['wav', 'image', 'video', 'drawing', 'syx']);

const FileTreeEntrySchema: z.ZodType<FileTreeEntry> = z.lazy(() =>
    z.object({
        children: z.array(FileTreeEntrySchema).optional(),
        fileType: z
            .enum(['patch', 'wav', 'image', 'video', 'drawing', 'syx'])
            .optional(),
        name: z.string(),
        path: z.string(),
        type: z.enum(['file', 'directory']),
    }),
);

const AssetManifestEntrySchema: z.ZodType<AssetManifestEntry> = z.object({
    kind: AssetKindSchema,
    path: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    size: z.number().int().nonnegative(),
});

const SessionClockStateSchema: z.ZodType<SessionClockState> = z.object({
    denominator: z.number().int().min(1).max(64),
    numerator: z.number().int().min(1).max(64),
    originBar: z.number().finite(),
    originHostMs: z.number().finite(),
    playing: z.boolean(),
    tempo: z.number().finite().min(1).max(999),
});

const RelPosSchema = z
    .array(z.number().int().min(0).max(255))
    .max(512)
    .optional();

const RemoteSelectionRangeSchema = z.object({
    endColumn: z.number().int().min(1),
    endLineNumber: z.number().int().min(1),
    startColumn: z.number().int().min(1),
    startLineNumber: z.number().int().min(1),
});

export const RemoteCursorStateSchema: z.ZodType<RemoteCursorState> = z.object({
    column: z.number().int().min(1),
    filePath: z.string().min(1),
    lineNumber: z.number().int().min(1),
    relPos: RelPosSchema,
    selection: RemoteSelectionRangeSchema.optional(),
    selectionEndRelPos: RelPosSchema,
    selectionStartRelPos: RelPosSchema,
});

const SessionPeerSchema: z.ZodType<SessionPeer> = z.object({
    activeFile: z.string().optional(),
    color: z.string().min(1).max(32),
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(64),
    role: z.enum(['host', 'guest']),
});

export const QueuedTriggerSchema = z.enum(['Immediate', 'NextBeat', 'NextBar']);

const SessionPlaybackCommandSchema: z.ZodType<SessionPlaybackCommand> =
    z.discriminatedUnion('kind', [
        z.object({
            atBar: z.number().finite().optional(),
            bufferPath: z.string(),
            clock: SessionClockStateSchema,
            kind: z.literal('run'),
            senderId: z.string(),
            seq: z.number().int().nonnegative(),
            source: z.string(),
            trigger: QueuedTriggerSchema,
        }),
        z.object({
            clock: SessionClockStateSchema,
            kind: z.literal('stop'),
            senderId: z.string(),
            seq: z.number().int().nonnegative(),
        }),
    ]);

export const ControlMessageSchema = z.discriminatedUnion('type', [
    z.object({
        name: z.string().max(128),
        t0: z.number().finite(),
        type: z.literal('hello'),
    }),
    z.object({
        assignedColor: z.string().min(1).max(32),
        assignedPeerId: z.string().min(1).max(128),
        clock: SessionClockStateSchema,
        fileTree: z.array(FileTreeEntrySchema),
        hostId: z.string().min(1).max(128),
        hostName: z.string().min(1).max(64),
        lastPlayback: SessionPlaybackCommandSchema.nullable(),
        manifest: z.array(AssetManifestEntrySchema),
        manifestReady: z.boolean().optional(),
        peers: z.array(SessionPeerSchema),
        t0: z.number().finite(),
        t1: z.number().finite(),
        type: z.literal('welcome'),
    }),
    z.object({
        peers: z.array(SessionPeerSchema),
        type: z.literal('peers'),
    }),
    z.object({
        fileTree: z.array(FileTreeEntrySchema),
        type: z.literal('tree'),
    }),
    z.object({
        manifest: z.array(AssetManifestEntrySchema),
        type: z.literal('manifest'),
    }),
    z.object({
        id: z.number().int().nonnegative(),
        t0: z.number().finite(),
        type: z.literal('ping'),
    }),
    z.object({
        id: z.number().int().nonnegative(),
        t0: z.number().finite(),
        t1: z.number().finite(),
        type: z.literal('pong'),
    }),
    z.object({
        command: SessionPlaybackCommandSchema,
        type: z.literal('playback'),
    }),
    z.object({
        cursor: RemoteCursorStateSchema.nullable(),
        peerId: z.string().max(128),
        type: z.literal('cursor'),
    }),
    z.object({
        name: z.string().max(128),
        type: z.literal('renamePeer'),
    }),
    z.object({
        content: z.string(),
        filePath: z.string().min(1),
        type: z.literal('fileSaved'),
    }),
    z.object({
        newPath: z.string().min(1),
        oldPath: z.string().min(1),
        type: z.literal('pathRenamed'),
    }),
    z.object({
        path: z.string().min(1),
        type: z.literal('pathDeleted'),
    }),
    z.object({
        method: z.string().min(1).max(64),
        params: z.unknown(),
        reqId: z.string().min(1).max(128),
        type: z.literal('rpcReq'),
    }),
    z.object({
        error: z.string().optional(),
        ok: z.boolean(),
        reqId: z.string().min(1).max(128),
        result: z.unknown().optional(),
        type: z.literal('rpcRes'),
    }),
    z.object({
        reqId: z.string().min(1).max(128),
        sha256: z.string().regex(/^[a-f0-9]{64}$/i),
        type: z.literal('assetReq'),
    }),
    z.object({
        reqId: z.string().min(1).max(128),
        type: z.literal('assetCancel'),
    }),
    z.object({
        error: z.string().optional(),
        ok: z.boolean(),
        reqId: z.string().min(1).max(128),
        type: z.literal('assetEnd'),
    }),
    z.object({
        type: z.literal('hostLeaving'),
    }),
]);

export type ControlMessage = z.infer<typeof ControlMessageSchema>;

export const RpcPathParamSchema = z.object({
    path: z.string().min(1),
});

export const RpcWriteFileParamSchema = z.object({
    content: z.string(),
    path: z.string().min(1),
});

export const RpcCreateFileParamSchema = z.object({
    content: z.string().optional().default(''),
    path: z.string().min(1),
});

export const RpcRenamePathParamSchema = z.object({
    newPath: z.string().min(1),
    oldPath: z.string().min(1),
});

export const RpcPlaybackRunParamSchema = z.object({
    bufferPath: z.string().min(1),
    tempoMeta: z
        .object({
            denominator: z.number().int().min(1).max(64),
            numerator: z.number().int().min(1).max(64),
            tempo: z.number().finite().min(1).max(999),
        })
        .optional(),
    trigger: QueuedTriggerSchema.optional().default('Immediate'),
});

export const RpcControlCommitHeaderSchema = z.object({
    bufferPath: z.string().min(1),
    kind: z.enum([
        'slider',
        'button',
        'groupCollapse',
        'mixer',
        'eq',
        'keyframes',
        'scope',
    ]),
});

export interface YjsWireMessage {
    filePath: string;
    payload: Uint8Array;
}

export interface AssetChunkMessage {
    reqId: string;
    offset: number;
    data: Uint8Array;
}

const yjsWireEncoding: Encoder<YjsWireMessage> = {
    decode(state): YjsWireMessage {
        const filePath = c.string.decode(state);
        const payload = c.uint8array.decode(state);
        return { filePath, payload };
    },
    encode(state, m): void {
        c.string.encode(state, m.filePath);
        c.uint8array.encode(state, m.payload);
    },
    preencode(state, m): void {
        c.string.preencode(state, m.filePath);
        c.uint8array.preencode(state, m.payload);
    },
};

const assetChunkEncoding: Encoder<AssetChunkMessage> = {
    decode(state): AssetChunkMessage {
        const reqId = c.string.decode(state);
        const offset = c.uint.decode(state);
        const data = c.uint8array.decode(state);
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

export interface SessionChannelHandlers {
    onControl: (msg: ControlMessage) => void;
    onYjs: (msg: YjsWireMessage) => void;
    onAssetChunk?: (msg: AssetChunkMessage) => void;
    onClose?: () => void;
}

export interface SessionChannels {
    readonly mux: Protomux;
    readonly socket: Duplex;
    readonly controlChannel: ProtomuxChannel;
    readonly yjsChannel: ProtomuxChannel;
    readonly assetsChannel: ProtomuxChannel;
    sendControl: (msg: ControlMessage) => boolean;
    /** Drop non-critical frames (like cursor telemetry) when the transport is backpressured. */
    sendControlBestEffort: (msg: ControlMessage) => boolean;
    sendYjs: (msg: YjsWireMessage) => boolean;
    sendAssetChunk: (msg: AssetChunkMessage) => boolean;
    waitForDrain: (signal?: AbortSignal) => Promise<boolean>;
    close: () => void;
}

/**
 * Attach Shoreline's three `protomux` channels (`shoreline/yjs`, `shoreline/assets`,
 * `shoreline/control`) onto a Hyperswarm secret-stream (or any message-framed Duplex).
 *
 * Opens `yjs` and `assets` before `control` so binary frames always arrive on an
 * opened channel in exact stream order ahead of control replies (such as `rpcRes`).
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
    const handleClose = () => {
        if (closed) {
            return;
        }
        closed = true;
        notifyDrain();
        handlers.onClose?.();
    };

    socket.on('close', handleClose);
    socket.on('error', handleClose);

    const yjsChannel = mux.createChannel({
        onclose: () => {},
        protocol: PROTOCOL_YJS,
    });
    const assetsChannel = mux.createChannel({
        onclose: () => {},
        ondrain: notifyDrain,
        protocol: PROTOCOL_ASSETS,
    });
    const controlChannel = mux.createChannel({
        onclose: () => {},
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
        encoding: c.string,
        onmessage: (raw) => {
            if (Buffer.byteLength(raw, 'utf8') > MAX_CONTROL_MESSAGE_BYTES) {
                socket.destroy(new Error('Control message exceeds size limit'));
                return;
            }
            let parsedJson: unknown;
            try {
                parsedJson = JSON.parse(raw);
            } catch {
                return;
            }
            const validated = ControlMessageSchema.safeParse(parsedJson);
            if (!validated.success) {
                return;
            }
            try {
                handlers.onControl(validated.data);
            } catch {
                // Ignore handler error on individual control message.
            }
        },
    });

    // Open binary channels before control so control replies (e.g. `openFile`)
    // never race channel pairing on the receiving peer.
    yjsChannel.open();
    assetsChannel.open();
    controlChannel.open();

    const canSend = (channel: ProtomuxChannel): boolean =>
        !closed &&
        !channel.closed &&
        !socket.destroyed &&
        !socket.writableEnded;

    const sendControl = (msg: ControlMessage): boolean => {
        if (!canSend(controlChannel)) {
            return false;
        }
        return controlMsg.send(JSON.stringify(msg));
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
        if (closed || socket.destroyed || socket.writableEnded) {
            return Promise.resolve(false);
        }
        if (signal?.aborted) {
            return Promise.resolve(false);
        }
        if (assetsChannel.drained) {
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            const onDone = () => {
                signal?.removeEventListener('abort', onAbort);
                drainWaiters.delete(onDone);
                resolve(
                    !closed &&
                        !socket.destroyed &&
                        !socket.writableEnded &&
                        !signal?.aborted,
                );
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
        close: () => {
            yjsChannel.close();
            assetsChannel.close();
            controlChannel.close();
        },
        controlChannel,
        mux,
        sendAssetChunk,
        sendControl,
        sendControlBestEffort,
        sendYjs,
        socket,
        waitForDrain,
        yjsChannel,
    };
}
