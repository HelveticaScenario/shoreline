import { controlLockIdForApplyEvent } from '../../shared/controlLockIds';
import {
    controlApplyEventToIntent,
    isLiveControlApplyEvent,
    type LiveControlAnchor,
} from '../../shared/liveControlSlotSync';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';
import type { HostHeldGates } from './hostHeldGates';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostControlApplyDeps {
    bridge: SessionHostBridge;
    docs: WorkspaceDocStore;
    heldGates: HostHeldGates;
    playback: HostPlaybackController;
    peerRegistry: HostPeerRegistry;
    slotClaims: HostSlotClaims;
}

/** Where an `eq`/`keyframes` intent's call sits in its live buffer. */
export function liveAnchorFor(
    docs: WorkspaceDocStore,
    intent: SemanticControlIntent,
): LiveControlAnchor | undefined {
    if (intent.kind !== 'eq' && intent.kind !== 'keyframes') {
        return undefined;
    }
    const source = docs.getContent(intent.bufferPath);
    const offset =
        (intent.anchorRelPos
            ? docs.resolveRelativePosition(
                  intent.bufferPath,
                  intent.anchorRelPos,
              )
            : null) ?? intent.anchorOffset;
    return source !== null && offset !== undefined
        ? { offset, source }
        : undefined;
}

/**
 * Applies a control event from `senderId` on the host: drops it when another
 * peer's lock blocks it, folds a settled edit into the playing buffer's
 * committed sources, and relays it to the renderer and the other peers. Live
 * (in-gesture) events go best-effort. Momentary buttons held down are noted,
 * so a peer that leaves lets go of them.
 */
export function applyHostControlEvent(
    deps: HostControlApplyDeps,
    event: SessionControlApplyEvent,
    senderId: string,
): void {
    const isLive = isLiveControlApplyEvent(event);
    const lockId = controlLockIdForApplyEvent(event);
    if (lockId) {
        if (
            deps.slotClaims.isControlBlocked(event.bufferPath, lockId, senderId)
        ) {
            return;
        }
        if (isLive) {
            deps.slotClaims.setControlLock(
                event.bufferPath,
                lockId,
                true,
                senderId,
            );
        }
    }
    deps.heldGates.note(event, senderId);
    if (!isLive && deps.playback.isPlayingBuffer(event.bufferPath)) {
        const intent = controlApplyEventToIntent(event);
        if (
            intent &&
            deps.playback.applyLiveControlToCommitted(
                event.bufferPath,
                intent,
                {
                    liveAnchor: liveAnchorFor(deps.docs, intent),
                    style: deps.bridge.getCodeStyle(),
                },
            )
        ) {
            if (deps.slotClaims.syncCommitted(event.bufferPath)) {
                deps.slotClaims.broadcastClaims();
            }
        }
    }
    const isHostSender = senderId === deps.peerRegistry.selfId;
    if (!isHostSender) {
        deps.bridge.onControlApply?.(event, senderId);
    }
    const excludePeerId = isHostSender ? undefined : senderId;
    if (isLive) {
        deps.peerRegistry.broadcastControlBestEffort(
            { event, type: 'controlApply' },
            excludePeerId,
        );
    } else {
        deps.peerRegistry.broadcastControl(
            { event, type: 'controlApply' },
            excludePeerId,
        );
    }
}
