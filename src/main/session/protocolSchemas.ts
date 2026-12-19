import { z } from 'zod';
import { queuedTriggerSchema } from '../../shared/queuedTrigger';
import { auditionMarkSchema, runPlaySchema } from '../../shared/auditionTypes';
import { historyNodeIdSchema } from '../../shared/historySchemas';
import { songMarkSchema, songStateSchema } from '../../shared/song/songTypes';
import { SLOT_ID_RE } from '../../shared/sessionPaths';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { SlotStatusEntry } from '../../shared/dsl/slotTypes';
import type {
    AssetManifestEntry,
    SessionAssetSyncState,
    SessionClockState,
    SessionControlLock,
    SessionControlLocks,
    SessionPeer,
    SessionPeerAssetProgress,
    SessionPlaybackCommand,
    SessionSlotClaims,
    SlotClaimRecord,
} from '../../shared/sessionTypes';
import {
    RemoteCursorStateSchema,
    SessionControlApplySchema,
} from './protocolControlSchemas';
import { MAX_PENDING_PLAYBACK } from './hostRunTimeline';
import { SLOT_STATUS_LIMITS } from './slotStatusWire';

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

const SessionPeerAssetProgressSchema: z.ZodType<SessionPeerAssetProgress> =
    z.object({
        bytesDone: z.number().int().nonnegative(),
        bytesTotal: z.number().int().nonnegative(),
        done: z.boolean(),
        error: z.string().max(512).optional(),
        name: z.string().max(64),
        peerId: z.string().min(1).max(128),
    });

const SessionAssetSyncStateSchema: z.ZodType<SessionAssetSyncState> = z.object({
    assetCount: z.number().int().nonnegative(),
    bufferPath: z.string().min(1),
    bytesDone: z.number().int().nonnegative(),
    bytesTotal: z.number().int().nonnegative(),
    peers: z.array(SessionPeerAssetProgressSchema),
    syncId: z.string().min(1).max(128),
});

const SessionClockStateSchema: z.ZodType<SessionClockState> = z.object({
    denominator: z.number().int().min(1).max(64),
    nextDenominator: z.number().int().min(1).max(64).optional(),
    nextNumerator: z.number().int().min(1).max(64).optional(),
    nextOriginBar: z.number().finite().optional(),
    nextResetBar: z.boolean().optional(),
    nextTempo: z.number().finite().min(1).max(999).optional(),
    numerator: z.number().int().min(1).max(64),
    originBar: z.number().finite(),
    originHostMs: z.number().finite(),
    playing: z.boolean(),
    restartEpoch: z.number().int().min(0).max(0xffff_ffff).optional(),
    tempo: z.number().finite().min(1).max(999),
});

const SessionPeerSchema: z.ZodType<SessionPeer> = z.object({
    activeFile: z.string().optional(),
    color: z.string().min(1).max(32),
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(64),
    role: z.enum(['host', 'guest']),
});

const SlotIdSchema = z.string().regex(SLOT_ID_RE);

const SlotClaimRecordSchema: z.ZodType<SlotClaimRecord> = z.object({
    mode: z.enum(['auto', 'explicit']),
    peerId: z.string().min(1).max(128),
    since: z.number().finite(),
    slotId: SlotIdSchema,
});

export const SessionSlotClaimsSchema: z.ZodType<SessionSlotClaims> = z.record(
    z.string(),
    z.record(z.string(), SlotClaimRecordSchema),
);

const SessionControlLockSchema: z.ZodType<SessionControlLock> = z.object({
    bufferPath: z.string().min(1).max(1024),
    controlId: z.string().min(1).max(512),
    peerId: z.string().min(1).max(128),
    since: z.number().finite(),
});

const SessionControlLocksSchema: z.ZodType<SessionControlLocks> = z.record(
    z.string(),
    z.record(z.string(), SessionControlLockSchema),
);

const SlotStatusEntrySchema: z.ZodType<SlotStatusEntry> = z.object({
    blockers: z
        .array(z.string().max(SLOT_STATUS_LIMITS.blockerLength))
        .max(SLOT_STATUS_LIMITS.blockers)
        .optional(),
    id: z.string().min(1).max(SLOT_STATUS_LIMITS.idLength),
    kind: z.enum([
        'const',
        'statement',
        'track',
        'group',
        'bus',
        'globalSetting',
        'globalCall',
        'type',
        'broken',
    ]),
    message: z.string().max(SLOT_STATUS_LIMITS.messageLength).optional(),
    name: z.string().max(SLOT_STATUS_LIMITS.nameLength).nullable(),
    reason: z
        .enum([
            'syntax_error',
            'validation_error',
            'upstream_error',
            'runtime_error',
            'blocked_by_dependent',
            'unclaimed',
        ])
        .optional(),
    status: z.enum(['synced', 'stale_running', 'hole']),
});

const SessionPlaybackCommandSchema: z.ZodType<SessionPlaybackCommand> =
    z.discriminatedUnion('kind', [
        z.object({
            atBar: z.number().finite().optional(),
            audition: auditionMarkSchema.optional(),
            bufferPath: z.string(),
            clock: SessionClockStateSchema,
            holeSlots: z.array(z.string()).optional(),
            kind: z.literal('run'),
            senderId: z.string(),
            seq: z.number().int().nonnegative(),
            slotStatuses: z
                .array(SlotStatusEntrySchema)
                .max(SLOT_STATUS_LIMITS.statuses)
                .optional(),
            song: songMarkSchema.optional(),
            source: z.string(),
            staleSlots: z.array(z.string()).optional(),
            trigger: queuedTriggerSchema,
            updatedSlots: z.array(z.string()).optional(),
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
        activeEditor: z.string().min(1).max(512).nullable().optional(),
        assignedColor: z.string().min(1).max(32),
        assignedPeerId: z.string().min(1).max(128),
        claims: SessionSlotClaimsSchema.optional(),
        clock: SessionClockStateSchema,
        controlLocks: SessionControlLocksSchema.optional(),
        fileTree: z.array(FileTreeEntrySchema),
        hostId: z.string().min(1).max(128),
        hostName: z.string().min(1).max(64),
        lastPlayback: SessionPlaybackCommandSchema.nullable(),
        manifest: z.array(AssetManifestEntrySchema),
        manifestReady: z.boolean().optional(),
        openEditors: z.array(z.string().min(1).max(512)).max(256).optional(),
        openEditorsRev: z.number().int().nonnegative().optional(),
        peers: z.array(SessionPeerSchema),
        pendingPlayback: z
            .array(SessionPlaybackCommandSchema)
            .max(MAX_PENDING_PLAYBACK)
            .optional(),
        song: songStateSchema.optional(),
        t0: z.number().finite(),
        t1: z.number().finite(),
        type: z.literal('welcome'),
    }),
    z.object({
        openEditors: z.array(z.string().min(1).max(512)).max(256),
        openEditorsRev: z.number().int().nonnegative().optional(),
        type: z.literal('openEditors'),
    }),
    z.object({
        peers: z.array(SessionPeerSchema),
        type: z.literal('peers'),
    }),
    z.object({
        claims: SessionSlotClaimsSchema,
        type: z.literal('claims'),
    }),
    z.object({
        controlLocks: SessionControlLocksSchema,
        type: z.literal('controlLocks'),
    }),
    z.object({
        action: z.enum(['acquire', 'release']),
        bufferPath: z.string().min(1).max(1024),
        controlId: z.string().min(1).max(512),
        type: z.literal('controlLock'),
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
        path: z.string().min(1).max(1024),
        type: z.literal('historyChanged'),
    }),
    z.object({
        state: songStateSchema,
        type: z.literal('songState'),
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
        assets: z.array(AssetManifestEntrySchema),
        bufferPath: z.string().min(1),
        source: z.string().optional(),
        syncId: z.string().min(1).max(128),
        type: z.literal('prepareAssets'),
    }),
    z.object({
        syncId: z.string().min(1).max(128),
        type: z.literal('cancelPrepareAssets'),
    }),
    z.object({
        assetCount: z.number().int().nonnegative().optional(),
        bytesDone: z.number().int().nonnegative(),
        bytesTotal: z.number().int().nonnegative(),
        done: z.boolean(),
        error: z.string().max(512).optional(),
        needsTransfer: z.boolean().optional(),
        prepareFailed: z.boolean().optional(),
        syncId: z.string().min(1).max(128),
        type: z.literal('assetSyncProgress'),
    }),
    z.object({
        state: SessionAssetSyncStateSchema.nullable(),
        type: z.literal('assetSync'),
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

export const RpcHistorySourceParamSchema = z.object({
    id: historyNodeIdSchema,
    path: z.string().min(1).max(1024),
});

export const RpcWriteFileParamSchema = z.object({
    content: z.string(),
    path: z.string().min(1).max(1024),
});

export const RpcCreateUntitledParamSchema = z.object({
    content: z.string().max(4 * 1024 * 1024),
});

export const RpcPromoteUntitledParamSchema = z.object({
    content: z.string().max(4 * 1024 * 1024),
    filePath: z.string().min(1).max(1024),
    untitledPath: z.string().min(1).max(1024),
});

export const RpcRenamePathParamSchema = z.object({
    newPath: z.string().min(1).max(1024),
    oldPath: z.string().min(1).max(1024),
});

export const RpcPlaybackRunParamSchema = z.object({
    bufferPath: z.string().min(1).max(1024),
    play: runPlaySchema.optional(),
    tempoMeta: z
        .object({
            denominator: z.number().int().min(1).max(64),
            numerator: z.number().int().min(1).max(64),
            tempo: z.number().finite().min(1).max(999),
        })
        .optional(),
    trigger: queuedTriggerSchema.optional().default('Immediate'),
});

export const RpcClaimSlotParamSchema = z.object({
    bufferPath: z.string().min(1).max(1024),
    mode: z.enum(['auto', 'explicit']).optional().default('explicit'),
    slotId: SlotIdSchema,
    takeover: z.boolean().optional(),
});

export const RpcReleaseSlotParamSchema = z.object({
    bufferPath: z.string().min(1).max(1024),
    slotId: SlotIdSchema,
});
