import type { QueuedTrigger } from '@modular/core';
import type {
    AssetManifestEntry,
    ControlCommitResult,
    RemoteCursorState,
    SemanticControlIntent,
    SessionControlApplyEvent,
    SessionNeededEdit,
    SessionPlaybackCommand,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import type { HistoryMarker } from '../history/historyAccess';
import { sanitizeCursor } from './clockSync';
import type { AssetProgressUpdate } from './hostAssetBarrier';
import type { ConnectedGuest, HostPeerRegistry } from './hostPeers';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { YjsWireMessage } from './protocol';
import {
    RpcControlCommitSchema,
    sanitizeControlApplyEvent,
} from './protocolControlSchemas';
import {
    RpcCreateUntitledParamSchema,
    RpcHistorySourceParamSchema,
    RpcHistoryStarParamSchema,
    RpcHistoryTagParamSchema,
    RpcPathParamSchema,
    RpcPlaybackRunParamSchema,
    RpcPromoteUntitledParamSchema,
    RpcRenamePathParamSchema,
    RpcReopenFileParamSchema,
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
    const result = docs.handleSyncMessage(
        msg.filePath,
        msg.payload,
        peerId,
        msg.kind,
    );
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
    saveFile: (relativePath: string) => Promise<{ savedContent: string }>;
    writeFileContent: (
        relativePath: string,
        content: string,
        senderId: string,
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
        senderId: string,
    ) => Promise<{ path: string; savedContent: string }>;
    /** The host's patch histories, by workspace-relative path; none when it records none. */
    readonly history: HistoryMarker | undefined;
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
        accepted: readonly SessionNeededEdit[],
        senderId: string,
    ) => Promise<SessionPlaybackRunResult>;
    requestPlaybackStop: (senderId: string) => SessionPlaybackCommand;
    cancelAssetSync: () => boolean;
    cancelQueuedUpdate: (senderId: string) => boolean;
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
    // Renaming a guest replaces its `peer`.
    const guestName = () => guest.peer.name;

    /** Syncs a loaded file with the guest, both ways, from now on. */
    const share = (normalized: string) => {
        guest.openFiles.add(normalized);
        const step2 = target.docs.encodeSyncStep2(normalized);
        const step1 = target.docs.encodeSyncStep1(normalized);
        if (step2) {
            guest.channels.sendYjs({ filePath: normalized, payload: step2 });
        }
        if (step1) {
            guest.channels.sendYjs({ filePath: normalized, payload: step1 });
        }
    };

    rpc.respond('openFile', async (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        const normalized = normalizeRelativePath(rawPath);
        const { savedContent } = await target.loadFile(normalized);
        share(normalized);
        return { id: target.docs.getId(normalized), savedContent };
    });

    // A guest back from a lost connection merges its text with the host's
    // document `id`, wherever that is by now. Merged with another document, the
    // text would be there twice, so one that is gone is not shared.
    rpc.respond('reopenFile', async (params) => {
        const { id, path } = RpcReopenFileParamSchema.parse(params);
        const current = target.docs.pathOf(id);
        if (current === null) {
            return { savedContent: null };
        }
        const { savedContent } = await target.loadFile(current);
        if (current !== path) {
            guest.channels.sendControl({
                id,
                newPath: current,
                type: 'fileMoved',
            });
        }
        share(current);
        return { savedContent };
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
            id: target.docs.getId(res.path),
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
        return { ...res, id: target.docs.getId(res.path) };
    });

    rpc.respond('saveFile', (params) => {
        const { path: rawPath } = RpcPathParamSchema.parse(params);
        return target.saveFile(rawPath);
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
        return { ...res, id: target.docs.getId(normalized) };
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

    rpc.respond('historyTag', async (params) => {
        const { edit, path: rawPath } = RpcHistoryTagParamSchema.parse(params);
        await target.history?.tag(
            normalizeRelativePath(rawPath),
            edit,
            guestName(),
        );
        return { ok: true };
    });

    rpc.respond('historyStar', async (params) => {
        const { bufferText, path: rawPath } =
            RpcHistoryStarParamSchema.parse(params);
        return (
            (await target.history?.star(
                normalizeRelativePath(rawPath),
                bufferText,
                guestName(),
            )) ?? { star: 'none', unplayed: false }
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
        const { accepted, bufferPath, trigger } =
            RpcPlaybackRunParamSchema.parse(params);
        return target.requestPlaybackRun(
            bufferPath,
            trigger as QueuedTrigger,
            accepted,
            peerId,
        );
    });

    rpc.respond('playbackStop', () => target.requestPlaybackStop(peerId));

    rpc.respond('cancelQueuedUpdate', () => ({
        ok: target.cancelQueuedUpdate(peerId),
    }));

    rpc.respond('cancelAssetSync', () => ({ ok: target.cancelAssetSync() }));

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
