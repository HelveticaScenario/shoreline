import { randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { PendingJoinRequest } from '../../shared/sessionTypes';
import { sanitizeDisplayName } from './clockSync';
import type { SessionChannels } from './protocol';

const APPROVAL_TIMEOUT_MS = 60_000;
const MAX_PENDING_JOIN_REQUESTS = 16;

export interface PendingJoinEntry {
    request: PendingJoinRequest;
    channels: SessionChannels;
    helloT0: number;
    guestKey: string;
    timer: ReturnType<typeof setTimeout>;
    onAdmitted: (peerId: string) => void;
}

/**
 * Host admission gate holding incoming guest connections until the host
 * explicitly approves or denies them (or they time out / disconnect).
 */
export class HostJoinGate {
    private readonly pending = new Map<string, PendingJoinEntry>();

    constructor(private readonly emitState: () => void) {}

    getRequests(): PendingJoinRequest[] {
        return [...this.pending.values()].map((p) => ({ ...p.request }));
    }

    /** Enqueue a new guest `hello`; returns the requestId, or `null` if rejected due to cap. */
    enqueue(
        channels: SessionChannels,
        rawName: string,
        helloT0: number,
        guestKey: string,
        hostName: string,
        onAdmitted: (peerId: string) => void,
    ): string | null {
        if (this.pending.size >= MAX_PENDING_JOIN_REQUESTS) {
            channels.sendControl({
                reason: 'Host has too many pending join requests.',
                type: 'joinDenied',
            });
            channels.socket.end();
            setTimeout(() => {
                if (!channels.socket.destroyed) {
                    channels.socket.destroy();
                }
            }, 500);
            return null;
        }
        const reqId = randomUUID();
        const name = sanitizeDisplayName(rawName, 'Guest');
        const timer = setTimeout(() => {
            this.deny(
                reqId,
                'Join request timed out waiting for host approval.',
            );
        }, APPROVAL_TIMEOUT_MS);
        this.pending.set(reqId, {
            channels,
            guestKey,
            helloT0,
            onAdmitted,
            request: {
                id: reqId,
                name,
                requestedAt: Date.now(),
            },
            timer,
        });
        channels.sendControl({
            hostName,
            type: 'awaitingApproval',
        });
        this.emitState();
        return reqId;
    }

    /** Pop a live pending entry for admission, or `null` if missing / socket closed. */
    takeForApproval(requestId: string): PendingJoinEntry | null {
        const entry = this.pending.get(requestId);
        if (!entry) {
            return null;
        }
        this.pending.delete(requestId);
        clearTimeout(entry.timer);
        if (
            entry.channels.socket.destroyed ||
            !entry.channels.socket.writable ||
            entry.channels.controlChannel.closed ||
            entry.channels.rpc.closed
        ) {
            this.emitState();
            return null;
        }
        return entry;
    }

    deny(
        requestId: string,
        reason = 'The host declined your request to join.',
    ): boolean {
        const entry = this.pending.get(requestId);
        if (!entry) {
            return false;
        }
        this.pending.delete(requestId);
        clearTimeout(entry.timer);
        entry.channels.sendControl({ reason, type: 'joinDenied' });
        if (!entry.channels.socket.destroyed) {
            entry.channels.socket.end();
        }
        setTimeout(() => {
            if (!entry.channels.socket.destroyed) {
                entry.channels.socket.destroy();
            }
        }, 500);
        this.emitState();
        return true;
    }

    removeClosed(requestId: string): void {
        const entry = this.pending.get(requestId);
        if (!entry) {
            return;
        }
        clearTimeout(entry.timer);
        this.pending.delete(requestId);
        this.emitState();
    }

    /** Deny all pending joiners on Host shutdown; returns sockets that were gracefully ended. */
    closeAllForShutdown(): Duplex[] {
        const endingSockets: Duplex[] = [];
        for (const entry of this.pending.values()) {
            clearTimeout(entry.timer);
            entry.channels.sendControl({
                reason: 'Host ended the session',
                type: 'joinDenied',
            });
            if (!entry.channels.socket.destroyed) {
                entry.channels.socket.end();
                endingSockets.push(entry.channels.socket);
            }
        }
        this.pending.clear();
        return endingSockets;
    }
}

export async function flushAndDestroySockets(
    endingSockets: readonly Duplex[],
): Promise<void> {
    if (endingSockets.length === 0) {
        return;
    }
    await new Promise((r) => setTimeout(r, 30));
    for (const sock of endingSockets) {
        if (!sock.destroyed) {
            sock.destroy();
        }
    }
}
