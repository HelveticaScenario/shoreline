import type { QueuedTrigger } from '@modular/core';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
    SlotClaimResult,
} from '../../shared/sessionTypes';
import type { TempoMeta } from '../../shared/sessionAst';
import type { RunPlay } from '../../shared/auditionTypes';
import type {
    SongControl,
    SongControlResult,
} from '../../shared/song/songTypes';
import type { HistoryReader } from '../history/historyAccess';
import { sanitizeCursor } from './clockSync';
import type { AssetProgressUpdate } from './hostAssetBarrier';
import type { ConnectedGuest, HostPeerRegistry } from './hostPeers';
import { respondSongControl } from './hostSongRpc';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { YjsWireMessage } from './protocol';
import {
    RpcControlCommitSchema,
    sanitizeControlApplyEvent,
} from './protocolControlSchemas';
import {
    RpcClaimSlotParamSchema,
    RpcCreateUntitledParamSchema,
    RpcHistorySourceParamSchema,
    RpcPathParamSchema,
    RpcPlaybackRunParamSchema,
    RpcPromoteUntitledParamSchema,
    RpcReleaseSlotParamSchema,
    RpcRenamePathParamSchema,
    RpcWriteFileParamSchema,
    type ControlMessage,
} from './protocolSchemas';
import type { WorkspaceDocStore } from './workspaceDoc';

export function handleGuestYjsSync(
    docs: WorkspaceDocStore,
    peerId: string,
    guest: ConnectedGuest,
    msg: YjsWireMessage,
): void {
    if (!docs.has(msg.filePath)) {
        return;
    }
    const result = docs.handleSyncMessage(msg.filePath, msg.payload, peerId);
    if (result?.reply) {
        guest.channels.sendYjs({
            filePath: msg.filePath,
            payload: result.reply,
        });
    }
}

export interface HostRpcTarget {
    readonly peerRegistry: HostPeerRegistry;
    readonly docs: WorkspaceDocStore;
    loadFile: (
        normalizedPath: string,
    ) => Promise<{ content: string; savedContent: string; state: Uint8Array }>;
    saveFile: (
        relativePath: string,
        senderId?: string,
    ) => Promise<{ savedContent: string }>;
    writeFileContent: (
        relativePath: string,
        content: string,
        senderId?: string,
    ) => Promise<{ path: string; savedContent: string }>;
    openSharedEditor: (relativePath: string) => Promise<void>;
    createUntitledBuffer: (content: string) => { path: string };
    closeSharedEditor: (relativePath: string) => void;
    getOpenEditorsState: () => {
        openEditors: string[];
        openEditorsRev: number;
    };
    promoteUntitled: (
        untitledPath: string,
        filePath: string,
        content: string,
        senderId?: string,
    ) => Promise<{ path: string; savedContent: string }>;
    /** The host's patch histories, by workspace-relative path; none when it records none. */
    readonly history: HistoryReader | undefined;
    createFolder: (relativePath: string) => Promise<{ path: string }>;
    renamePath: (
        oldPath: string,
        newPath: string,
    ) => Promise<{ oldPath: string; newPath: string }>;
    deletePath: (relativePath: string) => Promise<void>;
    commitControlIntent: (
        intent: SemanticControlIntent,
        senderId?: string,
    ) => Promise<ControlCommitResult>;
    requestPlaybackRun: (
        bufferPath: string,
        trigger: QueuedTrigger,
        tempoMeta: TempoMeta | undefined,
        play: RunPlay | undefined,
        senderId: string,
    ) => Promise<SessionPlaybackRunResult>;
    requestPlaybackStop: (senderId: string) => SessionPlaybackCommand;
    cancelAssetSync: () => boolean;
    claimSlot: (
        bufferPath: string,
        slotId: string,
        mode: 'auto' | 'explicit',
        takeover: boolean,
        senderId: string,
    ) => SlotClaimResult;
    releaseSlot: (
        bufferPath: string,
        slotId: string,
        senderId: string,
    ) => boolean;
    waitAssetManifest: () => Promise<AssetManifestEntry[]>;
    onAssetSyncProgress: (peerId: string, update: AssetProgressUpdate) => void;
    onControlApply: (event: SessionControlApplyEvent, senderId: string) => void;
    setControlLock: (
        bufferPath: string,
        controlId: string,
        locked: boolean,
        senderId: string,
    ) => void;
    onCursor: (peerId: string, cursor: RemoteCursorState | null) => void;
    songControl: (control: SongControl) => Promise<SongControlResult>;
}

/**
 * Register all `protomux-rpc` responders on an admitted guest's RPC channel.
 * Registered only after host admission so unapproved peers cannot invoke RPCs.
 */
export function registerHostRpcResponders(
    target: HostRpcTarget,
    peerId: string,
    guest: ConnectedGuest,
): void {
    const { rpc } = guest.channels;

    rpc.respond('openFile', async (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        const normalized = normalizeRelativePath(rawPath);
        const loaded = await target.loadFile(normalized);
        guest.openFiles.add(normalized);
        const step2 = target.docs.encodeSyncStep2(normalized);
        const step1 = target.docs.encodeSyncStep1(normalized);
        if (step2) {
            guest.channels.sendYjs({ filePath: normalized, payload: step2 });
        }
        if (step1) {
            guest.channels.sendYjs({ filePath: normalized, payload: step1 });
        }
        return { savedContent: loaded.savedContent };
    });

    rpc.respond('closeFile', (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        guest.openFiles.delete(normalizeRelativePath(rawPath));
        return { ok: true };
    });

    rpc.respond('openSharedEditor', async (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        await target.openSharedEditor(rawPath);
        return { ok: true, ...target.getOpenEditorsState() };
    });

    // The reply carries the new doc's state for the guest to seed from, so
    // both sides share the host's insertion of the text.
    rpc.respond('createUntitled', (params) => {
        const { content } = RpcCreateUntitledParamSchema.parse(params);
        const res = target.createUntitledBuffer(content);
        guest.openFiles.add(res.path);
        const state = target.docs.encodeState(res.path);
        return {
            ...res,
            ...target.getOpenEditorsState(),
            state: state ? Buffer.from(state).toString('base64') : '',
        };
    });

    rpc.respond('closeSharedEditor', (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        target.closeSharedEditor(rawPath);
        return { ok: true, ...target.getOpenEditorsState() };
    });

    rpc.respond('promoteUntitled', async (params) => {
        const { content, filePath, untitledPath } =
            RpcPromoteUntitledParamSchema.parse(params);
        const res = await target.promoteUntitled(
            untitledPath,
            filePath,
            content,
            peerId,
        );
        guest.openFiles.add(res.path);
        const step2 = target.docs.encodeSyncStep2(res.path);
        if (step2) {
            guest.channels.sendYjs({ filePath: res.path, payload: step2 });
        }
        return res;
    });

    rpc.respond('saveFile', (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        return target.saveFile(rawPath, peerId);
    });

    rpc.respond('writeFile', async (params) => {
        const { path: rawPath, content } =
            RpcWriteFileParamSchema.parse(params);
        const normalized = normalizeRelativePath(rawPath);
        const res = await target.writeFileContent(normalized, content, peerId);
        guest.openFiles.add(normalized);
        const step2 = target.docs.encodeSyncStep2(normalized);
        if (step2) {
            guest.channels.sendYjs({ filePath: normalized, payload: step2 });
        }
        return res;
    });

    rpc.respond('historyGet', async (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        return (
            (await target.history?.view(normalizeRelativePath(rawPath))) ?? null
        );
    });

    rpc.respond('historySource', async (params) => {
        const { id, path: rawPath } = RpcHistorySourceParamSchema.parse(params);
        return (
            (await target.history?.source(
                normalizeRelativePath(rawPath),
                id,
            )) ?? null
        );
    });

    rpc.respond('createFolder', (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        return target.createFolder(rawPath);
    });

    rpc.respond('renamePath', (params) => {
        const { oldPath, newPath } = RpcRenamePathParamSchema.parse(params);
        return target.renamePath(oldPath, newPath);
    });

    rpc.respond('deletePath', async (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        await target.deletePath(rawPath);
        return { ok: true };
    });

    rpc.respond('controlCommit', (params) => {
        const intent = RpcControlCommitSchema.parse(params);
        return target.commitControlIntent(intent, peerId);
    });

    rpc.respond('playbackRun', (params) => {
        const { bufferPath, play, trigger, tempoMeta } =
            RpcPlaybackRunParamSchema.parse(params);
        return target.requestPlaybackRun(
            bufferPath,
            trigger as QueuedTrigger,
            tempoMeta,
            play,
            peerId,
        );
    });

    rpc.respond('playbackStop', () => target.requestPlaybackStop(peerId));

    rpc.respond('cancelAssetSync', () => ({ ok: target.cancelAssetSync() }));

    rpc.respond('claimSlot', (params) => {
        const { bufferPath, mode, slotId, takeover } =
            RpcClaimSlotParamSchema.parse(params);
        return target.claimSlot(
            bufferPath,
            slotId,
            mode,
            takeover ?? true,
            peerId,
        );
    });

    rpc.respond('releaseSlot', (params) => {
        const { bufferPath, slotId } = RpcReleaseSlotParamSchema.parse(params);
        return { ok: target.releaseSlot(bufferPath, slotId, peerId) };
    });

    respondSongControl(guest, (control) => target.songControl(control));

    rpc.respond('waitManifest', async () => {
        const manifest = await target.waitAssetManifest();
        // Send over the compressed+chunked control channel ahead of the RPC
        // reply so large workspaces never hit the RPC message size limit.
        guest.channels.sendControl({ manifest, type: 'manifest' });
        return { ready: true };
    });
}

export function handleGuestControlMessage(
    target: HostRpcTarget,
    peerId: string,
    msg: ControlMessage,
): void {
    const guest = target.peerRegistry.guests.get(peerId);
    if (!guest) {
        return;
    }
    switch (msg.type) {
        case 'ping':
            guest.channels.sendControl({
                id: msg.id,
                t0: msg.t0,
                t1: Date.now(),
                type: 'pong',
            });
            break;
        case 'renamePeer':
            target.peerRegistry.renameGuest(peerId, msg.name);
            break;
        case 'controlApply': {
            const sanitized = sanitizeControlApplyEvent(msg.event);
            if (!sanitized) {
                break;
            }
            target.onControlApply(sanitized, peerId);
            break;
        }
        case 'controlLock': {
            target.setControlLock(
                msg.bufferPath,
                msg.controlId,
                msg.action === 'acquire',
                peerId,
            );
            break;
        }
        case 'cursor': {
            const sanitized = sanitizeCursor(msg.cursor);
            target.peerRegistry.updatePeerActiveFile(
                peerId,
                sanitized?.filePath,
            );
            target.onCursor(peerId, sanitized);
            target.peerRegistry.broadcastControlBestEffort(
                { cursor: sanitized, peerId, type: 'cursor' },
                peerId,
            );
            break;
        }
        case 'assetReq':
            void target.peerRegistry.streamAssetToGuest(
                guest,
                msg.reqId,
                msg.sha256,
            );
            break;
        case 'assetCancel': {
            const ac = guest.activeAssetStreams.get(msg.reqId);
            if (ac) {
                ac.abort();
                guest.activeAssetStreams.delete(msg.reqId);
            }
            break;
        }
        case 'assetSyncProgress':
            target.onAssetSyncProgress(peerId, msg);
            break;
        default:
            break;
    }
}
