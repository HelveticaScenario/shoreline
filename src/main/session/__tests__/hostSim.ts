import type { ModuleSchema, QueuedTrigger } from '@modular/core';
import { diffEdit } from '@shoreline/lang';
import type Hyperswarm from 'hyperswarm';
import * as Y from 'yjs';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { EditKind } from '../../../shared/sessionTypes';
import { HostSession } from '../hostSession';
import { makeBridge } from './sessionPeerDocs';

/**
 * A real `HostSession` over `files`, on no network. Any id is a guest of it,
 * whose edits arrive as they do over the wire. The first file can play as
 * `playing` already when it starts.
 */
export async function createHostSim(
    files: Record<string, string>,
    workspace = '/tmp/ws',
    playing?: string,
) {
    let release: (() => void) | null = null;
    let held: Promise<void> | null = null;
    const bridge = makeBridge({
        getPlayingPatch: () =>
            playing === undefined
                ? null
                : {
                      atMs: Date.now(),
                      bar: 1,
                      denominator: 4,
                      isChanging: false,
                      numerator: 4,
                      source: playing,
                      sourceId: 'solo',
                      tempo: 120,
                      updateId: 1,
                  },
        getSchemas: () => schemasJson as unknown as ModuleSchema[],
        validatePlaybackCandidate: async () => {
            await held;
            return {};
        },
    });
    const swarm = {
        destroy: async () => {},
        join: () => ({ flushed: async () => true }),
        on: () => {},
    } as unknown as Hyperswarm;
    const host = new HostSession(bridge, () => swarm, workspace, {
        displayName: 'Host',
        initialBuffers: Object.entries(files).map(([path, content]) => ({
            content,
            path,
            savedContent: content,
        })),
        initialPlaying:
            playing === undefined
                ? undefined
                : { path: Object.keys(files)[0], sourceId: 'solo' },
    });
    await host.start();
    const hostId = host.peerRegistry.selfId;

    /** A Yjs update of a file from `peerId`. */
    const send = (
        peerId: string,
        path: string,
        update: Uint8Array,
        kind: EditKind = 'typing',
    ) => {
        if (peerId === hostId) {
            host.applyLocalYjsUpdate(path, update, kind);
        } else {
            const wire = host.docs.encodeUpdateWire(update);
            host.docs.handleSyncMessage(path, wire, peerId, kind);
        }
    };

    /** An edit that `peerId` makes in their own copy of a file. */
    const edit = (
        peerId: string,
        path: string,
        make: (text: Y.Text, doc: Y.Doc) => void,
        kind?: EditKind,
    ) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, host.getDocState(path)!);
        const before = Y.encodeStateVector(doc);
        doc.transact(() => make(doc.getText('content'), doc));
        send(peerId, path, Y.encodeStateAsUpdate(doc, before), kind);
    };

    return {
        edit,
        /** Keeps runs on their way until `land`. */
        hold: () => {
            held = new Promise((resolve) => {
                release = resolve;
            });
        },
        host,
        hostId,
        land: () => {
            held = null;
            release?.();
        },
        /** Who holds each part of a file that does not play. */
        owners: (path: string) =>
            Object.values(host.getSnapshot().claims?.[path] ?? {}).map(
                ({ peerId }) => peerId,
            ),
        /** Replaces the first `search`, changing no more than has to. */
        replace: (
            peerId: string,
            path: string,
            search: string,
            written: string,
            kind?: EditKind,
        ) =>
            edit(
                peerId,
                path,
                (text) => {
                    const before = text.toJSON();
                    const after = before.replace(search, () => written);
                    const made = diffEdit(before, after);
                    if (!made) {
                        throw new Error(`No "${search}" in ${before}`);
                    }
                    text.delete(made.start, made.end - made.start);
                    text.insert(made.start, made.text);
                },
                kind,
            ),
        /** Runs a file for `peerId` and resolves to what it plays. */
        run: async (
            peerId: string,
            path: string,
            trigger: QueuedTrigger = 'Immediate',
        ) => {
            const result = await host.requestPlaybackRun(
                path,
                trigger,
                [],
                peerId,
            );
            if (result.kind !== 'run') {
                throw new Error(`The run gave ${JSON.stringify(result)}`);
            }
            return result.source;
        },
        send,
        text: (path: string) => host.getDocContent(path)!,
    };
}

export type HostSim = Awaited<ReturnType<typeof createHostSim>>;
