import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type {
    PendingJoinRequest,
    SessionClockState,
    SessionControlLocks,
    SessionPeer,
    SessionPlaybackCommand,
    SessionSlotClaims,
} from '../../shared/sessionTypes';
import { sanitizeDisplayName } from './clockSync';
import type { HostAssetStore } from './hostAssetStore';
import { closeOnceHeard, HostJoinGate, refuseGuest } from './hostJoinGate';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    attachSessionChannels,
    type SessionChannels,
    type YjsWireMessage,
} from './protocol';
import { peerKeyOf } from './peerKey';
import type { ControlMessage } from './protocolSchemas';
import { PEER_PALETTE } from '../../shared/palette';

const PEER_COLORS = PEER_PALETTE;

const HELLO_TIMEOUT_MS = 10_000;
const REPLACED =
    'You joined this session from another copy of Shoreline, so this one left it.';

export interface ConnectedGuest {
    channels: SessionChannels;
    peer: SessionPeer;
    openFiles: Set<string>;
    activeAssetStreams: Map<string, AbortController>;
    /** When it last sent anything. */
    lastHeardMs: number;
    /** The hashes of the assets it has reported that it holds. */
    readonly heldAssets: Set<string>;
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
    private colorCounter = 1;
    /**
     * Every guest admitted so far, by guest key, so a rejoin restores its id and
     * color. `connectionKey` is that of the copy of the app let in last.
     */
    private readonly identities = new Map<
        string,
        { id: string; color: string; connectionKey: string | null }
    >();
    /** What each of those guests goes by, or went by when they left, by peer id. */
    private readonly guestNames = new Map<string, string>();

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

    /** The last name of anyone who is or was in the session. */
    nameOf(peerId: string): string {
        return this.guestNames.get(peerId) ?? this.selfName;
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
        this.guestNames.set(peerId, clean);
        this.peers = this.peers.map((p) =>
            p.id === peerId ? { ...p, name: clean } : p,
        );
        this.broadcastPeers();
        this.callbacks.emitState();
    }

    updatePeerActiveFile(peerId: string, activeFile: string | undefined): void {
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
        this.peers = this.peers.map((p) =>
            p.activeFile
                ? {
                      ...p,
                      activeFile: remapPath(p.activeFile, oldNorm, newNorm),
                  }
                : p,
        );
    }

    deletePaths(normalized: string): void {
        for (const guest of this.guests.values()) {
            for (const p of [...guest.openFiles]) {
                if (matchesOrUnder(p, normalized)) {
                    guest.openFiles.delete(p);
                }
            }
        }
        this.peers = this.peers.map((p) =>
            p.activeFile && matchesOrUnder(p.activeFile, normalized)
                ? { ...p, activeFile: undefined }
                : p,
        );
    }

    approveJoinRequest(requestId: string): boolean {
        if (this.callbacks.isDisposed()) {
            return false;
        }
        const entry = this.joinGate.takeForApproval(requestId);
        if (!entry) {
            return false;
        }
        const { channels, guestKey, helloT0, onAdmitted, request } = entry;
        onAdmitted(this.admit(channels, request.name, helloT0, guestKey));
        return true;
    }

    /** Lets a guest in, and returns its id. */
    private admit(
        channels: SessionChannels,
        name: string,
        helloT0: number,
        guestKey: string,
    ): string {
        let identity = this.identities.get(guestKey);
        if (!identity) {
            identity = {
                color: PEER_COLORS[this.colorCounter++ % PEER_COLORS.length],
                connectionKey: null,
                id: randomUUID(),
            };
            this.identities.set(guestKey, identity);
        }
        identity.connectionKey = peerKeyOf(channels.socket);
        const { color, id: peerId } = identity;
        // A guest can rejoin before its dropped connection is noticed. Another
        // copy of the app can also still be on the old one, and has to leave.
        const stale = this.guests.get(peerId);
        if (stale) {
            this.removeGuest(peerId, stale);
            stale.channels.rpc.destroy(new Error(REPLACED));
            refuseGuest(stale.channels, REPLACED);
        }
        const peer: SessionPeer = {
            color,
            id: peerId,
            name,
            role: 'guest',
        };
        const guest: ConnectedGuest = {
            activeAssetStreams: new Map(),
            channels,
            heldAssets: new Set(),
            lastHeardMs: Date.now(),
            openFiles: new Set(),
            peer,
        };
        this.guests.set(peer.id, guest);
        this.guestNames.set(peer.id, peer.name);
        this.callbacks.onGuestAdmitted(peer.id, guest);
        this.peers = [...this.peers, peer];
        const welcome = this.callbacks.getWelcomeState();
        channels.sendControl({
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
            t0: helloT0,
            t1: Date.now(),
            type: 'welcome',
        });
        this.broadcastPeers();
        this.callbacks.emitState();
        return peer.id;
    }

    /**
     * Why a guest that says it was in the session of host `rejoins` cannot come
     * back without the lobby, or null if it can. Its connection proves who it
     * is: a guest key can be repeated by whoever it was sent to.
     */
    private refusalOf(
        rejoins: string,
        guestKey: string,
        socket: Duplex,
    ): string | null {
        const identity = this.identities.get(guestKey);
        if (rejoins !== this.selfId || !identity) {
            return 'That session has ended. Join again to be in the new one.';
        }
        return identity.connectionKey !== null &&
            identity.connectionKey === peerKeyOf(socket)
            ? null
            : REPLACED;
    }

    private removeGuest(peerId: string, guest: ConnectedGuest): void {
        for (const ac of guest.activeAssetStreams.values()) {
            ac.abort();
        }
        guest.activeAssetStreams.clear();
        this.guests.delete(peerId);
        this.peers = this.peers.filter((p) => p.id !== peerId);
        this.callbacks.onPeerDisconnected(peerId);
        this.broadcastControlBestEffort({
            cursor: null,
            peerId,
            type: 'cursor',
        });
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

        /** The guest on this connection, unless a newer one took its place. */
        const currentGuest = (): ConnectedGuest | null => {
            const guest = peerId === null ? null : this.guests.get(peerId);
            return guest?.channels.socket === socket ? guest : null;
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
                    const guest = currentGuest();
                    if (guest) {
                        this.removeGuest(guest.peer.id, guest);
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
                        if (msg.rejoins !== undefined) {
                            // Its text can only be merged into the session it
                            // was in.
                            const refusal = this.refusalOf(
                                msg.rejoins,
                                msg.guestKey,
                                socket,
                            );
                            if (refusal === null) {
                                peerId = this.admit(
                                    channels,
                                    sanitizeDisplayName(msg.name, 'Guest'),
                                    msg.t0,
                                    msg.guestKey,
                                );
                            } else {
                                denied = true;
                                refuseGuest(channels, refusal);
                            }
                            return;
                        }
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
                        return;
                    }
                    const guest = currentGuest();
                    if (guest) {
                        guest.lastHeardMs = Date.now();
                        this.callbacks.onGuestControl(guest.peer.id, msg);
                    }
                },
                onYjs: (msg) => {
                    const guest = currentGuest();
                    if (!guest || this.callbacks.isDisposed()) {
                        return;
                    }
                    let normalized: string;
                    try {
                        normalized = normalizeRelativePath(msg.filePath);
                    } catch {
                        return;
                    }
                    guest.lastHeardMs = Date.now();
                    if (!guest.openFiles.has(normalized)) {
                        return;
                    }
                    this.callbacks.onGuestYjs(guest.peer.id, guest, {
                        filePath: normalized,
                        kind: msg.kind,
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

        await closeOnceHeard(endingSockets);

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
