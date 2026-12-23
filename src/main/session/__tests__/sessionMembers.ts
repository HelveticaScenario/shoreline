/**
 * Real `SessionManager`s meeting over an in-memory swarm. A test file mocks
 * `hyperswarm` and `localNetworkPermission` itself, and calls
 * `withSessionWorkspace` once.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import * as Y from 'yjs';
import type {
    SessionNotice,
    SessionPlaybackCommand,
} from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import { makeBridge } from './sessionPeerDocs';

export const ROOM = 'tide-6161-test';
export const SONG = "bass: $saw('c2')\nlead: $sine('e4')\n";

let tmp: string;
const cleanups: Array<() => Promise<unknown>> = [];

/** The host's workspace folder, holding `song.sl`. */
export const hostWorkspace = () => path.join(tmp, 'ws');

/** Runs `cleanup` when the test ends, last one first. */
export const atEnd = (cleanup: () => Promise<unknown>) => {
    cleanups.push(cleanup);
};

/** Gives each test of the file a fresh workspace. */
export function withSessionWorkspace(): void {
    beforeEach(async () => {
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-docs-'));
        await fsp.mkdir(hostWorkspace());
        await fsp.writeFile(path.join(hostWorkspace(), 'song.sl'), SONG);
    });
    afterEach(async () => {
        while (cleanups.length > 0) {
            await cleanups.pop()!();
        }
        await fsp.rm(tmp, { force: true, recursive: true });
    });
}

export function member(name: string, workspace: string | null) {
    const onPathRenamed = vi.fn<() => void>();
    const onFileSaved = vi.fn<(file: string, content: string) => void>();
    const onPlaybackCommand =
        vi.fn<(command: SessionPlaybackCommand) => void>();
    const onNotice = vi.fn<(notice: SessionNotice) => void>();
    const manager = new SessionManager(
        makeBridge({
            cacheRoot: path.join(tmp, `${name}-cache`),
            getHostWorkspaceRoot: () => workspace,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            onFileSaved,
            onNotice,
            onPathRenamed,
            onPlaybackCommand,
        }),
    );
    atEnd(() => manager.leaveSession());
    return { manager, onFileSaved, onNotice, onPathRenamed, onPlaybackCommand };
}

/** A host sharing its workspace, and a guest it let in. */
export async function session() {
    const host = member('host', hostWorkspace());
    await host.manager.hostSession({ displayName: 'Host', roomCode: ROOM });
    const guest = member('guest', null);
    const joined = guest.manager.joinSession({
        displayName: 'Guest',
        roomCode: ROOM,
    });
    await vi.waitFor(() =>
        expect(host.manager.getSnapshot().pendingJoinRequests).toHaveLength(1),
    );
    host.manager.approveJoinRequest(
        host.manager.getSnapshot().pendingJoinRequests![0].id,
    );
    await joined;
    return { guest, host };
}

/** `peer` types `text` at the start of `file`, as its renderer sends it. */
export function typeAtStart(
    peer: SessionManager,
    file: string,
    text: string,
): void {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, peer.getDocState(file)!);
    const before = Y.encodeStateVector(doc);
    doc.getText('content').insert(0, text);
    peer.applyLocalYjsUpdate(file, Y.encodeStateAsUpdate(doc, before));
}

/** Every path under the host's workspace, with each file's content. */
export async function hostDisk(): Promise<Record<string, string | null>> {
    const root = hostWorkspace();
    const entries = await fsp.readdir(root, {
        recursive: true,
        withFileTypes: true,
    });
    return Object.fromEntries(
        await Promise.all(
            entries.map(async (entry) => {
                const full = path.join(entry.parentPath, entry.name);
                return [
                    path.relative(root, full),
                    entry.isFile() ? await fsp.readFile(full, 'utf8') : null,
                ];
            }),
        ),
    ) as Record<string, string | null>;
}
