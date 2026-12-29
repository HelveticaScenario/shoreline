/**
 * Real `SessionManager`s meeting over an in-memory swarm. A test file mocks
 * `hyperswarm` and `localNetworkPermission` itself, and calls
 * `withSessionWorkspace` once.
 */
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { HostSessionOptions } from '../../../shared/sessionTypes';
import { readWorkspaceTree } from '../../workspaceTree';
import { SessionManager } from '../sessionManager';
import type { SessionHostBridge } from '../sessionTypesInternal';
import { makeBridge } from './sessionPeerDocs';

const ROOM = 'tide-6161-test';

let tmp: string;
const managers: SessionManager[] = [];

const hostWorkspace = () => path.join(tmp, 'ws');

/** Gives each test of the file a new host workspace holding `files`, and
 *  returns where it is. */
export function withSessionWorkspace(
    files: Record<string, string | Buffer>,
): () => string {
    beforeEach(async () => {
        tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-session-'));
        await fsp.mkdir(hostWorkspace());
        for (const [name, content] of Object.entries(files)) {
            await fsp.writeFile(path.join(hostWorkspace(), name), content);
        }
    });
    afterEach(async () => {
        for (const manager of managers.splice(0).reverse()) {
            await manager.leaveSession();
        }
        await fsp.rm(tmp, { force: true, recursive: true });
    });
    return hostWorkspace;
}

/** Someone with the app open, whose app answers the session with `bridge`. */
export function member<B extends Partial<SessionHostBridge>>(
    name: string,
    bridge: B,
) {
    const manager = new SessionManager(
        makeBridge({
            cacheRoot: path.join(tmp, `${name}-cache`),
            getHostWorkspaceRoot: () => null,
            listWorkspaceTree: async (root) => readWorkspaceTree(root).entries,
            ...bridge,
        }),
    );
    managers.push(manager);
    return { ...bridge, manager, name };
}

/** A member hosting the workspace. */
export async function startSession<B extends Partial<SessionHostBridge>>(
    bridge: B,
    options: Partial<HostSessionOptions> = {},
) {
    const host = member('Host', {
        getHostWorkspaceRoot: hostWorkspace,
        ...bridge,
    });
    await host.manager.hostSession({
        displayName: host.name,
        roomCode: ROOM,
        ...options,
    });
    return host;
}

/** Lets `guests` into the session, all asking at once. */
export async function letIn(
    host: { manager: SessionManager },
    guests: ReadonlyArray<{ manager: SessionManager; name: string }>,
): Promise<void> {
    const joins = guests.map(({ manager, name }) =>
        manager.joinSession({ displayName: name, roomCode: ROOM }),
    );
    const requests = () => host.manager.getSnapshot().pendingJoinRequests ?? [];
    await vi.waitFor(
        () => expect(requests()).toHaveLength(guests.length),
        10_000,
    );
    for (const { id } of requests()) {
        host.manager.approveJoinRequest(id);
    }
    await Promise.all(joins);
}
