import { createPeers, waitFor, type Peer } from './sessionPeers';

const ROOM = 'reef-1234-test';

/** Starts a session on `host` and has `guest` join it. */
export async function admitGuest(host: Peer, guest: Peer): Promise<void> {
    await host.run(() =>
        host.ui.session.host({ displayName: 'Alice', roomCode: ROOM }),
    );
    const joined = guest.run(() =>
        guest.ui.session.join({ displayName: 'Bob', roomCode: ROOM }),
    );
    await waitFor(
        () => (host.snapshot().pendingJoinRequests?.length ?? 0) === 1,
        'join request',
    );
    const request = host.snapshot().pendingJoinRequests![0];
    await host.run(() => host.ui.session.approveJoin(request.id));
    await joined;
}

/**
 * A host sharing `files` and a guest it admitted, both showing `shown`.
 * `dispose` leaves the session and removes the workspace.
 */
export async function startSession(
    files: Record<string, string>,
    shown: string,
): Promise<{ host: Peer; guest: Peer; dispose: () => Promise<void> }> {
    const peers = await createPeers(files);
    const { host, guest } = peers;
    try {
        await waitFor(() => !!host.ui.files && !!guest.ui.files, 'mount');
        await host.run(() => host.ui.files.openFile(shown));
        await waitFor(
            () =>
                host.ui.files.buffers.length > 0 &&
                host.surface.shown?.text() === files[shown],
            `host shows ${shown}`,
        );
        await admitGuest(host, guest);
        await waitFor(
            () => guest.text(shown) === files[shown],
            `guest shows ${shown}`,
        );
    } catch (err) {
        await peers.dispose();
        throw err;
    }
    return peers;
}
