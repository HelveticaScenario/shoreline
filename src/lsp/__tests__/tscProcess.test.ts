import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    afterEach,
    beforeEach,
    expect,
    onTestFinished,
    test,
    vi,
} from 'vitest';
import { resolveTscExecutable } from '../tscExecutable';
import { openBridge, openFake, outcome, posixTest } from './tscFixtures';

vi.mock('node:child_process', async (importOriginal) => {
    const original = await importOriginal<typeof childProcess>();
    return { ...original, spawn: vi.fn(original.spawn) };
});

const REL = path.join(
    'node_modules',
    `@typescript/typescript-${process.platform}-${process.arch}`,
    'lib',
    process.platform === 'win32' ? 'tsc.exe' : 'tsc',
);

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-resolve-'));
});

afterEach(() => {
    fs.rmSync(dir, { force: true, recursive: true });
});

function plant(...parts: string[]): string {
    const file = path.join(dir, ...parts, REL);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
}

test('the copy unpacked beside the app wins over any folder above', () => {
    const unpacked = plant('resources', 'app.asar.unpacked');
    const above = plant();
    const bundle = path.join(dir, 'resources', 'app.asar', '.vite', 'build');
    expect(resolveTscExecutable(bundle, path.join(dir, 'resources'))).toBe(
        unpacked,
    );
    expect(resolveTscExecutable(bundle, path.join(dir, 'nowhere'))).toBe(above);
    expect(resolveTscExecutable(bundle, undefined)).toBe(above);
});

test('a copy inside the archive is not used', () => {
    plant('resources', 'app.asar');
    const bundle = path.join(dir, 'resources', 'app.asar', '.vite', 'build');
    expect(() => resolveTscExecutable(bundle, undefined)).toThrow('not found');
});

test('a copy in the current folder is not used', () => {
    plant('planted');
    const cwd = vi
        .spyOn(process, 'cwd')
        .mockReturnValue(path.join(dir, 'planted'));
    try {
        expect(() =>
            resolveTscExecutable(path.join(dir, 'bundle'), undefined),
        ).toThrow('not found');
    } finally {
        cwd.mockRestore();
    }
});

test('the development copy is found from the source folder', () => {
    expect(resolveTscExecutable()).toBe(
        path.resolve(import.meta.dirname, '../../..', REL),
    );
});

posixTest('tsc starts once file handles are free again', async () => {
    const program = openFake(`
        onMessage(({ id, method }) => {
            if (id !== undefined) send({ id, result: method });
        });
    `);
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        // What Node returns: no streams, and an error that comes later.
        const child = new EventEmitter();
        const error = new Error('spawn EMFILE');
        process.nextTick(() =>
            child.emit('error', Object.assign(error, { code: 'EMFILE' })),
        );
        return child as childProcess.ChildProcess;
    });
    const { bridge, statuses } = openBridge({
        executablePath: program.executable,
    });
    expect((await outcome(bridge.start())).message).toBe(
        'Too many files are open',
    );
    expect(await bridge.request('anything', {})).toBe('anything');
    expect(statuses.map(({ state }) => state)).toEqual([
        'restarting',
        'restarting',
        'ready',
    ]);
});

test.skipIf(process.platform === 'win32')(
    'tsc runs with a short temporary folder, a memory limit, and not as Electron',
    async () => {
        const program = openFake(`
            const { ELECTRON_RUN_AS_NODE, GOMEMLIMIT, TMPDIR } = process.env;
            log(JSON.stringify({ ELECTRON_RUN_AS_NODE, GOMEMLIMIT, TMPDIR }));
            onMessage(({ id, method }) => {
                if (id !== undefined) send({ id, result: method });
            });
        `);
        const { bridge } = openBridge({ executablePath: program.executable });
        vi.stubEnv('TMPDIR', `/private/var/folders/${'x'.repeat(50)}/T/`);
        vi.stubEnv('ELECTRON_RUN_AS_NODE', '1');
        onTestFinished(() => void vi.unstubAllEnvs());
        await bridge.start();
        expect(JSON.parse(program.log()[1])).toEqual({
            GOMEMLIMIT: '512MiB',
            TMPDIR: '/tmp',
        });
    },
);
