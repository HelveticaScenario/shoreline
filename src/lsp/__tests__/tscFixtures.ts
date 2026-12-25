import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import type { TypeCheckerState } from '../../shared/languageTooling';
import { SessionDirectory } from '../sessionDir';
import { TscBridge, type TscBridgeOptions } from '../tscBridge';
import { TscProcess } from '../tscProcess';

/** What a test sees of one bridge. */
export interface BridgeFixture {
    bridge: TscBridge;
    session: SessionDirectory;
    statuses: { state: TypeCheckerState; message?: string }[];
    /** How often answers may have become better. */
    recoveryCount(): number;
    /** Resolves the next time answers may be better than before. */
    nextRecovery(): Promise<void>;
    dispose(): Promise<void>;
}

export function createBridge(
    options: Partial<TscBridgeOptions> = {},
): BridgeFixture {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-bridge-'));
    const session = new SessionDirectory(undefined, tempDir);
    const statuses: BridgeFixture['statuses'] = [];
    let recoveries: (() => void)[] = [];
    let recoveryCount = 0;
    const bridge = new TscBridge({
        beforeSpawn: () => session.restore(),
        onRecovered() {
            recoveryCount++;
            const waiting = recoveries;
            recoveries = [];
            waiting.forEach((resolve) => resolve());
        },
        onStatus: (state, message) => statuses.push({ message, state }),
        rootDir: session.paths.root,
        rootUri: session.paths.rootUri,
        ...options,
    });
    return {
        bridge,
        async dispose() {
            await bridge.dispose();
            fs.rmSync(tempDir, { force: true, recursive: true });
        },
        nextRecovery: () =>
            new Promise((resolve) => {
                recoveries.push(resolve);
            }),
        recoveryCount: () => recoveryCount,
        session,
        statuses,
    };
}

/** A bridge that the end of the test disposes. */
export function openBridge(options?: Partial<TscBridgeOptions>): BridgeFixture {
    const fixture = createBridge(options);
    onTestFinished(() => fixture.dispose());
    return fixture;
}

/**
 * A test that runs a stand-in tsc or freezes tsc. Neither works on Windows:
 * the stand-in is a shell script, and Windows has no SIGSTOP.
 */
export const posixTest = test.skipIf(process.platform === 'win32');

/** A program standing in for tsc: `body` runs with its helpers in scope. */
export function fakeTsc(body: string): {
    executable: string;
    log(): string[];
    /** Writes an empty file beside the program. */
    write(name: string): void;
    remove(): void;
} {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-fake-tsc-'));
    const executable = path.join(dir, 'tsc');
    const program = path.join(dir, 'tsc.cjs');
    const logFile = path.join(dir, 'log');
    fs.writeFileSync(logFile, '');
    // Node's own path may hold a space, which a `#!` line cannot.
    fs.writeFileSync(
        executable,
        `#!/bin/sh\nexec "${process.execPath}" "${program}" "$@"\n`,
        { mode: 0o755 },
    );
    fs.writeFileSync(
        program,
        `const fs = require('node:fs');
const net = require('node:net');
const log = (line) => fs.appendFileSync(${JSON.stringify(logFile)}, line + '\\n');
const writeTo = (stream, message) => {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    stream.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body);
};
const readFrom = (stream, handler) => {
    let input = '';
    stream.on('data', (chunk) => {
        input += chunk;
        while (true) {
            const header = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(input);
            if (!header || input.length < header[0].length + Number(header[1])) return;
            const end = header[0].length + Number(header[1]);
            handler(JSON.parse(input.slice(header[0].length, end)));
            input = input.slice(end);
        }
    });
};
const send = (message) => writeTo(process.stdout, message);
const onMessage = (handler) => readFrom(process.stdin, handler);
/** Answers the API request \`id\` with a session that greets its client. */
let apiSocket;
let answerApi = () => ({ caseSensitivity: 'sensitive', currentDirectory: '/' });
const openApi = (id) => {
    const pipe = \`\${__dirname}/\${process.pid}-\${id}.sock\`;
    net.createServer((socket) => {
        apiSocket = socket;
        readFrom(socket, (message) => {
            const result = answerApi(message);
            if (result) writeTo(socket, { id: message.id, result });
        });
    }).listen(pipe, () => send({ id, result: { pipe } }));
};
log('started');
${body}
`,
    );
    return {
        executable,
        log: () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean),
        remove: () => fs.rmSync(dir, { force: true, recursive: true }),
        write: (name) => fs.writeFileSync(path.join(dir, name), ''),
    };
}

/** A stand-in for tsc that the end of the test removes. */
export function openFake(body: string): ReturnType<typeof fakeTsc> {
    const program = fakeTsc(body);
    onTestFinished(() => program.remove());
    return program;
}

/**
 * The code `promise` rejected with: null when it resolved, undefined when its
 * error has none.
 */
export async function outcome(promise: Promise<unknown>): Promise<{
    code: number | null | undefined;
    message: string | undefined;
}> {
    const error = await promise.then(
        () => null,
        (err: Error & { code?: number }) => err,
    );
    return { code: error && error.code, message: error?.message };
}

/** Records every notification sent to any tsc, while `run` runs. */
export async function recordNotifications(
    run: () => Promise<void>,
): Promise<{ method: string; uri?: string; pid?: number }[]> {
    const notify = vi.spyOn(TscProcess.prototype, 'notify');
    try {
        await run();
        return notify.mock.calls.map(([method, params], i) => ({
            method,
            pid: (notify.mock.contexts[i] as TscProcess).pid,
            uri: (params as { textDocument?: { uri: string } } | null)
                ?.textDocument?.uri,
        }));
    } finally {
        notify.mockRestore();
    }
}

export function killTsc(bridge: TscBridge): void {
    process.kill(bridge.pid!, 'SIGKILL');
}

/**
 * Stops tsc where it is, so that whatever is asked next stays unanswered.
 * Resolves once every thread has stopped: a signal only asks for the stop,
 * and a thread still running may yet answer.
 */
export async function freezeTsc(bridge: TscBridge): Promise<void> {
    const pid = bridge.pid!;
    process.kill(pid, 'SIGSTOP');
    await vi.waitFor(
        () => {
            const stat = execFileSync(
                'ps',
                ['-o', 'stat=', '-p', String(pid)],
                {
                    encoding: 'utf8',
                },
            );
            if (!stat.trim().startsWith('T')) {
                throw new Error(
                    `tsc ${pid} is not stopped yet (${stat.trim()})`,
                );
            }
        },
        { interval: 5, timeout: 5_000 },
    );
}

export async function errorsOf(
    { bridge }: BridgeFixture,
    uri: string,
): Promise<string[]> {
    const report = await bridge.request<{ items: { message: string }[] }>(
        'textDocument/diagnostic',
        { textDocument: { uri } },
    );
    return report.items.map(({ message }) => message);
}

export const MISSPELLED = 'export {};\nnoSuchName;\n';
export const NO_SUCH_NAME = ["Cannot find name 'noSuchName'."];

/** How long the bridge waits before each restart, until it pauses. */
export const WAITS_MS = [100, 500, 2000, 2000, 2000];

/** Fakes the clock, so the bridge's waits pass only when the test says. */
export function useFakeClock(): void {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
}
