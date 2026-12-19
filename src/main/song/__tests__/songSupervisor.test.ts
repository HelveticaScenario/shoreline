import { describe, expect, test, vi } from 'vitest';
import type {
    MainToSongMessage,
    SongToMainMessage,
} from '../../../song/protocol';
import type { UtilityChildOptions } from '../../utilityChild';

const fake = vi.hoisted(() => ({
    options: null as unknown as UtilityChildOptions<
        MainToSongMessage,
        SongToMainMessage
    >,
    posted: [] as unknown[],
    start: vi.fn((): 'started' | 'running' | 'missing' => 'started'),
    shutdown: vi.fn(),
}));
vi.mock('../../utilityChild', () => ({
    UtilityChild: class {
        constructor(options: typeof fake.options) {
            fake.options = options;
        }
        start = fake.start;
        post = (msg: unknown) => fake.posted.push(msg);
        shutdown = fake.shutdown;
    },
}));

import { SongSupervisor } from '../songSupervisor';

describe('SongSupervisor', () => {
    test('starts the conductor on the first song and says why none can play', () => {
        const supervisor = new SongSupervisor(vi.fn(), vi.fn());
        expect(supervisor.unavailable()).toBeNull();
        expect(fake.start).toHaveBeenCalledTimes(1);
        fake.start.mockReturnValueOnce('missing');
        expect(supervisor.unavailable()).toBe(
            'Songs are unavailable: this build lacks their process.',
        );
        fake.options.hooks.failed(false);
        expect(supervisor.unavailable()).toBe(
            'Songs are unavailable: their process keeps failing.',
        );
    });

    test("passes the conductor's messages on, and tells of a lost process", () => {
        const message = vi.fn();
        const lost = vi.fn();
        const supervisor = new SongSupervisor(message, lost);
        fake.options.hooks.message({ runId: 1, type: 'ended' });
        expect(message).toHaveBeenCalledWith({ runId: 1, type: 'ended' });
        fake.options.hooks.exited();
        expect(lost).toHaveBeenCalledWith(
            'The song stopped: its process exited or froze.',
        );
        supervisor.post({ runId: 1, type: 'abort' });
        expect(fake.posted).toEqual([{ runId: 1, type: 'abort' }]);
        supervisor.shutdown();
        expect(fake.shutdown).toHaveBeenCalledWith({ type: 'shutdown' });
    });
});
