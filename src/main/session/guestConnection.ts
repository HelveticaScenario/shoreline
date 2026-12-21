import type { Duplex } from 'node:stream';
import type Hyperswarm from 'hyperswarm';
import type { GuestWelcomeWaiter } from './guestControlHandler';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    attachSessionChannels,
    type AssetChunkMessage,
    type SessionChannels,
} from './protocol';
import type { ControlMessage } from './protocolSchemas';
import { topicFromRoomCode } from './roomCode';
import type { WorkspaceDocStore } from './workspaceDoc';

const CONNECT_TIMEOUT_MS = 25_000;
const APPROVAL_WAIT_TIMEOUT_MS = 65_000;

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
    onDisconnect: (reason: string) => void;
}

/**
 * Owns the Guest's Hyperswarm client swarm, Host protomux channels, and
 * connect / approval-wait handshake lifecycle.
 */
export class GuestConnection {
    private swarm: Hyperswarm | null = null;
    channels: SessionChannels | null = null;
    welcomeWaiter: GuestWelcomeWaiter | null = null;

    constructor(private readonly hooks: GuestConnectionHooks) {}

    async connect(): Promise<void> {
        const topic = topicFromRoomCode(this.hooks.roomCode);
        const swarm = this.hooks.createSwarm();
        this.swarm = swarm;

        const connectedPromise = new Promise<void>((resolve, reject) => {
            let timer = setTimeout(() => {
                this.welcomeWaiter = null;
                reject(
                    new Error(
                        `Timed out connecting to session "${this.hooks.roomCode}". Check the room code, and that the host is online and runs the same version of Shoreline.`,
                    ),
                );
            }, CONNECT_TIMEOUT_MS);
            this.welcomeWaiter = {
                extendForApproval: () => {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        this.welcomeWaiter = null;
                        reject(
                            new Error(
                                'Timed out waiting for the host to approve your join request.',
                            ),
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
            this.attachSocket(socket);
        });

        swarm.join(topic, { client: true, server: false });
        void swarm.flush().catch(() => {});

        await connectedPromise;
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
                            // another peer until `CONNECT_TIMEOUT_MS`.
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
                        this.hooks.onDisconnect('Host disconnected');
                    }
                },
                onControl: (msg) => {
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
        channels.sendControl({
            guestKey: this.hooks.guestKey,
            name: this.hooks.getDisplayName(),
            t0: Date.now(),
            type: 'hello',
        });
    }

    async dispose(): Promise<void> {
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
