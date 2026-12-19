import type { ModuleSchema, QueuedTrigger } from '@modular/core';
import type { SessionPlaybackCommand } from '../../../shared/sessionTypes';
import type { HostAssetBarrier } from '../hostAssetBarrier';
import type { HostAssetStore } from '../hostAssetStore';
import type { HostControlCommitQueue } from '../hostControlQueue';
import type { HostFileStore } from '../hostFileStore';
import type { HostPeerRegistry } from '../hostPeers';
import { HostPlaybackController } from '../hostPlayback';
import { HostPlaybackRunner } from '../hostPlaybackRunner';
import { HostSlotClaims } from '../hostSlotClaims';
import { createPeerDocs, makeBridge } from './sessionPeerDocs';

/**
 * A host session reduced to the parts that decide what a run commits: the
 * real `HostPlaybackRunner`, `HostSlotClaims` and `HostPlaybackController`
 * over one Yjs doc per peer, wired as `HostSession` wires them. There are no
 * guests in the peer registry, so a run skips the asset and prepare barrier.
 */
export function createSessionSim(options: {
    initialSource: string;
    hostPeerId: string;
    guestPeerIds: readonly string[];
    schemas?: readonly ModuleSchema[];
    undoCaptureTimeout?: number;
    filePath?: string;
}) {
    const filePath = options.filePath ?? 'song.sl';
    const { hostPeerId } = options;
    const bridge = makeBridge({ getSchemas: () => options.schemas ?? [] });
    const broadcasts: SessionPlaybackCommand[] = [];
    const playback = new HostPlaybackController(bridge, (command) =>
        broadcasts.push(command),
    );
    let slotClaims: HostSlotClaims | null = null;

    const peerDocs = createPeerDocs({
        filePath,
        guestPeerIds: options.guestPeerIds,
        hostPeerId,
        initialSource: options.initialSource,
        onTextMutated: (mutation) => {
            if (playback.isPlayingBuffer(mutation.filePath)) {
                slotClaims?.handleTextMutation(mutation, hostPeerId);
            }
        },
        undoCaptureTimeout: options.undoCaptureTimeout,
    });
    const { docs } = peerDocs;
    slotClaims = new HostSlotClaims({
        broadcastControl: () => {},
        docs,
        emitState: () => {},
        getSchemas: () => options.schemas,
        isDisposed: () => false,
        playback,
    });

    const runner = new HostPlaybackRunner({
        assetBarrier: {
            cancel: () => false,
            isActive: () => false,
        } as unknown as HostAssetBarrier,
        assetStore: {} as HostAssetStore,
        bridge,
        controlQueue: {
            clearBuffer: () => {},
            drain: () => Promise.resolve(),
        } as unknown as HostControlCommitQueue,
        docs,
        files: {} as HostFileStore,
        isDisposed: () => false,
        peerRegistry: { guests: new Map() } as unknown as HostPeerRegistry,
        playback,
        slotClaims,
    });
    const claims = slotClaims;

    const run = async (
        senderId: string,
        trigger: QueuedTrigger = 'Immediate',
    ) =>
        (await runner.run(filePath, trigger, undefined, senderId)) as Extract<
            SessionPlaybackCommand,
            { kind: 'run' }
        >;

    /** Claim owners in this buffer, keyed by claim id. */
    const claimOwners = (): Record<string, string> => {
        const out: Record<string, string> = {};
        const buf = claims.getClaimsSnapshot()[filePath] ?? {};
        for (const [id, rec] of Object.entries(buf)) {
            out[id] = rec.peerId;
        }
        return out;
    };

    const committedSource = (): string | null => {
        const last = playback.getLastPlayback();
        return last?.kind === 'run' ? last.source : null;
    };

    return {
        /** Every command the host broadcast to its guests, in order. */
        broadcasts,
        claimOwners,
        committedSource,
        dispose: peerDocs.dispose,
        disconnect: (peerId: string) => {
            peerDocs.disconnect(peerId);
            claims.onPeerDisconnected(peerId);
        },
        docText: () => docs.getContent(filePath) ?? '',
        editAt: peerDocs.editAt,
        /** A mixer edit the host applies for `peerId`, outside their undo history. */
        /** What a peer joining now is sent. */
        joinState: () => playback.getJoinState(),
        hostControlEdit: (
            peerId: string,
            start: number,
            end: number,
            text: string,
        ) =>
            docs.applyHostAtomicEdits(filePath, [{ end, start, text }], peerId),
        peer: peerDocs.peer,
        release: (peerId: string, claimId: string) =>
            claims.releaseSlot(filePath, claimId, peerId),
        run,
        takeover: (peerId: string, slotId: string) =>
            claims.claimSlot(filePath, slotId, 'explicit', true, peerId),
    };
}

export type SessionSim = ReturnType<typeof createSessionSim>;
