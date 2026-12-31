import { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeOnceHeard } from '../hostJoinGate';

/** A connection whose other end has not closed yet. */
const openSocket = () => new Duplex({ read() {}, write() {} });

describe('closing the connections of a session that ends', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('stays open until the other end has heard, so what gets lost is sent again', async () => {
        const socket = openSocket();
        const closed = vi.fn();
        const closing = closeOnceHeard([socket]).then(closed);
        await vi.advanceTimersByTimeAsync(900);
        expect(socket.destroyed).toBe(false);
        expect(closed).not.toHaveBeenCalled();

        socket.destroy();
        await closing;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('closes one whose other end never answers, and waits for no closed one', async () => {
        const silent = openSocket();
        const gone = openSocket().destroy();
        const closing = closeOnceHeard([silent, gone]);
        await vi.advanceTimersByTimeAsync(1_000);
        await closing;
        expect(silent.destroyed).toBe(true);
    });
});
