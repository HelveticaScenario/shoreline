/**
 * An Electron `utilityProcess` the app keeps running: forked from an entry
 * beside the main bundle, its output drained to the log, pinged for liveness,
 * and restarted after a crash or a hang until it fails too often.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import { RestartLimit } from '../shared/restartLimit';
import { LivenessPing } from './languageService/livenessPing';
import { killProcess } from './languageService/orphans';

/** A process's answer to the liveness ping `id`. */
export interface Pong {
    type: 'pong';
    id: number;
}

/** What the owner of a utility process hears of it. */
export interface UtilityChildHooks<Out> {
    /** A message from the running process, past its pongs. */
    message(msg: Exclude<Out, Pong>): void;
    /** The running process exited or was killed, before any restart is planned. */
    exited(): void;
    /** It will restart after a wait, at the end of which `restartDue` is called to start it. */
    restarting(): void;
    restartDue(): void;
    /** It failed too often to restart: `hung` when it kept freezing. */
    failed(hung: boolean): void;
}

export interface UtilityChildOptions<In, Out> {
    /** The process's service name, which labels its log lines too. */
    serviceName: string;
    /** The bundled entry, beside the main bundle. */
    entryFile: string;
    /** The waits before each restart that recent failures allow. */
    restartWaitsMs: readonly number[];
    ping: (id: number) => In;
    hooks: UtilityChildHooks<Out>;
}

/** How long a process asked to shut down gets before it is killed. */
const SHUTDOWN_GRACE_MS = 500;

const isPong = (msg: unknown): msg is Pong =>
    (msg as { type?: unknown } | null)?.type === 'pong';

export class UtilityChild<In, Out extends { type: string }> {
    private child: UtilityProcess | null = null;
    private shuttingDown = false;
    private hung = false;
    private restartTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly restarts: RestartLimit;
    private readonly liveness: LivenessPing;

    constructor(private readonly options: UtilityChildOptions<In, Out>) {
        this.restarts = new RestartLimit(options.restartWaitsMs);
        this.liveness = new LivenessPing(
            (id) => this.post(options.ping(id)),
            () => this.killStuck(),
        );
    }

    /** The bundled entry's path. */
    get entryPath(): string {
        return path.join(__dirname, this.options.entryFile);
    }

    get running(): boolean {
        return this.child !== null;
    }

    /**
     * Forks the process unless it runs or the app is quitting. `started` when
     * it forked, `missing` when the build lacks its entry.
     */
    start(): 'started' | 'running' | 'missing' {
        if (this.child || this.shuttingDown) {
            return 'running';
        }
        this.cancelRestart();
        if (!fs.existsSync(this.entryPath)) {
            return 'missing';
        }
        const { hooks, serviceName } = this.options;
        const child = utilityProcess.fork(this.entryPath, [], {
            serviceName,
            stdio: 'pipe',
        });
        this.child = child;
        this.hung = false;
        this.liveness.start();

        // Unread output fills its pipe, which would block the process.
        for (const stream of [child.stdout, child.stderr]) {
            stream?.on('data', (chunk: Buffer) => {
                const text = chunk.toString('utf8').trim();
                if (text) {
                    console.error(`[${serviceName}]`, text);
                }
            });
        }
        child.on('message', (raw: unknown) => {
            if (this.child !== child) {
                return;
            }
            if (isPong(raw)) {
                this.liveness.answer(raw.id);
            } else {
                hooks.message(raw as Exclude<Out, Pong>);
            }
        });
        // Without a listener, a fatal error in the process throws in Main. The
        // report is left out because it lists the environment variables.
        child.on('error', (type, location) => {
            console.error(`[${serviceName}] ${type} in ${location}`);
        });
        child.on('exit', (code) => {
            if (this.child === child) {
                console.warn(`[${serviceName}] exited (code ${code})`);
                this.child = null;
                this.liveness.stop();
                hooks.exited();
                this.scheduleRestart();
            }
        });
        return 'started';
    }

    post(msg: In, transfer?: Electron.MessagePortMain[]): void {
        this.child?.postMessage(msg, transfer);
    }

    /** Lets a process that failed too often start again. */
    resetRestarts(): void {
        this.restarts.reset();
    }

    /**
     * Asks the process to quit with `goodbye`, killing it if it lingers, and
     * starts no other. Returns whether one was running.
     */
    shutdown(goodbye: In): boolean {
        this.shuttingDown = true;
        this.cancelRestart();
        this.liveness.stop();
        const child = this.child;
        if (!child) {
            return false;
        }
        this.post(goodbye);
        this.child = null;
        setTimeout(() => child.kill(), SHUTDOWN_GRACE_MS);
        return true;
    }

    private killStuck(): void {
        console.warn(
            `[${this.options.serviceName}] stopped answering; restarting it`,
        );
        this.hung = true;
        const pid = this.child?.pid;
        if (pid === undefined) {
            this.child?.kill();
        } else {
            killProcess(pid);
        }
    }

    private scheduleRestart(): void {
        const { hooks } = this.options;
        const delay = this.restarts.delayAfter(this.hung ? 'hang' : 'crash');
        if (delay === null) {
            hooks.failed(this.hung);
            return;
        }
        hooks.restarting();
        this.restartTimer = setTimeout(() => hooks.restartDue(), delay);
    }

    private cancelRestart(): void {
        if (this.restartTimer) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
    }
}
