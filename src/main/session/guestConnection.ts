import type { Duplex } from 'node:stream';
import type Hyperswarm from 'hyperswarm';
import type { GuestWelcomeWaiter } from './guestControlHandler';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    attachSessionChannels,
    type AssetChunkMessage,
    type SessionChannels,
} from './protocol';
import { peerKeyOf } from './peerKey';
import type { ControlMessage } from './protocolSchemas';
import { topicFromRoomCode } from './roomCode';
import type { WorkspaceDocStore } from './workspaceDoc';

const CONNECT_TIMEOUT_MS = 25_000;
/**
 * The further wait once the host is found but not reached, which leaves the
 * user time to answer the macOS local network prompt.
 */
const REACH_HOST_TIMEOUT_MS = 35_000;
const RETRY_INTERVAL_MS = 5_000;
/** How long a host has to let back in a guest whose connection was lost. */
const REJOIN_TIMEOUT_MS = 30_000;
const APPROVAL_WAIT_TIMEOUT_MS = 65_000;
const LOCAL_NETWORK_HINT =
    process.platform === 'darwin'
        ? ' Also check that Shoreline is on in System Settings > Privacy & Security > Local Network, on both computers.'
        : '';

export interface GuestConnectionHooks {
    readonly roomCode: string;
    readonly guestKey: string;
    readonly docs: WorkspaceDocStore;
    createSwarm: () => Hyperswarm;
    getDisplayName: () => string;
    isAwaitingApproval: () => boolean;
    isDisposed: () => boolean;
    isConnected: () => boolean;
    markHelloSent: () => void;
    onControl: (msg: ControlMessage) => void;
    onAssetChunk: (msg: AssetChunkMessage) => void;
    /** The host this guest is on its way back to, or null when it is not. */
    rejoins: () => string | null;
    /** Runs when the connection to the host is lost. */
    onLost: () => void;
}

/**
 * Owns the Guest's Hyperswarm client swarm, Host protomux channels, and
 * connect / approval-wait handshake lifecycle. Once it is in, it looks for the
 * host again whenever the connection is lost, until it is disposed.
 */
export class GuestConnection {
    private swarm: Hyperswarm | null = null;
    private retryTimer: ReturnType<typeof setInterval> | null = null;
    /** The key of the host that let this guest in. */
    private hostKey: string | null = null;
    channels: SessionChannels | null = null;
    welcomeWaiter: GuestWelcomeWaiter | null = null;

    constructor(private readonly hooks: GuestConnectionHooks) {}

    async connect(): Promise<void> {
        const topic = topicFromRoomCode(this.hooks.roomCode);
        const swarm = this.hooks.createSwarm();
        this.swarm = swarm;

        const connectedPromise = new Promise<void>((resolve, reject) => {
            const fail = (message: string) => {
                this.welcomeWaiter = null;
                reject(new Error(message));
            };
            let timer = setTimeout(() => {
                if (swarm.peers.size === 0) {
                    fail(
                        `Timed out connecting to session "${this.hooks.roomCode}". Check the room code, and that the host is online and runs the same version of Shoreline.`,
                    );
                    return;
                }
                timer = setTimeout(() => {
                    fail(
                        `Found session "${this.hooks.roomCode}" but could not reach its host. Check that the host is online.${LOCAL_NETWORK_HINT}`,
                    );
                }, REACH_HOST_TIMEOUT_MS);
            }, CONNECT_TIMEOUT_MS);
            this.welcomeWaiter = {
                extendForApproval: () => {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        fail(
                            'Timed out waiting for the host to approve your join request.',
                        );
                    }, APPROVAL_WAIT_TIMEOUT_MS);
                },
                reject: (err) => {
                    clearTimeout(timer);
                    reject(err);
                },
                resolve: () => {
                    clearTimeout(timer);
                    resolve();
                },
            };
        });

        swarm.on('connection', (socket: Duplex) => {
            if (this.hooks.isDisposed() || this.channels || socket.destroyed) {
                socket.destroy();
                return;
            }
            // Anyone with the room code can say that they are the host. One who
            // is not would get this guest's way past the lobby.
            if (
                this.hooks.rejoins() !== null &&
                (this.hostKey === null || peerKeyOf(socket) !== this.hostKey)
            ) {
                socket.destroy();
                return;
            }
            this.attachSocket(socket);
        });

        const discovery = swarm.join(topic, { client: true, server: false });
        void swarm.flush().catch(() => {});

        // Finding the host again makes the swarm try it again at once. Its own
        // retries grow far apart and stop after the fourth.
        this.retryTimer = setInterval(() => {
            if (!this.channels && !this.hooks.isDisposed()) {
                void discovery.refresh().catch(() => {});
            }
        }, RETRY_INTERVAL_MS);
        try {
            await connectedPromise;
        } catch (err) {
            this.stopRetrying();
            throw err;
        }
    }

    private stopRetrying(): void {
        if (this.retryTimer) {
            clearInterval(this.retryTimer);
            this.retryTimer = null;
        }
    }

    private attachSocket(socket: Duplex): void {
        let channels: SessionChannels;
        try {
            channels = attachSessionChannels(socket, {
                acceptsLargeControl: () => true,
                onAssetChunk: (msg) => {
                    this.hooks.onAssetChunk(msg);
                },
                onClose: (err) => {
                    if (this.channels?.socket !== socket) {
                        return;
                    }
                    this.channels = null;
                    if (this.welcomeWaiter) {
                        if (!this.hooks.isAwaitingApproval()) {
                            // Transient drop or stale DHT peer before the live
                            // host acknowledged `hello`: keep waiting for
                            // another peer until the connect times out.
                            console.warn(
                                '[session] peer socket closed before approval; waiting for host:',
                                err?.message ?? 'EOF',
                            );
                            return;
                        }
                        const w = this.welcomeWaiter;
                        this.welcomeWaiter = null;
                        const detail = err?.message ? ` (${err.message})` : '';
                        w.reject(
                            new Error(
                                `Host closed connection during handshake${detail}`,
                            ),
                        );
                        return;
                    }
                    if (this.hooks.isConnected() && !this.hooks.isDisposed()) {
                        this.hooks.onLost();
                    }
                },
                onControl: (msg) => {
                    if (this.channels?.socket !== socket) {
                        return;
                    }
                    if (msg.type === 'welcome') {
                        this.hostKey = peerKeyOf(socket);
                    }
                    this.hooks.onControl(msg);
                },
                onYjs: (msg) => {
                    let normalized: string;
                    try {
                        normalized = normalizeRelativePath(msg.filePath);
                    } catch {
                        return;
                    }
                    if (!this.hooks.docs.has(normalized)) {
                        return;
                    }
                    const result = this.hooks.docs.handleSyncMessage(
                        normalized,
                        msg.payload,
                    );
                    if (result?.reply && this.channels) {
                        this.channels.sendYjs({
                            filePath: normalized,
                            payload: result.reply,
                        });
                    }
                },
            });
        } catch {
            socket.destroy();
            return;
        }
        this.channels = channels;
        this.hooks.markHelloSent();
        const rejoins = this.hooks.rejoins();
        if (rejoins !== null) {
            setTimeout(() => {
                if (this.channels === channels && this.hooks.rejoins()) {
                    socket.destroy();
                }
            }, REJOIN_TIMEOUT_MS).unref();
        }
        channels.sendControl({
            guestKey: this.hooks.guestKey,
            name: this.hooks.getDisplayName(),
            ...(rejoins === null ? {} : { rejoins }),
            t0: Date.now(),
            type: 'hello',
        });
    }

    async dispose(): Promise<void> {
        this.stopRetrying();
        if (this.welcomeWaiter) {
            const w = this.welcomeWaiter;
            this.welcomeWaiter = null;
            w.reject(new Error('Session cancelled'));
        }

        if (this.channels) {
            const ch = this.channels;
            this.channels = null;
            ch.socket.destroy();
        }

        const oldSwarm = this.swarm;
        this.swarm = null;
        if (oldSwarm) {
            await oldSwarm.destroy().catch(() => {});
        }
    }
}
