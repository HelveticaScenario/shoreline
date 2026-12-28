/** A session starts without waiting for its room to be announced. */
import type Hyperswarm from 'hyperswarm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomAnnounceState } from '../../../shared/sessionTypes';
import { HostSession } from '../hostSession';
import { makeBridge } from './sessionPeerDocs';

/** A host on a network whose first announce settles as the test says. */
function createHost() {
    const first = Promise.withResolvers<boolean>();
    const refresh = vi.fn(async (): Promise<boolean | undefined> => true);
    const swarm = {
        destroy: vi.fn(async () => {}),
        join: () => ({
            destroy: async () => {},
            flushed: () => first.promise,
            refresh,
        }),
        on: () => {},
    };
    const reported: Array<RoomAnnounceState | undefined> = [];
    const host = new HostSession(
        makeBridge({
            onStateChange: (snapshot) => {
                if (reported.at(-1) !== snapshot.roomAnnounce) {
                    reported.push(snapshot.roomAnnounce);
                }
            },
        }),
        () => swarm as unknown as Hyperswarm,
        '/tmp/ws',
        { displayName: 'Host', roomCode: 'amber-atoll-1234' },
    );
    return { first, host, refresh, reported, swarm };
}

describe('announcing a room', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('shows the room code while the announce is still under way', async () => {
        const { first, host, reported } = createHost();
        expect(await host.start()).toMatchObject({
            roomAnnounce: 'announcing',
            roomCode: 'amber-atoll-1234',
            status: 'connected',
        });
        first.resolve(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(reported).toEqual(['announcing', 'announced']);
        await host.dispose();
    });

    it.each([
        [
            'reaches nobody',
            (first: PromiseWithResolvers<boolean>) => first.resolve(false),
        ],
        [
            'throws',
            (first: PromiseWithResolvers<boolean>) =>
                first.reject(new Error('bind')),
        ],
    ])(
        'reports an announce that %s, and repeats it until it succeeds',
        async (_, fail) => {
            const { first, host, refresh, reported } = createHost();
            refresh.mockResolvedValueOnce(false);
            await host.start();
            fail(first);
            await vi.advanceTimersByTimeAsync(4_900);
            expect(host.getSnapshot()).toMatchObject({
                roomAnnounce: 'failed',
                status: 'connected',
            });
            expect(refresh).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(200);
            expect(refresh).toHaveBeenCalledTimes(1);
            expect(host.getSnapshot().roomAnnounce).toBe('failed');
            await vi.advanceTimersByTimeAsync(5_000);
            expect(refresh).toHaveBeenCalledTimes(2);
            expect(reported).toEqual(['announcing', 'failed', 'announced']);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(refresh).toHaveBeenCalledTimes(2);
            await host.dispose();
        },
    );

    it('stops at once when the host leaves', async () => {
        const announcing = createHost();
        await announcing.host.start();
        await announcing.host.dispose();
        expect(announcing.swarm.destroy).toHaveBeenCalledOnce();
        announcing.first.resolve(false);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(announcing.refresh).not.toHaveBeenCalled();
        expect(announcing.reported).toEqual(['announcing']);

        const retrying = createHost();
        await retrying.host.start();
        retrying.first.resolve(false);
        await vi.advanceTimersByTimeAsync(1_000);
        await retrying.host.dispose();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(retrying.refresh).not.toHaveBeenCalled();
    });

    it('starts nothing when cancelled before it joins the network', async () => {
        const { host, swarm } = createHost();
        const join = vi.spyOn(swarm, 'join');
        const started = host.start();
        await host.dispose();
        await expect(started).rejects.toThrow('Session cancelled');
        expect(join).not.toHaveBeenCalled();
    });
});
