import { useSyncExternalStore } from 'react';

/**
 * The peer the editor is heading to. A `jump` takes the caret to their cursor
 * once and is then done; a `follow` keeps their cursor in view, and leaves the
 * caret alone, until something releases it.
 */
export interface PeerTarget {
    peerId: string;
    mode: 'jump' | 'follow';
}

let target: PeerTarget | null = null;
const listeners = new Set<() => void>();

function setTarget(next: PeerTarget | null): void {
    if (target === next) {
        return;
    }
    target = next;
    for (const listener of [...listeners]) {
        listener();
    }
}

export function subscribePeerTarget(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getPeerTarget(): PeerTarget | null {
    return target;
}

/** The peer being followed; null while a jump is on its way. */
export function getFollowedPeerId(): string | null {
    return target?.mode === 'follow' ? target.peerId : null;
}

export function jumpToPeer(peerId: string): void {
    setTarget({ mode: 'jump', peerId });
}

export function followPeer(peerId: string): void {
    setTarget({ mode: 'follow', peerId });
}

/** End the follow, or the jump still on its way, leaving the editor to its user. */
export function releasePeer(): void {
    setTarget(null);
}

export function useFollowedPeerId(): string | null {
    return useSyncExternalStore(subscribePeerTarget, getFollowedPeerId);
}
