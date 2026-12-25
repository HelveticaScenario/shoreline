import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    PendingJoinRequest,
    RemoteCursorState,
    SessionClockState,
    SessionControlLocks,
    SessionCursorEvent,
    SessionPeer,
    SessionPlaybackCommand,
    SessionSlotClaims,
} from '../../shared/sessionTypes';
import { sanitizeDisplayName } from './clockSync';
import type { HostAssetStore } from './hostAssetStore';
import { flushAndDestroySockets, HostJoinGate } from './hostJoinGate';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    attachSessionChannels,
    type SessionChannels,
    type YjsWireMessage,
} from './protocol';
import type { ControlMessage } from './protocolSchemas';
import { PEER_PALETTE } from '../../shared/palette';

const PEER_COLORS = PEER_PALETTE;

const HELLO_TIMEOUT_MS = 10_000;

export interface ConnectedGuest {
    channels: SessionChannels;
    peer: SessionPeer;
    openFiles: Set<string>;
    activeAssetStreams: Map<string, AbortController>;
}

export interface HostPeerCallbacks {
    isDisposed: () => boolean;
    getWelcomeState: () => {
        activeEditor: string | null;
        claims: SessionSlotClaims;
        clock: SessionClockState;
        controlLocks: SessionControlLocks;
        fileTree: FileTreeEntry[];
        lastPlayback: SessionPlaybackCommand | null;
        openEditors: string[];
        openEditorsRev: number;
    };
    onGuestAdmitted: (peerId: string, guest: ConnectedGuest) => void;
    onGuestControl: (peerId: string, msg: ControlMessage) => void;
    onGuestYjs: (
        peerId: string,
        guest: ConnectedGuest,
        msg: YjsWireMessage,
    ) => void;
    onPeerDisconnected: (peerId: string) => void;
    onCursor: (event: SessionCursorEvent) => void;
    emitState: () => void;
}

/**
 * Manages Host peer roster, socket lifecycle, broadcasts, and per-guest streams.
 */
export class HostPeerRegistry {
    readonly selfId: string = randomUUID();
    selfName: string;
    readonly guests = new Map<string, ConnectedGuest>();
    private readonly joinGate: HostJoinGate;
    private readonly pendingSockets = new Set<Duplex>();
    private peers: SessionPeer[];
    /** Where each peer's cursor is, by peer id, for whoever joins. */
    private readonly cursors = new Map<string, RemoteCursorState>();
    private colorCounter = 1;
    /** Every guest admitted so far, by guest key, so a rejoin restores its id and color. */
    private readonly identities = new Map<
        string,
        { id: string; color: string }
    >();

    constructor(
        initialName: string,
        private readonly assetStore: HostAssetStore,
        private readonly callbacks: HostPeerCallbacks,
    ) {
        this.selfName = sanitizeDisplayName(initialName, 'Host');
        this.joinGate = new HostJoinGate(callbacks.emitState);
        this.peers = [
            {
                color: PEER_COLORS[0],
                id: this.selfId,
                name: this.selfName,
                role: 'host',
            },
        ];
    }

    getPeersSnapshot(): SessionPeer[] {
        return this.peers.map((p) => ({ ...p }));
    }

    getPendingJoinRequests(): PendingJoinRequest[] {
        return this.joinGate.getRequests();
    }

    renameHost(rawName: string): boolean {
        const clean = sanitizeDisplayName(rawName, '');
        if (!clean || clean === this.selfName) {
            return false;
        }
        this.selfName = clean;
        this.peers = this.peers.map((p) =>
            p.id === this.selfId ? { ...p, name: clean } : p,
        );
        this.broadcastPeers();
        this.callbacks.emitState();
        return true;
    }

    renameGuest(peerId: string, rawName: string): void {
        const guest = this.guests.get(peerId);
        if (!guest) {
            return;
        }
        const clean = sanitizeDisplayName(rawName, '');
        if (!clean || clean === guest.peer.name) {
            return;
        }
        guest.peer = { ...guest.peer, name: clean };
        this.peers = this.peers.map((p) =>
            p.id === peerId ? { ...p, name: clean } : p,
        );
        this.broadcastPeers();
        this.callbacks.emitState();
    }

    /** Keep `peerId`'s cursor, or that they have none, and tell everyone else. */
    setCursor(peerId: string, cursor: RemoteCursorState | null): void {
        if (cursor) {
            this.cursors.set(peerId, cursor);
        } else {
            this.cursors.delete(peerId);
        }
        this.updatePeerActiveFile(peerId, cursor?.filePath);
        this.callbacks.onCursor({ cursor, peerId });
        this.broadcastControl({ cursor, peerId, type: 'cursor' }, peerId);
    }

    /** Drop the cursors in a file, or under a folder, that no tab shows any more. */
    dropCursorsIn(normalized: string): void {
        for (const [peerId, { filePath }] of this.cursors) {
            if (matchesOrUnder(filePath, normalized)) {
                this.setCursor(peerId, null);
            }
        }
    }

    private updatePeerActiveFile(
        peerId: string,
        activeFile: string | undefined,
    ): void {
        const current = this.peers.find((p) => p.id === peerId);
        if (!current || current.activeFile === activeFile) {
            return;
        }
        this.peers = this.peers.map((p) =>
            p.id === peerId ? { ...p, activeFile } : p,
        );
        this.broadcastPeers();
        this.callbacks.emitState();
    }

    remapPaths(oldNorm: string, newNorm: string): void {
        for (const guest of this.guests.values()) {
            const nextOpen = new Set<string>();
            for (const p of guest.openFiles) {
                nextOpen.add(remapPath(p, oldNorm, newNorm));
            }
            guest.openFiles = nextOpen;
        }
        for (const [peerId, cursor] of this.cursors) {
            const filePath = remapPath(cursor.filePath, oldNorm, newNorm);
            if (filePath !== cursor.filePath) {
                this.setCursor(peerId, { ...cursor, filePath });
            }
        }
    }

    deletePaths(normalized: string): void {
        for (const guest of this.guests.values()) {
            for (const p of [...guest.openFiles]) {
                if (matchesOrUnder(p, normalized)) {
                    guest.openFiles.delete(p);
                }
            }
        }
        this.dropCursorsIn(normalized);
    }

    approveJoinRequest(requestId: string): boolean {
        if (this.callbacks.isDisposed()) {
            return false;
        }
        const entry = this.joinGate.takeForApproval(requestId);
        if (!entry) {
            return false;
        }
        let identity = this.identities.get(entry.guestKey);
        if (!identity) {
            identity = {
                color: PEER_COLORS[this.colorCounter++ % PEER_COLORS.length],
                id: randomUUID(),
            };
            this.identities.set(entry.guestKey, identity);
        }
        const { color, id: peerId } = identity;
        // A guest can rejoin before its dropped connection is noticed.
        const stale = this.guests.get(peerId);
        if (stale) {
            this.removeGuest(peerId, stale);
            stale.channels.socket.destroy();
        }
        const peer: SessionPeer = {
            color,
            id: peerId,
            name: entry.request.name,
            role: 'guest',
        };
        const guest: ConnectedGuest = {
            activeAssetStreams: new Map(),
            channels: entry.channels,
            openFiles: new Set(),
            peer,
        };
        this.guests.set(peer.id, guest);
        this.callbacks.onGuestAdmitted(peer.id, guest);
        entry.onAdmitted(peer.id);
        this.peers = [...this.peers, peer];
        const welcome = this.callbacks.getWelcomeState();
        entry.channels.sendControl({
            activeEditor: welcome.activeEditor,
            assignedPeerId: peer.id,
            claims: welcome.claims,
            clock: welcome.clock,
            controlLocks: welcome.controlLocks,
            fileTree: welcome.fileTree,
            hostName: this.selfName,
            lastPlayback: welcome.lastPlayback,
            manifest: this.assetStore.getManifest(),
            manifestReady: this.assetStore.isReady(),
            openEditors: welcome.openEditors,
            openEditorsRev: welcome.openEditorsRev,
            peers: this.peers,
            t0: entry.helloT0,
            t1: Date.now(),
            type: 'welcome',
        });
        for (const [id, cursor] of this.cursors) {
            entry.channels.sendControl({ cursor, peerId: id, type: 'cursor' });
        }
        this.broadcastPeers();
        this.callbacks.emitState();
        return true;
    }

    private removeGuest(peerId: string, guest: ConnectedGuest): void {
        for (const ac of guest.activeAssetStreams.values()) {
            ac.abort();
        }
        guest.activeAssetStreams.clear();
        this.guests.delete(peerId);
        this.peers = this.peers.filter((p) => p.id !== peerId);
        this.callbacks.onPeerDisconnected(peerId);
        this.setCursor(peerId, null);
        this.broadcastPeers();
        this.callbacks.emitState();
    }

    denyJoinRequest(requestId: string, reason?: string): boolean {
        return this.joinGate.deny(requestId, reason);
    }

    handleConnection(socket: Duplex): void {
        if (this.callbacks.isDisposed() || socket.destroyed) {
            socket.destroy();
            return;
        }
        this.pendingSockets.add(socket);
        let peerId: string | null = null;
        let pendingJoinId: string | null = null;
        let denied = false;
        let helloTimer: ReturnType<typeof setTimeout> | null = setTimeout(
            () => {
                if (
                    peerId === null &&
                    pendingJoinId === null &&
                    !socket.destroyed
                ) {
                    console.warn(
                        '[session] host hello timeout; closing unauthenticated peer',
                    );
                    socket.destroy();
                }
            },
            HELLO_TIMEOUT_MS,
        );

        const clearHelloTimer = () => {
            if (helloTimer) {
                clearTimeout(helloTimer);
                helloTimer = null;
            }
        };

        let channels: SessionChannels;
        try {
            channels = attachSessionChannels(socket, {
                // A peer not admitted yet has only `hello` to send.
                acceptsLargeControl: () => peerId !== null,
                onClose: () => {
                    clearHelloTimer();
                    this.pendingSockets.delete(socket);
                    if (pendingJoinId) {
                        this.joinGate.removeClosed(pendingJoinId);
                        pendingJoinId = null;
                    }
                    if (!peerId) {
                        return;
                    }
                    const active = this.guests.get(peerId);
                    if (active && active.channels.socket === socket) {
                        this.removeGuest(peerId, active);
                    }
                },
                onControl: (msg) => {
                    if (this.callbacks.isDisposed()) {
                        return;
                    }
                    if (
                        msg.type === 'hello' &&
                        peerId === null &&
                        pendingJoinId === null &&
                        !denied
                    ) {
                        clearHelloTimer();
                        this.pendingSockets.delete(socket);
                        const reqId = this.joinGate.enqueue(
                            channels,
                            msg.name,
                            msg.t0,
                            msg.guestKey,
                            this.selfName,
                            (admittedPeerId) => {
                                pendingJoinId = null;
                                peerId = admittedPeerId;
                            },
                        );
                        if (reqId === null) {
                            denied = true;
                        } else {
                            pendingJoinId = reqId;
                        }
                    } else if (peerId) {
                        this.callbacks.onGuestControl(peerId, msg);
                    }
                },
                onYjs: (msg) => {
                    if (!peerId || this.callbacks.isDisposed()) {
                        return;
                    }
                    let normalized: string;
                    try {
                        normalized = normalizeRelativePath(msg.filePath);
                    } catch {
                        return;
                    }
                    const guest = this.guests.get(peerId);
                    if (!guest || !guest.openFiles.has(normalized)) {
                        return;
                    }
                    this.callbacks.onGuestYjs(peerId, guest, {
                        filePath: normalized,
                        payload: msg.payload,
                    });
                },
            });
        } catch (err) {
            console.warn(
                '[session] host failed to attach session channels:',
                err,
            );
            clearHelloTimer();
            this.pendingSockets.delete(socket);
            socket.destroy();
        }
    }

    streamAssetToGuest(
        guest: ConnectedGuest,
        reqId: string,
        sha256: string,
    ): Promise<void> {
        return this.assetStore.streamToGuest(
            guest.channels,
            guest.activeAssetStreams,
            reqId,
            sha256,
            this.callbacks.isDisposed,
        );
    }

    async disposeAll(): Promise<void> {
        const endingSockets = this.joinGate.closeAllForShutdown();

        for (const guest of this.guests.values()) {
            for (const ac of guest.activeAssetStreams.values()) {
                ac.abort();
            }
            guest.activeAssetStreams.clear();
            guest.channels.rpc.destroy(new Error('Host ended the session'));
            guest.channels.sendControl({ type: 'hostLeaving' });
            if (!guest.channels.socket.destroyed) {
                guest.channels.socket.end();
                endingSockets.push(guest.channels.socket);
            }
        }

        await flushAndDestroySockets(endingSockets);

        for (const guest of this.guests.values()) {
            guest.channels.socket.destroy();
        }
        this.guests.clear();
        for (const sock of this.pendingSockets) {
            sock.destroy();
        }
        this.pendingSockets.clear();
    }

    broadcastYjsToSubscribers(
        filePath: string,
        payload: Uint8Array,
        excludePeerId?: string,
    ): void {
        for (const [id, guest] of this.guests) {
            if (id !== excludePeerId && guest.openFiles.has(filePath)) {
                guest.channels.sendYjs({ filePath, payload });
            }
        }
    }

    broadcastPeers(): void {
        this.broadcastControl({ peers: this.peers, type: 'peers' });
    }

    broadcastControl(msg: ControlMessage, excludePeerId?: string): void {
        for (const [id, guest] of this.guests) {
            if (id !== excludePeerId) {
                guest.channels.sendControl(msg);
            }
        }
    }

    broadcastControlBestEffort(
        msg: ControlMessage,
        excludePeerId?: string,
    ): void {
        for (const [id, guest] of this.guests) {
            if (id !== excludePeerId) {
                guest.channels.sendControlBestEffort(msg);
            }
        }
    }
}
