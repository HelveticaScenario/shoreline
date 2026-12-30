import type { ModuleSchema, QueuedTrigger } from '@modular/core';
import type { SessionNeededEdit } from '../../../shared/sessionTypes';
import type { HostAssetBarrier } from '../hostAssetBarrier';
import { HostAssetFetches } from '../hostAssetFetches';
import type { HostAssetStore } from '../hostAssetStore';
import type { HostControlCommitQueue } from '../hostControlQueue';
import type { HostFileStore } from '../hostFileStore';
import type { HostPeerRegistry } from '../hostPeers';
import { compose, type Update } from '../changes/needs';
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
    /** Other files, by path. */
    otherFiles?: Readonly<Record<string, string>>;
    /** Called while each run is checked, before it lands. */
    whileValidating?: () => void | Promise<void>;
}) {
    const filePath = options.filePath ?? 'song.sl';
    const { hostPeerId } = options;
    const bridge = makeBridge({
        getSchemas: () => options.schemas ?? [],
        validatePlaybackCandidate: async () => {
            await options.whileValidating?.();
            return {};
        },
    });
    const playback = new HostPlaybackController(
        bridge,
        () => {},
        () => {},
    );
    let slotClaims: HostSlotClaims | null = null;

    const peerDocs = createPeerDocs({
        filePath,
        guestPeerIds: options.guestPeerIds,
        hostPeerId,
        initialSource: options.initialSource,
        onTextMutated: (mutation) => {
            slotClaims?.handleTextMutation(mutation);
        },
        undoCaptureTimeout: options.undoCaptureTimeout,
    });
    const { docs } = peerDocs;
    for (const [path, text] of Object.entries(options.otherFiles ?? {})) {
        docs.ensureDoc(path, text);
    }
    slotClaims = new HostSlotClaims({
        broadcastControl: () => {},
        docs,
        emitState: () => {},
        getSchemas: () => options.schemas,
        hostId: () => hostPeerId,
        isDisposed: () => false,
        playback,
    });

    const runner = new HostPlaybackRunner({
        assetBarrier: {
            cancel: () => false,
            isActive: () => false,
        } as unknown as HostAssetBarrier,
        assetFetches: new HostAssetFetches(() => {}),
        assetStore: {} as HostAssetStore,
        bridge,
        controlQueue: {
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

    /** Asks for an update, whatever comes of it. */
    const ask = (
        senderId: string,
        trigger: QueuedTrigger = 'Immediate',
        accepted: readonly SessionNeededEdit[] = [],
        path = filePath,
    ) => runner.run(path, trigger, senderId, accepted);

    const run = async (senderId: string, trigger?: QueuedTrigger) => {
        const result = await ask(senderId, trigger);
        if (result.kind !== 'run') {
            throw new Error(`The run gave ${JSON.stringify(result)}`);
        }
        return result;
    };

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
        ask,
        cancelQueued: (senderId: string) => runner.cancelQueued(senderId),
        claimOwners,
        clock: () => playback.getClock(),
        committedSource,
        dispose: peerDocs.dispose,
        disconnect: (peerId: string) => {
            peerDocs.disconnect(peerId);
            claims.releaseLocksOf(peerId);
        },
        docText: () => docs.getContent(filePath) ?? '',
        editAt: peerDocs.editAt,
        editReplace: peerDocs.editReplace,
        /** A mixer edit the host applies for `peerId`, outside their undo history. */
        hostControlEdit: (
            peerId: string,
            start: number,
            end: number,
            text: string,
        ) =>
            docs.applyHostAtomicEdits(filePath, [{ end, start, text }], peerId),
        peer: peerDocs.peer,
        /** What an update would be if this peer asked for one now. */
        preview: (peerId: string): Update => {
            const text = docs.getContent(filePath) ?? '';
            const moment = claims.momentOf(filePath, text);
            claims.forgetMoment(moment);
            return compose(moment.state, peerId);
        },
        /** Rejoins as the same peer, as the host recognises its guest key. */
        reconnect: peerDocs.reconnect,
        run,
    };
}

export type SessionSim = ReturnType<typeof createSessionSim>;
