import { controlKey, extractControls } from '@shoreline/lang';
import { controlLockIdForApplyEvent } from '../../shared/controlLockIds';
import {
    controlApplyEventToIntent,
    isLiveControlApplyEvent,
    type LiveControlAnchor,
} from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../shared/sessionTypes';
import type { DocTextMutation } from './docTextMutation';
import type { HostHeldGates } from './hostHeldGates';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostControlDeps {
    bridge: SessionHostBridge;
    docs: WorkspaceDocStore;
    heldGates: HostHeldGates;
    playback: HostPlaybackController;
    peerRegistry: HostPeerRegistry;
    slotClaims: HostSlotClaims;
}

/** Where an `eq`/`keyframes` intent's call sits in its live buffer. */
function liveAnchorFor(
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
 * Writes a control that settled in what plays of its buffer and in the runs of
 * it on their way, whichever of them there are.
 */
export function playControl(
    { bridge, docs, playback, slotClaims }: HostControlDeps,
    intent: SemanticControlIntent,
    fromTrackOverride?: boolean,
): void {
    const { bufferPath } = intent;
    const isHeard = playback.applyLiveControl(bufferPath, intent, {
        fromTrackOverride,
        liveAnchor: liveAnchorFor(docs, intent),
        style: bridge.getCodeStyle(),
    });
    if (isHeard && slotClaims.syncPlaying(bufferPath)) {
        slotClaims.broadcastClaims();
    }
}

/**
 * Writes the sliders that a control's edit moved, and that do not play yet, in
 * the runs of their buffer on their way, as only the text says that those
 * moved. One that plays moves by an event, and its text alone changes when that
 * is undone, which plays with the next update of whoever undid it.
 */
export function moveSlidersInRuns(
    playback: HostPlaybackController,
    { afterText, beforeText, filePath, kind }: DocTextMutation,
): void {
    if (kind !== 'control' || !playback.isComing(filePath)) {
        return;
    }
    const slidersOf = (source: string) =>
        extractControls(source).sliders.flatMap((slider) =>
            'incomplete' in slider ? [] : [slider],
        );
    const byKey = (source: string) =>
        new Map(
            slidersOf(source).map((slider) => [controlKey(slider), slider]),
        );
    const before = byKey(beforeText);
    const playing = byKey(playback.playingSource(filePath) ?? '');
    for (const slider of slidersOf(afterText)) {
        const { group, label, value } = slider;
        const key = controlKey(slider);
        const was = before.get(key);
        if (was && was.value !== value && !playing.has(key)) {
            playback.applyToComing(filePath, {
                bufferPath: filePath,
                group,
                kind: 'slider',
                label,
                value,
            });
        }
    }
}

/**
 * Applies a control event from `senderId` on the host: drops it when another
 * peer's lock blocks it, writes a settled one in what plays, and relays it to
 * the renderer and the other peers. Live (in-gesture) events go best-effort.
 * Momentary buttons held down are noted, so a peer that leaves lets go of them.
 */
export function applyHostControlEvent(
    deps: HostControlDeps,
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
    const intent = isLive ? null : controlApplyEventToIntent(event);
    if (intent) {
        playControl(deps, { ...intent, bufferPath: event.bufferPath });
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
