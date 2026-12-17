import { z } from 'zod';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    AssetManifestEntry,
    SessionClockState,
    SessionPeer,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import {
    RemoteCursorStateSchema,
    SessionControlApplySchema,
} from './protocolControlSchemas';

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

const SessionPeerSchema: z.ZodType<SessionPeer> = z.object({
    activeFile: z.string().optional(),
    color: z.string().min(1).max(32),
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(64),
    role: z.enum(['host', 'guest']),
});

const QueuedTriggerSchema = z.enum(['Immediate', 'NextBeat', 'NextBar']);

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
