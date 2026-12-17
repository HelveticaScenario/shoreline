import type { Duplex } from 'node:stream';
import c, { type Encoder } from 'compact-encoding';
import Protomux, { type ProtomuxChannel } from 'protomux';
import { z } from 'zod';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    RemoteCursorState,
    SemanticControlIntent,
    SessionClockState,
    SessionControlApplyEvent,
    SessionPeer,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';

export const PROTOCOL_CONTROL = 'shoreline/control';
export const PROTOCOL_YJS = 'shoreline/yjs';
export const PROTOCOL_ASSETS = 'shoreline/assets';

/** Maximum UTF-8 byte size for a single JSON control message (4 MiB). */
export const MAX_CONTROL_MESSAGE_BYTES = 4 * 1024 * 1024;
/** Maximum binary payload size for a single Yjs sync/update message (8 MiB). */
const MAX_YJS_MESSAGE_BYTES = 8 * 1024 * 1024;
/** Maximum binary chunk size for a single asset chunk message (256 KiB). */
const MAX_ASSET_CHUNK_BYTES = 256 * 1024;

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

const GroupPathSchema = z.array(z.string().max(128)).max(16);
const NonNegIntSchema = z.number().int().min(0).max(10_000);
const AnchorOffsetSchema = z
    .number()
    .int()
    .min(0)
    .max(MAX_CONTROL_MESSAGE_BYTES);

const MixerActionSchema = z.discriminatedUnion('type', [
    z.object({
        fromTrack: z.boolean().optional(),
        type: z.literal('gain'),
        value: z.number().finite().min(0).max(10).nullable(),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        type: z.literal('pan'),
        value: z.number().finite().min(-5).max(5).nullable(),
    }),
    z.object({
        prop: z.enum(['mute', 'solo']),
        type: z.literal('state'),
        value: z.boolean(),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        target: z.string().min(1).max(128),
        type: z.literal('send'),
        value: z.number().finite().min(0).max(5),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        target: z.string().min(1).max(128),
        type: z.literal('removeSend'),
    }),
]);

const CableSignalSchema = z
    .object({
        lane: z.number().int().min(0).max(64).optional(),
        module: z.string().min(1).max(128),
        port: z.string().min(1).max(64),
        type: z.literal('cable'),
    })
    .strict();

const SignalParamAtomSchema = z.union([
    z.number().finite(),
    z.string().max(64),
    z.null(),
    CableSignalSchema,
]);

const PolySignalParamSchema = z.union([
    SignalParamAtomSchema,
    z.array(SignalParamAtomSchema).max(64),
]);

const EqSectionSchema = z
    .object({
        freq: PolySignalParamSchema,
        gain: PolySignalParamSchema.optional(),
        q: PolySignalParamSchema.optional(),
        type: z.string().max(32).optional(),
    })
    .strict();

const EqSectionListSchema = z.array(EqSectionSchema).max(64);

const EqInlineParamsSchema = z
    .object({
        sections: z.union([
            EqSectionListSchema,
            z.array(EqSectionListSchema).max(64),
        ]),
    })
    .strict();

const KeyframeCurveSchema = z.union([
    z.null(),
    SignalParamAtomSchema,
    z.tuple([PolySignalParamSchema]),
    z.tuple([PolySignalParamSchema, PolySignalParamSchema]),
    z.tuple([
        PolySignalParamSchema,
        PolySignalParamSchema,
        PolySignalParamSchema,
        PolySignalParamSchema,
    ]),
]);

const KeyframeEntrySchema = z.union([
    PolySignalParamSchema,
    z
        .tuple([PolySignalParamSchema])
        .or(z.tuple([PolySignalParamSchema, z.number().finite().nullable()]))
        .or(
            z.tuple([
                PolySignalParamSchema,
                z.number().finite().nullable(),
                KeyframeCurveSchema,
            ]),
        ),
]);

const KeyframesInlineParamsSchema = z
    .object({
        keyframes: z.array(KeyframeEntrySchema).max(512),
        wrap: z.boolean().optional(),
    })
    .strict();

export const SessionControlApplySchema: z.ZodType<SessionControlApplyEvent> =
    z.discriminatedUnion('kind', [
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('slider'),
            label: z.string().min(1).max(128),
            value: z.number().finite(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('button'),
            label: z.string().min(1).max(128),
            mode: z.enum(['toggle', 'gate']),
            pressed: z.boolean(),
        }),
        z.object({
            action: MixerActionSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('mixer'),
            trackKey: z.string().min(1).max(128),
        }),
        z
            .object({
                bufferPath: z.string().min(1).max(1024),
                kind: z.literal('inlinePanel'),
                panelIndex: NonNegIntSchema,
                panelKind: z.enum(['eq', 'keyframes']),
                params: z.union([
                    EqInlineParamsSchema,
                    KeyframesInlineParamsSchema,
                ]),
            })
            .superRefine((val, ctx) => {
                const ok =
                    val.panelKind === 'eq'
                        ? EqInlineParamsSchema.safeParse(val.params).success
                        : KeyframesInlineParamsSchema.safeParse(val.params)
                              .success;
                if (!ok) {
                    ctx.addIssue({
                        code: 'custom',
                        message: `Invalid inlinePanel params for ${val.panelKind}`,
                    });
                }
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
        event: SessionControlApplySchema,
        type: z.literal('controlApply'),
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
        hostName: z.string().min(1).max(64),
        type: z.literal('awaitingApproval'),
    }),
    z.object({
        reason: z.string().max(256).optional(),
        type: z.literal('joinDenied'),
    }),
    z.object({
        type: z.literal('hostLeaving'),
    }),
]);

export type ControlMessage = z.infer<typeof ControlMessageSchema>;

export const RpcPathParamSchema = z.object({
    path: z.string().min(1).max(1024),
});

export const RpcWriteFileParamSchema = z.object({
    content: z.string(),
    path: z.string().min(1).max(1024),
});

export const RpcRenamePathParamSchema = z.object({
    newPath: z.string().min(1).max(1024),
    oldPath: z.string().min(1).max(1024),
});

export const RpcPlaybackRunParamSchema = z.object({
    bufferPath: z.string().min(1).max(1024),
    tempoMeta: z
        .object({
            denominator: z.number().int().min(1).max(64),
            numerator: z.number().int().min(1).max(64),
            tempo: z.number().finite().min(1).max(999),
        })
        .optional(),
    trigger: QueuedTriggerSchema.optional().default('Immediate'),
});

// Strict Zod schema for `SemanticControlIntent` RPC payloads.
const FieldValueSchema = z.object({
    quoted: z.boolean().optional(),
    text: z.string().max(64),
});
const EqFieldSchema = z.enum(['type', 'freq', 'gain', 'q']);

const EqOpSchema = z.discriminatedUnion('kind', [
    z.object({
        field: EqFieldSchema,
        index: NonNegIntSchema,
        kind: z.literal('set'),
        value: FieldValueSchema,
    }),
    z.object({
        fields: z.object({
            freq: FieldValueSchema.optional(),
            gain: FieldValueSchema.optional(),
            q: FieldValueSchema.optional(),
            type: FieldValueSchema.optional(),
        }),
        kind: z.literal('add'),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('remove'),
    }),
]);

const EqLaneOpSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('split') }),
    z.object({ from: NonNegIntSchema, kind: z.literal('addLane') }),
    z.object({ index: NonNegIntSchema, kind: z.literal('removeLane') }),
]);

const KeyframeStructuralOpSchema = z.discriminatedUnion('kind', [
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('value'),
        lane: NonNegIntSchema,
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('position'),
        position: z.string().max(64),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('curve'),
        numbers: z.array(z.string().max(64)).max(4).nullable(),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('add'),
        position: z.string().max(64).nullable(),
        value: z.string().max(64),
    }),
    z.object({ index: NonNegIntSchema, kind: z.literal('remove') }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('split'),
        lanes: z.number().int().min(2).max(64),
    }),
    z.object({
        entries: z
            .array(
                z.union([
                    z.object({
                        keep: NonNegIntSchema,
                        position: z.string().max(64),
                    }),
                    z.object({
                        keep: z.undefined().optional(),
                        text: z.string().max(256),
                    }),
                ]),
            )
            .max(512),
        kind: z.literal('rewrite'),
    }),
    z.object({ kind: z.literal('wrap'), wrap: z.boolean() }),
]);

const KeyframesOpSchema = z.discriminatedUnion('kind', [
    z.object({
        field: z.enum(['value', 'position']),
        index: NonNegIntSchema,
        kind: z.literal('setLiteral'),
        lane: NonNegIntSchema.optional(),
        text: z.string().max(64),
    }),
    z.object({
        kind: z.literal('structural'),
        op: KeyframeStructuralOpSchema,
    }),
]);

const ScopeTriggerSourceSchema = z.union([
    z.enum(['L', 'R']),
    z.number().int().min(0).max(64),
    z.tuple([z.number().int().min(0).max(64), z.enum(['L', 'R'])]),
]);

const ScopeConfigPatchSchema = z.object({
    height: z.number().finite().min(32).max(2000).optional(),
    range: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    timebase: z
        .union([z.enum(['beat', 'bar']), z.number().finite().positive()])
        .optional(),
    trigger: z
        .union([
            z.boolean(),
            z.number().finite(),
            z.literal('single'),
            z.tuple([z.literal('single'), z.number().finite()]),
        ])
        .optional(),
    triggerSource: ScopeTriggerSourceSchema.nullable().optional(),
});

export const RpcControlCommitSchema: z.ZodType<SemanticControlIntent> =
    z.discriminatedUnion('kind', [
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('slider'),
            label: z.string().min(1).max(128),
            value: z.number().finite(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('button'),
            label: z.string().min(1).max(128),
            pressed: z.boolean(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            collapsed: z.boolean(),
            group: GroupPathSchema,
            kind: z.literal('groupCollapse'),
            label: z.string().min(1).max(128),
        }),
        z.object({
            action: MixerActionSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('mixer'),
            main: z.boolean().optional(),
            trackKey: z.string().min(1).max(128),
        }),
        z.object({
            anchorOffset: AnchorOffsetSchema.optional(),
            anchorRelPos: RelPosSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('eq'),
            laneOp: z
                .object({ listCount: NonNegIntSchema, op: EqLaneOpSchema })
                .optional(),
            ops: z.array(EqOpSchema).max(64),
            target: z.object({
                count: NonNegIntSchema,
                list: NonNegIntSchema.nullable(),
                listCount: NonNegIntSchema,
            }),
        }),
        z.object({
            anchorOffset: AnchorOffsetSchema.optional(),
            anchorRelPos: RelPosSchema,
            bufferPath: z.string().min(1).max(1024),
            expectedCount: NonNegIntSchema,
            kind: z.literal('keyframes'),
            ops: z.array(KeyframesOpSchema).max(64),
        }),
        z.object({
            anchorOffset: AnchorOffsetSchema.optional(),
            anchorRelPos: RelPosSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('scope'),
            patch: ScopeConfigPatchSchema,
        }),
    ]);

export interface YjsWireMessage {
    filePath: string;
    payload: Uint8Array;
}

export interface AssetChunkMessage {
    reqId: string;
    offset: number;
    data: Uint8Array;
}

const MAX_FILE_PATH_BYTES = 4096;
const MAX_REQ_ID_BYTES = 256;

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
        onmessage: (raw) => {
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
        !closed && !channel.closed && !socket.destroyed && socket.writable;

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
        sendAssetChunk,
        sendControl,
        sendControlBestEffort,
        sendYjs,
        socket,
        waitForDrain,
        yjsChannel,
    };
}
