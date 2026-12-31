import type { ModuleSchema, QueuedTrigger } from '@modular/core';
import type {
    SemanticControlIntent,
    SessionNeededEdit,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import type { HostAssetBarrier } from '../hostAssetBarrier';
import type { HostAssetStore } from '../hostAssetStore';
import type { HostControlCommitQueue } from '../hostControlQueue';
import type { HostFileStore } from '../hostFileStore';
import type { HostPeerRegistry } from '../hostPeers';
import { compose, type Update } from '../changes/needs';
import { HostPlaybackController } from '../hostPlayback';
import { HostPlaybackRunner, type DroppedRun } from '../hostPlaybackRunner';
import { HostSlotClaims } from '../hostSlotClaims';
import { createPeerDocs, makeBridge } from './sessionPeerDocs';

/**
 * A host session reduced to the parts that decide what a run commits: the
 * real `HostPlaybackRunner`, `HostSlotClaims` and `HostPlaybackController`
 * over one Yjs doc per peer, wired as `HostSession` wires them. The guests
 * are always ready for a run, until `holdGuests` has them prepare forever.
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
    });
    const validate = bridge.validatePlaybackCandidate!;
    bridge.validatePlaybackCandidate = async (...args) => {
        await options.whileValidating?.();
        return validate(...args);
    };
    /** Everything the host told the engines, in order. */
    const commands: SessionPlaybackCommand[] = [];
    const dropped: DroppedRun[] = [];
    const playback = new HostPlaybackController(bridge, (command) => {
        commands.push(command);
    });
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

    let isHolding = false;
    let stopPreparing: (() => void) | null = null;
    let releaseGuests: (() => void) | null = null;
    const runner = new HostPlaybackRunner({
        assetBarrier: {
            cancel: () => {
                const wasPreparing = stopPreparing !== null;
                stopPreparing?.();
                return wasPreparing;
            },
            isActive: () => stopPreparing !== null,
            prepare: () =>
                isHolding
                    ? new Promise((resolve) => {
                          const end = (ready: boolean) => () => {
                              stopPreparing = null;
                              releaseGuests = null;
                              resolve({ ready });
                          };
                          stopPreparing = end(false);
                          releaseGuests = end(true);
                      })
                    : Promise.resolve({ ready: true }),
        } as unknown as HostAssetBarrier,
        assetStore: {
            waitReady: () => Promise.resolve([]),
        } as unknown as HostAssetStore,
        bridge,
        controlQueue: {
            drain: () => Promise.resolve(),
        } as unknown as HostControlCommitQueue,
        docs,
        files: {} as HostFileStore,
        isDisposed: () => false,
        onRunDropped: (run) => dropped.push(run),
        peerRegistry: {
            guests: new Map(options.guestPeerIds.map((id) => [id, {}])),
        } as unknown as HostPeerRegistry,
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

    const run = async (
        senderId: string,
        trigger?: QueuedTrigger,
        path?: string,
    ) => {
        const result = await ask(senderId, trigger, [], path);
        if (result.kind !== 'run') {
            throw new Error(`The run gave ${JSON.stringify(result)}`);
        }
        return result;
    };

    /** Claim owners in a buffer, keyed by claim id. */
    const claimOwners = (path = filePath): Record<string, string> => {
        const out: Record<string, string> = {};
        const buf = claims.getClaimsSnapshot()[path] ?? {};
        for (const [id, rec] of Object.entries(buf)) {
            out[id] = rec.peerId;
        }
        return out;
    };

    const committedSource = (): string | null => {
        const last = playback.getLastPlayback();
        return last?.kind === 'run' ? last.source : null;
    };

    const rename = (from: string, to: string) => {
        docs.rename(from, to);
        runner.cancelRunOn(from, true);
        playback.remapPath(from, to);
        claims.remapFacets(from, to);
        claims.remapClaimsAndLocks(from, to);
    };

    const remove = (path: string) => {
        runner.cancelRunOn(path);
        playback.deletePath(path);
        claims.deleteFacets(path);
        claims.deleteClaimsAndLocks(path);
        docs.delete(path);
    };

    return {
        ask,
        bridge,
        cancel: (senderId: string) => runner.cancelQueued(senderId),
        claimOwners,
        commands,
        committedSource,
        dispose: peerDocs.dispose,
        disconnect: (peerId: string) => {
            peerDocs.disconnect(peerId);
            claims.releaseLocksOf(peerId);
        },
        dropped,
        docs,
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
        holdGuests: (hold: boolean) => {
            isHolding = hold;
            if (!hold) {
                releaseGuests?.();
            }
        },
        /** Whether any buffer is still remembered for an update. */
        isAwaiting: () =>
            claims['buffers']['buffers'].some(({ isAwaited }) => isAwaited),
        isPreparing: () => stopPreparing !== null,
        peer: peerDocs.peer,
        /** What an update would be if this peer asked for one now. */
        preview: (peerId: string): Update => {
            const text = docs.getContent(filePath) ?? '';
            const moment = claims.momentOf(filePath, text);
            claims.forgetMoment(moment);
            return compose(moment.state, peerId);
        },
        /** Someone moves a control. */
        moveControl: (intent: SemanticControlIntent) => {
            const isHeard = playback.applyLiveControl(
                intent.bufferPath,
                intent,
            );
            if (isHeard && claims.syncPlaying(intent.bufferPath)) {
                claims.broadcastClaims();
            }
        },
        playback,
        /** Rejoins as the same peer, as the host recognises its guest key. */
        reconnect: peerDocs.reconnect,
        remove,
        rename,
        run,
        runner,
        stop: (senderId: string) => {
            runner.cancelPending();
            claims.clearForStop();
            playback.stop(senderId);
        },
    };
}

export type SessionSim = ReturnType<typeof createSessionSim>;
