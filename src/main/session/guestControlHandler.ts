import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    SessionAssetSyncState,
    SessionClockState,
    SessionControlLocks,
    SessionPeer,
    SessionSlotClaims,
    SessionStatus,
} from '../../shared/sessionTypes';
import { sanitizeCursor } from './clockSync';
import type { GuestAssetCache } from './guestAssetCache';
import type { GuestClockSync } from './guestClockSync';
import type {
    GuestFetchRequest,
    GuestPrepareRequest,
} from './guestPrepareAssets';
import type { GuestTransport } from './guestTransport';
import type { HeldGates } from './heldGates';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { sanitizeControlApplyEvent } from './protocolControlSchemas';
import type { ControlMessage } from './protocolSchemas';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface GuestWelcomeWaiter {
    resolve: () => void;
    reject: (err: Error) => void;
    extendForApproval: () => void;
}

export interface GuestMessageContext {
    status: SessionStatus;
    awaitingApproval: boolean;
    /** Whether the connection was lost, and the host has not let it back in. */
    isAway: boolean;
    selfId: string;
    hostName: string | null;
    peers: SessionPeer[];
    claims: SessionSlotClaims;
    controlLocks: SessionControlLocks;
    assetSync: SessionAssetSyncState | null;
    fileTree: FileTreeEntry[];
    openEditors: string[];
    openEditorsRev: number;
    hostActiveEditor: string | null;
    clock: SessionClockState;
    manifestReady: boolean;
    disposed: boolean;
    welcomeWaiter: GuestWelcomeWaiter | null;
    readonly bridge: SessionHostBridge;
    readonly assetCache: GuestAssetCache;
    readonly docs: WorkspaceDocStore;
    readonly clockSync: GuestClockSync;
    /** The momentary buttons that others hold down. */
    readonly heldGates: HeldGates;
    readonly transport: GuestTransport;
    emitState: (treeChanged?: boolean) => void;
    startClockSync: () => void;
    onPrepareAssets: (request: GuestPrepareRequest) => void;
    onFetchAssets: (request: GuestFetchRequest) => void;
    onCancelPrepareAssets: (syncId: string) => void;
    /** Sends the host everything this guest holds of an open file. */
    sendDocState: (filePath: string) => void;
    onDisconnect: (reason: string) => void;
    /** Runs once the host has let this guest back in, to sync its files. */
    onReconnected: () => void;
}

export function handleGuestHostMessage(
    ctx: GuestMessageContext,
    msg: ControlMessage,
): void {
    if (ctx.disposed) {
        return;
    }
    if (
        (ctx.status !== 'connected' || ctx.isAway) &&
        msg.type !== 'awaitingApproval' &&
        msg.type !== 'joinDenied' &&
        msg.type !== 'welcome'
    ) {
        return;
    }
    switch (msg.type) {
        case 'awaitingApproval':
            if (ctx.status !== 'connecting' || ctx.awaitingApproval) {
                break;
            }
            ctx.awaitingApproval = true;
            ctx.hostName = msg.hostName;
            ctx.welcomeWaiter?.extendForApproval();
            ctx.emitState();
            break;
        case 'joinDenied': {
            const reason =
                msg.reason || 'The host declined your request to join.';
            if (ctx.welcomeWaiter) {
                const w = ctx.welcomeWaiter;
                ctx.welcomeWaiter = null;
                w.reject(new Error(reason));
            } else if (!ctx.disposed) {
                ctx.onDisconnect(reason);
            }
            break;
        }
        case 'welcome': {
            const isBack = ctx.isAway;
            if (ctx.status === 'connected' && !isBack) {
                break;
            }
            ctx.isAway = false;
            const wasWaitingApproval = ctx.awaitingApproval;
            ctx.awaitingApproval = false;
            ctx.selfId = msg.assignedPeerId;
            ctx.hostName = msg.hostName;
            ctx.peers = msg.peers;
            ctx.claims = msg.claims;
            ctx.controlLocks = msg.controlLocks;
            ctx.fileTree = msg.fileTree;
            ctx.openEditors = [...msg.openEditors];
            ctx.openEditorsRev = msg.openEditorsRev;
            ctx.hostActiveEditor = msg.activeEditor;
            ctx.clock = msg.clock;
            ctx.manifestReady = msg.manifestReady;
            ctx.assetCache.updateManifest(msg.manifest);
            // When the Host paused for human join approval, `Date.now() - msg.t0`
            // includes the approval wait time and would skew the offset by +(wait/2).
            // Let `startClockSync()`'s immediate ping burst calibrate the clock instead.
            if (!wasWaitingApproval) {
                ctx.clockSync.recordWelcomeSample(msg.t0, msg.t1);
            } else {
                ctx.clockSync.syncReportedOffset();
            }
            ctx.status = 'connected';
            ctx.startClockSync();
            ctx.bridge.onClockConfig(ctx.clockSync.toLocalConfig(ctx.clock));
            ctx.emitState(true);
            if (ctx.welcomeWaiter) {
                const w = ctx.welcomeWaiter;
                ctx.welcomeWaiter = null;
                w.resolve();
            }
            // A guest that is back plays what it had, which the host may have
            // stopped, changed or moved a control of.
            if (
                msg.lastPlayback &&
                (isBack || msg.lastPlayback.kind === 'run')
            ) {
                ctx.bridge.onPlaybackCommand(msg.lastPlayback);
            }
            if (isBack) {
                ctx.onReconnected();
            }
            break;
        }
        case 'peers': {
            ctx.peers = msg.peers;
            const hostPeer = msg.peers.find((p) => p.role === 'host');
            if (hostPeer) {
                ctx.hostName = hostPeer.name;
            }
            ctx.emitState();
            break;
        }
        case 'claims':
            ctx.claims = msg.claims;
            ctx.emitState();
            break;
        case 'controlLocks':
            ctx.controlLocks = msg.controlLocks;
            ctx.emitState();
            break;
        case 'openEditors': {
            if (msg.openEditorsRev <= ctx.openEditorsRev) {
                break;
            }
            ctx.openEditorsRev = msg.openEditorsRev;
            ctx.openEditors = [...msg.openEditors];
            ctx.emitState();
            break;
        }
        case 'tree':
            ctx.fileTree = msg.fileTree;
            ctx.emitState(true);
            break;
        case 'manifest':
            ctx.assetCache.updateManifest(msg.manifest);
            ctx.manifestReady = true;
            break;
        case 'pong': {
            const changed = ctx.clockSync.recordPong(msg.id, msg.t0, msg.t1);
            ctx.bridge.onClockConfig(ctx.clockSync.toLocalConfig(ctx.clock));
            if (changed) {
                ctx.emitState();
            }
            break;
        }
        case 'playback':
            ctx.clock = msg.command.clock;
            ctx.bridge.onClockConfig(ctx.clockSync.toLocalConfig(ctx.clock));
            ctx.bridge.onPlaybackCommand(msg.command);
            break;
        case 'clock':
            ctx.clock = msg.clock;
            ctx.bridge.onClockConfig(ctx.clockSync.toLocalConfig(ctx.clock));
            break;
        case 'controlApply':
            {
                const sanitized = sanitizeControlApplyEvent(msg.event);
                if (sanitized) {
                    ctx.heldGates.note(sanitized, 'host');
                    ctx.bridge.onControlApply?.(sanitized);
                }
            }
            break;
        case 'cursor':
            ctx.bridge.onCursor?.({
                cursor: sanitizeCursor(msg.cursor),
                peerId: msg.peerId,
            });
            break;
        case 'fileSaved':
            try {
                const norm = normalizeRelativePath(msg.filePath);
                ctx.docs.markSaved(norm, msg.content);
                ctx.bridge.onFileSaved(norm, msg.content);
            } catch {
                // Ignore invalid path from peer.
            }
            break;
        case 'historyChanged':
            try {
                ctx.bridge.onHistoryChanged?.(normalizeRelativePath(msg.path));
            } catch {
                // Ignore invalid path from peer.
            }
            break;
        case 'pathRenamed':
            try {
                const oldNorm = normalizeRelativePath(msg.oldPath);
                const newNorm = normalizeRelativePath(msg.newPath);
                // An edit sent under the old path after the host renamed the
                // file is lost there, and the host holds back every later edit
                // until it has that one.
                for (const moved of ctx.docs.rename(oldNorm, newNorm)) {
                    ctx.sendDocState(moved);
                }
                ctx.bridge.onPathRenamed?.({
                    newPath: newNorm,
                    oldPath: oldNorm,
                });
            } catch {
                // Ignore invalid path from peer.
            }
            break;
        case 'fileMoved':
            try {
                const oldPath = ctx.docs.pathOf(msg.id);
                const newPath = normalizeRelativePath(msg.newPath);
                if (oldPath !== null && oldPath !== newPath) {
                    ctx.docs.rename(oldPath, newPath);
                    ctx.bridge.onPathRenamed?.({ newPath, oldPath });
                }
            } catch {
                // Ignore invalid path from peer.
            }
            break;
        case 'pathDeleted':
            try {
                const norm = normalizeRelativePath(msg.path);
                ctx.docs.delete(norm);
                ctx.bridge.onPathDeleted?.({ path: norm });
            } catch {
                // Ignore invalid path from peer.
            }
            break;
        case 'assetEnd':
            ctx.transport.handleAssetEnd(msg.reqId, msg.ok, msg.error);
            break;
        case 'prepareAssets':
            ctx.onPrepareAssets(msg);
            break;
        case 'fetchAssets':
            ctx.onFetchAssets(msg);
            break;
        case 'cancelPrepareAssets':
            ctx.onCancelPrepareAssets(msg.syncId);
            break;
        case 'assetSync':
            ctx.assetSync = msg.state;
            ctx.emitState();
            break;
        case 'notice':
            ctx.bridge.onNotice?.(msg.notice);
            break;
        case 'hostLeaving':
            if (!ctx.disposed) {
                ctx.onDisconnect('Host ended the session');
            }
            break;
        default:
            break;
    }
}
