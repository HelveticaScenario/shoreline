import { EventEmitter } from 'node:events';
import type Hyperswarm from 'hyperswarm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestConnection } from '../guestConnection';
import type { WorkspaceDocStore } from '../workspaceDoc';

/** A swarm that never connects, and has found `peers`. */
function unreachableSwarm(peers: Map<string, unknown>) {
    const refresh = vi.fn(async () => true);
    const swarm = Object.assign(new EventEmitter(), {
        destroy: async () => {},
        flush: async () => {},
        join: () => ({
            destroy: async () => {},
            flushed: async () => {},
            refresh,
        }),
        peers,
    }) as unknown as Hyperswarm;
    return { refresh, swarm };
}

function connect(swarm: Hyperswarm) {
    const connection = new GuestConnection({
        createSwarm: () => swarm,
        docs: {} as WorkspaceDocStore,
        getDisplayName: () => 'Guest',
        guestKey: 'key',
        isAwaitingApproval: () => false,
        isConnected: () => false,
        isDisposed: () => false,
        markHelloSent: () => {},
        onAssetChunk: () => {},
        onControl: () => {},
        onLost: () => {},
        rejoins: () => null,
        roomCode: 'amber-atoll-1234',
    });
    const state: { error: string | null } = { error: null };
    const done = connection.connect().catch((err: Error) => {
        state.error = err.message;
    });
    return { connection, done, state };
}

describe('a guest that cannot reach the host', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('gives up after 25 s when it found nobody', async () => {
        const { state } = connect(unreachableSwarm(new Map()).swarm);
        await vi.advanceTimersByTimeAsync(24_900);
        expect(state.error).toBeNull();
        await vi.advanceTimersByTimeAsync(200);
        expect(state.error).toMatch(/Check the room code/);
    });

    it('keeps trying a host it found for 60 s, then stops', async () => {
        const { refresh, swarm } = unreachableSwarm(new Map([['host', {}]]));
        const { state } = connect(swarm);
        await vi.advanceTimersByTimeAsync(59_900);
        expect(state.error).toBeNull();
        expect(refresh).toHaveBeenCalledTimes(11);
        await vi.advanceTimersByTimeAsync(200);
        expect(state.error).toMatch(/could not reach its host/);
        const calls = refresh.mock.calls.length;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(refresh).toHaveBeenCalledTimes(calls);
    });

    it('stops trying when the join is cancelled during the longer wait', async () => {
        const { refresh, swarm } = unreachableSwarm(new Map([['host', {}]]));
        const { connection, done, state } = connect(swarm);
        await vi.advanceTimersByTimeAsync(30_000);
        await connection.dispose();
        await done;
        expect(state.error).toBe('Session cancelled');
        const calls = refresh.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refresh).toHaveBeenCalledTimes(calls);
        expect(vi.getTimerCount()).toBe(0);
    });
});
