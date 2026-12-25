import { describe, expect, test, vi } from 'vitest';
import type { TranspileResult } from '@shoreline/lang';
import { COMPILE_TIMEOUT_MS } from '../compileRequests';
import { forked } from './fakeElectron';
import {
    OK_RESULT,
    compile,
    connect,
    entry,
    latest,
    server,
    setUpSupervisor,
    supervisor,
} from './supervisorHarness';

setUpSupervisor();

/** The requests the latest server has. */
const requests = () => latest().of('compileForRuntime');

/** Answers the request a server was sent `index`th. */
function answer(index = 0, result: TranspileResult = OK_RESULT): void {
    latest().send({
        requestId: requests()[index].requestId,
        result,
        type: 'compileForRuntimeResult',
    });
}

/** Lets a server that stopped be replaced by one that is ready. */
function restart(): void {
    vi.advanceTimersByTime(2000);
    latest().ready();
}

const unavailable = (reason: string) => ({
    reason: expect.stringContaining(reason),
    status: 'unavailable',
});

test('a compile is passed on and answered', async () => {
    connect('a');
    latest().ready();
    const result = supervisor.compileForRuntime({
        source: 'x',
        uri: 'file:///a.sl',
    });
    expect(requests()).toMatchObject([{ source: 'x', uri: 'file:///a.sl' }]);
    answer();
    await expect(result).resolves.toBe(OK_RESULT);
});

describe('a compile waits', () => {
    test.each<[string, () => void]>([
        ['with no server yet', () => {}],
        ['while the server starts', () => connect('a')],
        [
            'while the server restarts',
            () => {
                connect('a');
                latest().ready();
                latest().crash();
            },
        ],
        [
            'while a server that crashed is starting again',
            () => {
                connect('a');
                latest().ready();
                latest().crash();
                vi.advanceTimersByTime(100);
            },
        ],
    ])('%s', async (_name, arrange) => {
        arrange();
        const result = compile();
        expect(forked.flatMap((c) => c.of('compileForRuntime'))).toEqual([]);
        restart();
        expect(requests()).toHaveLength(1);
        answer();
        await expect(result).resolves.toBe(OK_RESULT);
    });

    test('until the new server has the declarations', () => {
        void compile();
        latest().ready();
        const types = latest().posted.map(({ type }) => type);
        expect(types.indexOf('declarationsUpdated')).toBeLessThan(
            types.indexOf('compileForRuntime'),
        );
    });

    test('as long as the delay before a restart', () => {
        connect('a');
        latest().ready();
        latest().crash();
        void compile();
        expect(forked).toHaveLength(1);
        vi.advanceTimersByTime(99);
        expect(forked).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(forked).toHaveLength(2);
    });

    test.each<[string, string, () => void]>([
        ['that never starts', 'too long to start', () => connect('a')],
        [
            'that never answers',
            'too long to answer',
            () => {
                connect('a');
                latest().ready();
            },
        ],
    ])('for a server %s only so long', async (_name, reason, arrange) => {
        arrange();
        const result = compile();
        vi.advanceTimersByTime(COMPILE_TIMEOUT_MS);
        await expect(result).resolves.toEqual(unavailable(reason));
    });

    test('and the next does too after one gave up', async () => {
        connect('a');
        latest().ready();
        void compile();
        vi.advanceTimersByTime(COMPILE_TIMEOUT_MS);
        const next = compile();
        expect(requests()).toHaveLength(2);
        answer(0);
        answer(1);
        await expect(next).resolves.toBe(OK_RESULT);
    });
});

describe('a server that stops', () => {
    test('hands its compiles to the next', async () => {
        connect('a');
        latest().ready();
        const results = [compile(), compile()];
        latest().crash();
        restart();
        expect(requests()).toHaveLength(2);
        answer(0);
        answer(1);
        await expect(Promise.all(results)).resolves.toEqual([
            OK_RESULT,
            OK_RESULT,
        ]);
    });

    test('twice fails what it compiled both times, and nothing else', async () => {
        connect('a');
        latest().ready();
        const first = compile();
        latest().crash();
        restart();
        const second = compile();
        latest().crash();
        await expect(first).resolves.toEqual(unavailable('stopped twice'));
        restart();
        expect(requests()).toHaveLength(1);
        answer();
        await expect(second).resolves.toBe(OK_RESULT);
    });

    test('before it is ready does not count against what waits for it', async () => {
        connect('a');
        const result = compile();
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().crash();
        restart();
        latest().crash();
        expect(server()).toBe('restarting');
        restart();
        answer();
        await expect(result).resolves.toBe(OK_RESULT);
    });

    test('answering is noticed in time to compile on another', async () => {
        connect('a');
        latest().ready();
        latest().answersPings = false;
        const result = compile();
        vi.advanceTimersByTime(20_000);
        expect(server()).toBe('restarting');
        restart();
        answer();
        await expect(result).resolves.toBe(OK_RESULT);
    });
});

describe('a server that has failed', () => {
    function fail(): void {
        connect('a');
        for (const delay of [100, 500, 2000]) {
            latest().crash();
            vi.advanceTimersByTime(delay);
        }
        latest().crash();
        expect(server()).toBe('failed');
    }

    test('ends what waits, and answers later compiles at once', async () => {
        connect('a');
        const waiting = compile();
        fail();
        await expect(waiting).resolves.toEqual(unavailable('keeps crashing'));
        await expect(compile()).resolves.toEqual(unavailable('keeps crashing'));
    });

    test('compiles again after Retry', async () => {
        fail();
        supervisor.retry();
        const result = compile();
        latest().ready();
        answer();
        await expect(result).resolves.toBe(OK_RESULT);
    });

    test('because it is missing says so at once', async () => {
        entry.exists = false;
        await expect(compile()).resolves.toEqual(
            unavailable('missing from this build'),
        );
    });
});

describe('a compile that is cancelled', () => {
    test.each<[string, () => void]>([
        ['waiting for a server', () => connect('a')],
        [
            'that a server has',
            () => {
                connect('a');
                latest().ready();
            },
        ],
    ])('%s ends at once, and no server gets it', async (_name, arrange) => {
        arrange();
        const run = new AbortController();
        const result = supervisor.compileForRuntime(
            { source: 'a' },
            run.signal,
        );
        run.abort();
        await expect(result).resolves.toEqual(unavailable('cancelled'));
        latest().crash();
        restart();
        expect(requests()).toEqual([]);
    });
});

test('quitting ends every compile', async () => {
    connect('a');
    latest().ready();
    const result = compile();
    supervisor.shutdown();
    await expect(result).resolves.toEqual(unavailable('quitting'));
    await expect(compile()).resolves.toEqual(unavailable('quitting'));
});
