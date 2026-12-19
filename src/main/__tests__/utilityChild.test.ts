import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/** A forked process as the test drives it. */
class FakeProcess extends EventEmitter {
    readonly posted: unknown[] = [];
    readonly stdout = new EventEmitter();
    readonly stderr = new EventEmitter();
    readonly pid = undefined;
    kill = vi.fn(() => this.emit('exit', 1));
    postMessage(msg: unknown): void {
        this.posted.push(msg);
    }
}

const forked = vi.hoisted(() => [] as unknown[]);
vi.mock('electron', () => ({
    utilityProcess: {
        fork: () => {
            const process = new FakeProcess();
            forked.push(process);
            return process;
        },
    },
}));

import { PING_INTERVAL_MS } from '../languageService/livenessPing';
import { UtilityChild, type UtilityChildHooks } from '../utilityChild';

type In = { type: 'ping'; id: number } | { type: 'work'; n: number };
type Out = { type: 'pong'; id: number } | { type: 'done'; n: number };

const processes = () => forked as FakeProcess[];

function child(entryFile = 'utilityChild.ts') {
    const hooks = {
        exited: vi.fn(),
        failed: vi.fn(),
        message: vi.fn(),
        restartDue: vi.fn(),
        restarting: vi.fn(),
    } satisfies UtilityChildHooks<Out>;
    const utility = new UtilityChild<In, Out>({
        entryFile,
        hooks,
        ping: (id) => ({ id, type: 'ping' }),
        restartWaitsMs: [100, 500],
        serviceName: 'test-child',
    });
    hooks.restartDue.mockImplementation(() => utility.start());
    return { hooks, utility };
}

beforeEach(() => {
    forked.length = 0;
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('UtilityChild', () => {
    test('says when the build lacks its entry, and forks once otherwise', () => {
        expect(child('missing-entry.mjs').utility.start()).toBe('missing');
        const { utility } = child();
        expect(utility.start()).toBe('started');
        expect(utility.start()).toBe('running');
        expect(processes()).toHaveLength(1);
    });

    test('passes messages on, answering pongs itself', () => {
        const { hooks, utility } = child();
        utility.start();
        const [proc] = processes();
        vi.advanceTimersByTime(PING_INTERVAL_MS);
        expect(proc.posted).toEqual([{ id: 1, type: 'ping' }]);
        proc.emit('message', { id: 1, type: 'pong' });
        proc.emit('message', { n: 2, type: 'done' });
        expect(hooks.message.mock.calls).toEqual([[{ n: 2, type: 'done' }]]);
    });

    test('restarts after a crash, a message of the old process going nowhere', () => {
        const { hooks, utility } = child();
        utility.start();
        const [first] = processes();
        first.emit('exit', 1);
        expect(hooks.exited).toHaveBeenCalledTimes(1);
        expect(hooks.restarting).toHaveBeenCalledTimes(1);
        expect(utility.running).toBe(false);
        vi.advanceTimersByTime(100);
        expect(processes()).toHaveLength(2);
        first.emit('message', { n: 1, type: 'done' });
        first.emit('exit', 1);
        expect(hooks.message).not.toHaveBeenCalled();
        expect(hooks.exited).toHaveBeenCalledTimes(1);
        utility.post({ n: 3, type: 'work' });
        expect(processes()[1].posted).toEqual([{ n: 3, type: 'work' }]);
    });

    test('kills a process that stops answering, and gives up after too many failures', () => {
        const { hooks, utility } = child();
        utility.start();
        vi.advanceTimersByTime(PING_INTERVAL_MS * 4);
        expect(processes()[0].kill).toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        processes()[1].emit('exit', 1);
        vi.advanceTimersByTime(500);
        processes()[2].emit('exit', 1);
        expect(hooks.failed).toHaveBeenCalledWith(false);
        expect(processes()).toHaveLength(3);
    });

    test('shuts down with a goodbye, kills a lingering process, and starts none after', () => {
        const { hooks, utility } = child();
        utility.start();
        const [proc] = processes();
        expect(utility.shutdown({ n: 0, type: 'work' })).toBe(true);
        expect(proc.posted.at(-1)).toEqual({ n: 0, type: 'work' });
        vi.advanceTimersByTime(500);
        expect(proc.kill).toHaveBeenCalled();
        expect(hooks.exited).not.toHaveBeenCalled();
        expect(utility.start()).toBe('running');
        expect(processes()).toHaveLength(1);
    });
});
