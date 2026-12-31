/** Ending what a guest is getting ready, whoever it waits on. */
import { describe, expect, it, vi } from 'vitest';
import {
    goOffline,
    goOnline,
} from '../../../renderer/session/__tests__/inMemorySwarm';
import { GuestAssetSync } from '../guestAssetSync';
import {
    letIn,
    member,
    startSession,
    withSessionWorkspace,
} from './sessionMembers';
import { listener, session, SONG } from './songSession';

vi.mock('hyperswarm', async () => ({
    default: (await import('../../../renderer/session/__tests__/inMemorySwarm'))
        .InMemorySwarm,
}));
vi.mock('../localNetworkPermission', () => ({ askForLocalNetwork: () => {} }));

withSessionWorkspace({ 'song.sl': SONG });

describe('ending what a guest gets ready', () => {
    it('Stop ends an update that a guest is still preparing', async () => {
        const host = await startSession(listener());
        const preparing = vi.fn<(signal: AbortSignal) => void>();
        const guest = member('Guest', {
            ...listener(),
            prepareSessionPatch: (
                _path: string,
                _source: string,
                _assets: unknown,
                signal: AbortSignal,
            ) => {
                preparing(signal);
                return new Promise<void>((_resolve, reject) => {
                    signal.addEventListener('abort', () =>
                        reject(new Error('Aborted')),
                    );
                });
            },
        });
        await letIn(host, [guest]);
        await host.manager.openSharedEditor('song.sl');
        const run = host.manager.requestPlaybackRun('song.sl', 'Immediate');
        await vi.waitFor(() => expect(preparing).toHaveBeenCalled());

        await host.manager.requestPlaybackStop();
        expect(await run).toMatchObject({ kind: 'cancelled' });
        const [signal] = preparing.mock.calls[0];
        await vi.waitFor(() => expect(signal.aborted).toBe(true));
    });

    it('a guest cancels its own download while the host is out of reach', async () => {
        const { guest } = await session();
        const cancelLocal = vi.spyOn(GuestAssetSync.prototype, 'cancelLocal');
        goOffline();
        try {
            await vi.waitFor(() =>
                expect(guest.manager.getSnapshot().reconnecting).toBe(true),
            );
            await expect(guest.manager.cancelAssetSync()).rejects.toThrow();
            expect(cancelLocal).toHaveBeenCalled();
        } finally {
            goOnline();
        }
    });
});
