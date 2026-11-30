#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { api } from '@electron-forge/core';
import { requestAppRestart } from '@electron-forge/core-utils/restart';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SHUTDOWN_TIMEOUT_MS = 3000;

function parseArgs(argv) {
    const args = [];
    let enableLogging = false;
    const ddIndex = argv.indexOf('--');
    const ownArgs = ddIndex === -1 ? argv : argv.slice(0, ddIndex);
    const passthrough = ddIndex === -1 ? [] : argv.slice(ddIndex + 1);

    for (const arg of ownArgs) {
        if (arg === '--inspect-electron') {
            // Pass via `args` rather than Forge's `inspect` option, which
            // prepends `--inspect` again on every restart.
            args.push('--inspect');
        } else if (arg === '--inspect-brk-electron') {
            args.push('--inspect-brk');
        } else if (arg === '--enable-logging') {
            enableLogging = true;
        }
    }
    args.push(...passthrough);
    return { args, enableLogging };
}

const cliOpts = parseArgs(process.argv.slice(2));

// Name the dev Electron.app after this checkout before launching it.
execFileSync(
    process.execPath,
    [join(ROOT, 'scripts', 'patch-electron-plist.mjs')],
    {
        stdio: 'inherit',
    },
);

// Electron connects to this socket (a named pipe on Windows) to ask for a
// main-process restart.
const RESTART_SOCKET =
    process.platform === 'win32'
        ? `\\\\.\\pipe\\shoreline-dev-restart-${process.pid}`
        : join(tmpdir(), `shoreline-dev-restart-${process.pid}.sock`);
process.env.DEV_RESTART_SOCKET = RESTART_SOCKET;

const restartServer = createServer((socket) => {
    socket.resume();
    socket.on('error', () => {});
    console.log('[dev] Restart requested, restarting Electron...');
    requestAppRestart();
});
restartServer.on('error', (err) => {
    console.warn(`[dev] Restart socket unavailable: ${err.message}`);
});

// A Unix socket file outlives a wrapper that was killed outright, and its path
// repeats whenever the PID is reused.
function removeSocket() {
    if (process.platform !== 'win32') {
        rmSync(RESTART_SOCKET, { force: true });
    }
}
removeSocket();
restartServer.listen(RESTART_SOCKET);

let currentChild = null;
let shutdownSignal = null;

function finish(exitCode) {
    restartServer.close();
    removeSocket();
    // VitePlugin's process 'exit' handler stops its watch subprocesses and
    // closes the Vite dev server synchronously on exit.
    process.exit(exitCode);
}

function killAndWait(child, signal) {
    const timer = setTimeout(() => {
        try {
            child.kill('SIGKILL');
        } catch {
            // Child already exited.
        }
        finish(0);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    child.prependOnceListener('exit', () => {
        clearTimeout(timer);
        finish(0);
    });
    child.kill(signal);
}

function shutdown(signal) {
    if (shutdownSignal) return;
    shutdownSignal = signal;
    restartServer.close();
    removeSocket();

    if (!currentChild) {
        finish(0);
        return;
    }
    if (currentChild.restarted) {
        // A restart is in flight; let onRestart kill the replacement when it
        // arrives, bounded by the timeout.
        const timer = setTimeout(() => finish(0), SHUTDOWN_TIMEOUT_MS);
        timer.unref();
        return;
    }
    if (currentChild.exitCode !== null || currentChild.signalCode !== null) {
        finish(0);
        return;
    }
    killAndWait(currentChild, signal);
}

const onSigint = () => shutdown('SIGINT');
const onSigterm = () => shutdown('SIGTERM');
process.on('SIGINT', onSigint);
process.on('SIGTERM', onSigterm);
process.on('exit', removeSocket);

// Manual `rs` command from terminal stdin (forwarded by concurrently).
process.stdin.on('data', (data) => {
    if (data.toString().trim() === 'rs') {
        requestAppRestart();
    }
});
process.stdin.on('error', () => {});

// interactive: false keeps plain stdio under concurrently (no Ink TUI) while
// still registering the restart handler for requestAppRestart().
const spawned = await api.start({
    dir: ROOT,
    interactive: false,
    args: cliOpts.args,
    enableLogging: cliOpts.enableLogging,
});

// VitePlugin registers its own SIGINT listener that calls process.exit(0)
// immediately; keep only ours so Electron finishes will-quit before exit.
for (const listener of process.listeners('SIGINT')) {
    if (listener !== onSigint) {
        process.removeListener('SIGINT', listener);
    }
}

await new Promise(() => {
    const track = (child) => {
        currentChild = child;
        if (shutdownSignal) {
            if (child.exitCode === null && child.signalCode === null) {
                killAndWait(child, shutdownSignal);
            } else {
                finish(0);
            }
            return;
        }
        if (child.exitCode !== null || child.signalCode !== null) {
            if (!child.restarted) {
                finish(child.exitCode ?? (child.signalCode ? 1 : 0));
            }
            return;
        }
        const onExit = (code, signal) => {
            if (child.restarted) return;
            child.removeListener('exit', onExit);
            child.removeListener('restarted', onRestart);
            if (shutdownSignal) return;
            finish(code ?? (signal ? 1 : 0));
        };
        const onRestart = (newChild) => {
            child.removeListener('exit', onExit);
            child.removeListener('restarted', onRestart);
            track(newChild);
        };
        // Prepend ahead of VitePlugin's postStart exit listener, which exits 0
        // unconditionally and would otherwise swallow non-zero crashes.
        child.prependListener('exit', onExit);
        child.on('restarted', onRestart);
    };
    track(spawned);
});
