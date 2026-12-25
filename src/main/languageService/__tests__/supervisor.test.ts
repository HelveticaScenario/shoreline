import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { MAX_MISSED_PINGS, PING_INTERVAL_MS } from '../livenessPing';
import { forked } from './fakeElectron';
import {
    connect,
    entry,
    kills,
    latest,
    sender,
    server,
    setUpSupervisor,
    statuses,
    supervisor,
} from './supervisorHarness';

setUpSupervisor();

describe('connecting', () => {
    test('starts one server and gives each request its own port', () => {
        connect('a');
        connect('b');
        expect(forked).toHaveLength(1);
        expect(sender.portIds).toEqual(['a', 'b']);
        expect(
            latest()
                .of('portHandoff')
                .map((m) => m.clientId),
        ).toEqual(['a', 'b']);
    });

    test('a reload during the restart delay connects once', () => {
        connect('a');
        latest().start();
        latest().crash();
        connect('reload');
        vi.advanceTimersByTime(5000);
        expect(forked).toHaveLength(2);
        expect(sender.portIds).toEqual(['a', 'reload']);
        expect(latest().of('portHandoff')).toHaveLength(1);
    });

    test('a request made while the server has failed is answered after Retry', () => {
        entry.exists = false;
        connect('a');
        expect(server()).toBe('failed');
        expect(supervisor.status.message).toContain('missing');
        expect(sender.portIds).toEqual([]);

        entry.exists = true;
        connect('b');
        expect(forked).toHaveLength(0);
        supervisor.retry();
        expect(sender.portIds).toEqual(['b']);
    });

    test('a closed window gets no port', () => {
        connect('a');
        sender.destroyed = true;
        latest().crash();
        vi.advanceTimersByTime(100);
        expect(forked).toHaveLength(2);
        expect(sender.portIds).toEqual(['a']);
    });
});

describe('restarting', () => {
    test('a crash starts a new server and reconnects the window', () => {
        connect('a');
        latest().start();
        latest().crash();
        expect(server()).toBe('restarting');
        expect(supervisor.status.typeChecker).toBe('starting');
        vi.advanceTimersByTime(99);
        expect(forked).toHaveLength(1);
        vi.advanceTimersByTime(1);
        expect(forked).toHaveLength(2);
        expect(sender.portIds).toEqual(['a', 'reconnect']);
        latest().start();
        expect(supervisor.status).toEqual({
            message: undefined,
            server: 'ready',
            typeChecker: 'ready',
        });
    });

    test('it is restarting until the new server is ready', () => {
        connect('a');
        latest().start();
        for (const delay of [100, 500]) {
            latest().crash();
            expect(server()).toBe('restarting');
            vi.advanceTimersByTime(delay);
            expect(server()).toBe('restarting');
        }
        latest().ready();
        expect(server()).toBe('ready');
    });

    test('a fatal error is logged, and the exit that follows restarts it', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        connect('a');
        latest().start();
        latest().emit('error', 'FatalError', 'v8::Heap', '{"env":"SECRET"}');
        expect(error.mock.calls).toEqual([
            ['[shoreline-lsp] FatalError in v8::Heap'],
        ]);
        expect(forked).toHaveLength(1);
        latest().crash();
        vi.advanceTimersByTime(100);
        expect(forked).toHaveLength(2);
    });

    test('four crashes in a minute pause it until Retry', () => {
        connect('a');
        for (const delay of [100, 500, 2000]) {
            latest().crash();
            vi.advanceTimersByTime(delay);
        }
        expect(forked).toHaveLength(4);
        latest().crash();
        vi.advanceTimersByTime(120_000);
        expect(forked).toHaveLength(4);
        expect(server()).toBe('failed');
        expect(supervisor.status.message).toBe(
            'The language server keeps crashing.',
        );

        supervisor.retry();
        expect(forked).toHaveLength(5);
        expect(sender.portIds.at(-1)).toBe('reconnect');
    });

    test('Retry right after four crashes forgets them', () => {
        connect('a');
        for (const delay of [100, 500, 2000]) {
            latest().crash();
            vi.advanceTimersByTime(delay);
        }
        latest().crash();
        expect(server()).toBe('failed');
        supervisor.retry();
        latest().crash();
        expect(server()).toBe('restarting');
    });

    test('crashes more than a minute apart never pause it', () => {
        connect('a');
        for (let i = 0; i < 8; i++) {
            latest().crash();
            vi.advanceTimersByTime(61_000);
            latest().start();
        }
        expect(server()).toBe('ready');
    });

    test('Retry during the restart delay starts one server', () => {
        connect('a');
        latest().crash();
        supervisor.retry();
        vi.advanceTimersByTime(5000);
        expect(forked).toHaveLength(2);
        expect(sender.portIds).toEqual(['a', 'reconnect']);
    });

    test('Retry with a live server restarts its type checker', () => {
        connect('a');
        latest().start();
        latest().typeChecker('paused', null, 'tsc keeps crashing');
        expect(statuses.at(-1)).toEqual({
            message: 'tsc keeps crashing',
            server: 'ready',
            typeChecker: 'paused',
        });
        supervisor.retry();
        expect(latest().of('retryTypeChecker')).toHaveLength(1);
        expect(forked).toHaveLength(1);
    });

    test("a crash clears a paused type checker's message", () => {
        connect('a');
        latest().start();
        latest().typeChecker('paused', null, 'tsc keeps crashing');
        latest().crash();
        expect(supervisor.status).toEqual({
            message: undefined,
            server: 'restarting',
            typeChecker: 'starting',
        });
    });

    test('is not started again while the app quits', () => {
        connect('a');
        supervisor.shutdown();
        connect('b');
        supervisor.retry();
        expect(forked).toHaveLength(1);
    });

    test('its output is logged', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        connect('a');
        latest().stdout.emit('data', Buffer.from('out\n'));
        latest().stderr.emit('data', Buffer.from('err\n'));
        expect(error.mock.calls).toEqual([
            ['[shoreline-lsp]', 'out'],
            ['[shoreline-lsp]', 'err'],
        ]);
    });

    test('a late message from a dead server changes nothing', () => {
        connect('a');
        const dead = latest();
        dead.crash();
        vi.advanceTimersByTime(100);
        dead.start();
        expect(supervisor.status).toMatchObject({
            server: 'restarting',
            typeChecker: 'starting',
        });
    });
});

describe('a stuck server', () => {
    const missEveryPing = () =>
        vi.advanceTimersByTime(PING_INTERVAL_MS * (MAX_MISSED_PINGS + 1));

    test('is killed and restarted', () => {
        connect('a');
        latest().start();
        latest().answersPings = false;
        missEveryPing();
        expect(kills).toContainEqual([1000, 'SIGKILL']);
        vi.advanceTimersByTime(100);
        expect(forked).toHaveLength(2);
        expect(sender.portIds).toEqual(['a', 'reconnect']);
    });

    test('is not killed when a late answer follows a newer one', () => {
        connect('a');
        latest().start();
        latest().answersPings = false;
        vi.advanceTimersByTime(PING_INTERVAL_MS * 2);
        latest().send({ id: 2, type: 'pong' });
        latest().send({ id: 1, type: 'pong' });
        vi.advanceTimersByTime(PING_INTERVAL_MS * MAX_MISSED_PINGS);
        expect(kills).toEqual([]);
        expect(forked).toHaveLength(1);
    });

    test('is killed when it never starts', () => {
        connect('a');
        latest().answersPings = false;
        missEveryPing();
        vi.advanceTimersByTime(100);
        expect(forked).toHaveLength(2);
    });

    test.each<[string, () => void]>([
        ['never starts', () => {}],
        ['starts', () => latest().start()],
    ])(
        'that %s and hangs four times in a row waits for Retry',
        (_name, act) => {
            const hang = () => {
                act();
                latest().answersPings = false;
                missEveryPing();
            };
            connect('a');
            for (const delay of [100, 500, 2000]) {
                hang();
                vi.advanceTimersByTime(delay);
            }
            expect(forked).toHaveLength(4);
            hang();
            vi.advanceTimersByTime(3_600_000);
            expect(forked).toHaveLength(4);
            expect(server()).toBe('failed');
            expect(supervisor.status.message).toBe(
                'The language server keeps freezing.',
            );

            supervisor.retry();
            expect(forked).toHaveLength(5);
            latest().start();
            expect(server()).toBe('ready');
        },
    );

    test('that hangs once and then crashes is reported as crashing', () => {
        connect('a');
        latest().answersPings = false;
        missEveryPing();
        for (const delay of [100, 500, 2000]) {
            vi.advanceTimersByTime(delay);
            latest().crash();
        }
        expect(supervisor.status).toMatchObject({
            message: 'The language server keeps crashing.',
            server: 'failed',
        });
    });

    test('that hangs now and then is always restarted', () => {
        connect('a');
        for (let i = 0; i < 8; i++) {
            latest().start();
            latest().answersPings = false;
            missEveryPing();
            vi.advanceTimersByTime(301_000);
        }
        latest().start();
        expect(forked).toHaveLength(9);
        expect(server()).toBe('ready');
    });

    test('is left alone once it answers', () => {
        connect('a');
        latest().start();
        latest().answersPings = false;
        vi.advanceTimersByTime(PING_INTERVAL_MS * MAX_MISSED_PINGS);
        latest().send({ id: MAX_MISSED_PINGS, type: 'pong' });
        latest().answersPings = true;
        vi.advanceTimersByTime(PING_INTERVAL_MS * 10);
        expect(forked).toHaveLength(1);
        expect(kills).toEqual([]);
    });
});

describe('a dead server', () => {
    const sessionDirIn = (prefix: string) =>
        fs.mkdtempSync(path.join(os.tmpdir(), prefix));

    test('leaves no type checker behind', () => {
        connect('a');
        latest().start();
        latest().crash();
        expect(kills).toEqual([[4242, 'SIGKILL']]);
    });

    test("that dies before its type checker starts leaves the last one's alone", () => {
        connect('a');
        latest().start();
        latest().crash();
        vi.advanceTimersByTime(100);
        latest().crash();
        expect(kills).toEqual([[4242, 'SIGKILL']]);
    });

    test('whose type checker has already exited is restarted', () => {
        vi.spyOn(process, 'kill').mockImplementation(() => {
            throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        });
        connect('a');
        latest().start();
        latest().crash();
        vi.advanceTimersByTime(100);
        expect(forked).toHaveLength(2);
    });

    test('whose type checker already stopped kills no process', () => {
        connect('a');
        latest().start();
        latest().typeChecker('restarting', null);
        latest().crash();
        expect(kills).toEqual([]);
    });

    test('never deletes a folder it did not make', () => {
        connect('a');
        const dir = sessionDirIn('someone-elses-');
        latest().ready(dir);
        supervisor.shutdown();
        expect(fs.existsSync(dir)).toBe(true);
        fs.rmdirSync(dir);
    });

    test('that was shut down is not restarted', () => {
        connect('a');
        const dir = sessionDirIn('shoreline-lsp-');
        latest().ready(dir);
        latest().typeChecker('ready', 4242);
        supervisor.shutdown();
        expect(latest().of('shutdown')).toHaveLength(1);
        expect(kills).toEqual([[4242, 'SIGKILL']]);
        expect(fs.existsSync(dir)).toBe(false);
        vi.advanceTimersByTime(5000);
        expect(latest().killed).toBe(true);
        latest().crash();
        vi.advanceTimersByTime(5000);
        expect(forked).toHaveLength(1);
    });
});
