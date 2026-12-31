import { isDeepStrictEqual } from 'node:util';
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
    TempoControl,
} from '../../shared/sessionTypes';
import type { DocTextMutation } from './docTextMutation';
import type { HeldGates } from './heldGates';
import type { HostPeerRegistry } from './hostPeers';
import type { HostPlaybackController } from './hostPlayback';
import type { HostSlotClaims } from './hostSlotClaims';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface HostControlDeps {
    bridge: SessionHostBridge;
    docs: WorkspaceDocStore;
    heldGates: HeldGates;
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
): void {
    const { bufferPath } = intent;
    const isHeard = playback.applyLiveControl(bufferPath, intent, {
        liveAnchor: liveAnchorFor(docs, intent),
        style: bridge.getCodeStyle(),
    });
    if (isHeard && slotClaims.syncPlaying(bufferPath)) {
        slotClaims.broadcastClaims();
    }
}

/**
 * Writes the sliders and toggles that a control's edit moved, and that do not
 * play yet, in the runs of their buffer on their way, as only the text says that
 * those moved. One that plays moves by an event, and its text alone changes when
 * that is undone, which plays with the next update of whoever undid it.
 */
export function moveControlsInRuns(
    playback: HostPlaybackController,
    { afterText, beforeText, filePath, kind }: DocTextMutation,
): void {
    if (kind !== 'control' || !playback.isComing(filePath)) {
        return;
    }
    const movesIn = (source: string) =>
        new Map(
            movableIn(source, filePath).map((intent) => [
                `${intent.kind} ${controlKey(intent)}`,
                intent,
            ]),
        );
    const before = movesIn(beforeText);
    const playing = movesIn(playback.playingSource(filePath) ?? '');
    for (const [key, intent] of movesIn(afterText)) {
        const was = before.get(key);
        if (was && !isDeepStrictEqual(was, intent) && !playing.has(key)) {
            playback.applyToComing(filePath, intent);
        }
    }
}

/** Each slider and toggle in `source`, as a move to where it is there. */
function movableIn(source: string, bufferPath: string) {
    const { buttons, sliders } = extractControls(source);
    return [
        ...sliders.flatMap((slider) =>
            'incomplete' in slider
                ? []
                : [
                      {
                          bufferPath,
                          group: slider.group,
                          kind: 'slider' as const,
                          label: slider.label,
                          value: slider.value,
                      },
                  ],
        ),
        ...buttons.flatMap((button) =>
            'incomplete' in button || button.mode === 'gate'
                ? []
                : [
                      {
                          bufferPath,
                          group: button.group,
                          kind: 'button' as const,
                          label: button.label,
                          pressed: button.value,
                      },
                  ],
        ),
    ];
}

/**
 * Tells every peer, whoever set it included, the tempo now written in the text.
 * The host sends them in the order it wrote them, so all end at the same one.
 */
export function announceTempo(
    { bridge, peerRegistry }: Pick<HostControlDeps, 'bridge' | 'peerRegistry'>,
    event: TempoControl,
    authorPeerId?: string,
): void {
    bridge.onControlApply?.(event, authorPeerId);
    peerRegistry.broadcastControl({ event, type: 'controlApply' });
}

/**
 * Applies a control event from `senderId` on the host: drops it when another
 * peer's lock blocks it, writes a settled one in what plays, and relays it to
 * the renderer and the other peers. Live (in-gesture) events go best-effort.
 * Momentary buttons held down are noted, so a peer that leaves lets go of them.
 * Only the host's own commits set the tempo.
 */
export function applyHostControlEvent(
    deps: HostControlDeps,
    event: SessionControlApplyEvent,
    senderId: string,
): void {
    if (event.kind === 'tempo') {
        return;
    }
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
