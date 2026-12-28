import type { EditKind } from '../../../shared/sessionTypes';
import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import * as Y from 'yjs';
import { rememberOthers } from '../../../renderer/session/yjsUndoMemory';
import { takeStep } from '../../../renderer/session/yjsUndoSteps';
import { replaceInText } from '../../../shared/yText';
import type { DocTextMutation } from '../docTextMutation';
import type { SessionHostBridge } from '../sessionTypesInternal';
import { WorkspaceDocStore } from '../workspaceDoc';

/** The transport a patch sets with plain numbers, without running it. */
function literalTransport(source: string) {
    const tempo = /\$setTempo\((\d+)\)/.exec(source);
    const meter = /\$setTimeSignature\((\d+), (\d+)\)/.exec(source);
    return {
        denominator: Number(meter?.[2] ?? 4),
        numerator: Number(meter?.[1] ?? 4),
        tempo: Number(tempo?.[1] ?? 120),
    };
}

export function makeBridge(
    overrides: Partial<SessionHostBridge> = {},
): SessionHostBridge {
    const installIdentity = randomUUID();
    return {
        cacheRoot: '/tmp/test-cache',
        discardPreparedSessionPatch: vi.fn(),
        getCodeStyle: () => ({
            bracketSpacing: true,
            printWidth: 80,
            quote: "'",
            tabWidth: 2,
            trailingComma: true,
            useTabs: false,
        }),
        getHostWorkspaceRoot: () => '/tmp/ws',
        getInstallIdentity: () => installIdentity,
        listWorkspaceTree: async () => [],
        onClockConfig: vi.fn(),
        onFileSaved: vi.fn(),
        onPlaybackCommand: vi.fn(),
        onStateChange: vi.fn(),
        onYjsUpdate: vi.fn(),
        prepareSessionPatch: async () => {},
        validatePlaybackCandidate: async (_path, source) => ({
            transport: literalTransport(source),
        }),
        ...overrides,
    };
}

export interface SimPeer {
    readonly id: string;
    readonly doc: Y.Doc;
    readonly text: Y.Text;
    readonly undo: Y.UndoManager;
    /** Undoes their last step, as their editor does. */
    readonly undoStep: () => void;
    readonly redoStep: () => void;
}

/**
 * A host `WorkspaceDocStore` wired to one real `Y.Doc` per peer: the host
 * peer's edits arrive as local-renderer updates and every other peer's as
 * remote updates, so the store attributes each mutation exactly as a live
 * session does. A disconnected peer neither sends nor receives updates.
 */
export function createPeerDocs(options: {
    filePath: string;
    initialSource: string;
    hostPeerId: string;
    guestPeerIds: readonly string[];
    onTextMutated: (mutation: DocTextMutation) => void;
    /** Milliseconds within which a peer's edits merge into one undo step. */
    undoCaptureTimeout?: number;
}) {
    const { filePath, hostPeerId } = options;
    const peers = new Map<string, SimPeer>();
    const disconnected = new Set<string>();

    /** What makes the edit that is being made, but for an undo or a redo. */
    let making: EditKind = 'typing';

    const docs = new WorkspaceDocStore({
        onNetworkUpdate: (_path, update, { excludePeerId }) => {
            for (const [peerId, peer] of peers) {
                if (
                    peerId === hostPeerId ||
                    peerId === excludePeerId ||
                    disconnected.has(peerId)
                ) {
                    continue;
                }
                Y.applyUpdate(peer.doc, update, 'remote');
            }
        },
        onRendererUpdate: (_path, update) => {
            const hostPeer = peers.get(hostPeerId);
            if (hostPeer) {
                Y.applyUpdate(hostPeer.doc, update, 'remote');
            }
        },
        localPeerId: () => hostPeerId,
        onTextMutated: options.onTextMutated,
    });

    docs.ensureDoc(filePath, options.initialSource);
    const addPeer = (peerId: string): SimPeer => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, docs.encodeState(filePath)!, 'hydrate');
        const text = doc.getText('content');
        const undo = new Y.UndoManager(text, {
            captureTimeout: options.undoCaptureTimeout ?? 0,
            trackedOrigins: new Set(['local']),
        });
        rememberOthers(undo, text);
        doc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin !== 'local' && origin !== undo) {
                return;
            }
            if (disconnected.has(peerId)) {
                return;
            }
            const way = undo.redoing ? 'redo' : 'undo';
            const kind = origin === undo ? way : making;
            if (peerId === hostPeerId) {
                docs.applyLocalRendererUpdate(filePath, update, kind);
            } else {
                const message = docs.encodeUpdateWire(update);
                docs.handleSyncMessage(filePath, message, peerId, kind);
            }
        });
        const peer = {
            doc,
            id: peerId,
            text,
            undo,
            redoStep: () => takeStep(undo, text, 'redo'),
            undoStep: () => takeStep(undo, text, 'undo'),
        };
        peers.set(peerId, peer);
        return peer;
    };

    addPeer(hostPeerId);
    for (const id of options.guestPeerIds) {
        addPeer(id);
    }

    const peer = (peerId: string): SimPeer => {
        const found = peers.get(peerId);
        if (!found) {
            throw new Error(`Unknown peer ${peerId}`);
        }
        return found;
    };

    /** Replaces `deleteCount` characters at `index` in one local transaction. */
    const editAt = (
        peerId: string,
        index: number,
        deleteCount: number,
        insert: string,
        kind: EditKind = 'typing',
    ) => {
        const p = peer(peerId);
        making = kind;
        p.doc.transact(() => {
            replaceInText(p.text, index, deleteCount, insert);
        }, 'local');
        making = 'typing';
    };

    /** Replaces the first occurrence of `search` in the peer's own doc. */
    const editReplace = (
        peerId: string,
        search: string,
        replacement: string,
    ) => {
        const current = peer(peerId).text.toJSON();
        const idx = current.indexOf(search);
        if (idx === -1) {
            throw new Error(
                `Could not find "${search}" in peer ${peerId} doc:\n${current}`,
            );
        }
        editAt(peerId, idx, search.length, replacement);
    };

    const disconnect = (peerId: string) => {
        disconnected.add(peerId);
    };

    /** Brings a disconnected peer back with a fresh copy of the document. */
    const reconnect = (peerId: string) => {
        const old = peer(peerId);
        old.undo.destroy();
        old.doc.destroy();
        disconnected.delete(peerId);
        addPeer(peerId);
    };

    const dispose = () => {
        for (const p of peers.values()) {
            p.undo.destroy();
            p.doc.destroy();
        }
        docs.dispose();
    };

    return {
        disconnect,
        dispose,
        docs,
        editAt,
        editReplace,
        peer,
        reconnect,
    };
}
