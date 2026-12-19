import * as vm from 'node:vm';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';
import { EMIT_AHEAD, type CueRef, type SongToMainMessage } from './protocol';

/** How long the script may run between two awaits. */
const SYNC_TIMEOUT_MS = 500;

const SCRIPT_FILE = 'song.js';

/**
 * The song API inside the run's context, so the promises the script awaits
 * belong to it and their continuations run in its own microtask queue,
 * under the timeout.
 */
const API_SOURCE = `(host) => {
    globalThis.exports = {};
    globalThis.module = { exports: globalThis.exports };
    globalThis.scope = (...slots) => host.scope(slots);
    globalThis.cue = (ref, options) => {
        const cued = new Promise((resolve, reject) =>
            host.cue(ref, options, resolve, reject),
        );
        // An abort rejects every cue; one the script never awaited stays quiet.
        cued.catch(() => {});
        return cued;
    };
    globalThis.queue = (ref, options) => host.queue(ref, options);
    globalThis.bar = () => host.bar();
    globalThis.loopUntil = async (until, body) => {
        if (typeof until !== 'function' || typeof body !== 'function') {
            throw new TypeError('loopUntil takes a function that says when to stop and an async function to repeat');
        }
        while (!until()) {
            const before = host.cues();
            await body();
            if (host.cues() === before) {
                throw new Error('A pass of loopUntil cued nothing, so it would repeat without end');
            }
        }
    };
    globalThis.console = {
        error: (...args) => host.log(args),
        log: (...args) => host.log(args),
        warn: (...args) => host.log(args),
    };
    return () => {
        const arrange = globalThis.exports.arrange;
        if (typeof arrange !== 'function') {
            host.failed(new Error('A song script exports async function arrange()'));
            return;
        }
        Promise.resolve()
            .then(() => arrange())
            .then(() => host.ended(), (error) => host.failed(error));
    };
}`;

interface Waiter {
    /** The playhead at which it resolves. */
    at: number;
    resolve: () => void;
    reject: (error: unknown) => void;
}

const isRef = (ref: unknown): ref is CueRef =>
    typeof ref === 'string' ||
    (typeof ref === 'object' &&
        ref !== null &&
        !Array.isArray(ref) &&
        Object.values(ref).every((name) => typeof name === 'string'));

const plainRef = (ref: CueRef): CueRef =>
    typeof ref === 'string' ? ref : { ...ref };

/** `value[key]`, for a value thrown in the script's own realm too. */
const fieldOf = (value: unknown, key: 'message' | 'stack'): unknown =>
    typeof value === 'object' && value !== null && key in value
        ? (value as Record<string, unknown>)[key]
        : undefined;

/** Whether `bars` is a whole number of beats, `beatsPerBar` to a bar. */
const onBeat = (bars: number, beatsPerBar: number): boolean => {
    const beats = bars * beatsPerBar;
    return Math.abs(beats - Math.round(beats)) < 1e-9;
};

/** An error whose stack reaches past the song API's frames into the script. */
function deepError(): Error {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    const error = new Error();
    Error.stackTraceLimit = limit;
    return error;
}

/**
 * One evaluation of a song script in a context of its own. It keeps the
 * script's virtual time, the song bar its next cue starts at, and resolves
 * each `await cue(...)` once the playhead is within `EMIT_AHEAD` bars of the
 * cue's end, so the next cue is named two bars early. A playhead far ahead
 * fast-forwards through every cue before it.
 */
export class SongRun {
    private readonly abort = new AbortController();
    private readonly context: vm.Context;
    private readonly lines: TraceMap | null;
    private waiters: Waiter[] = [];
    private time = 0;
    private cueCount = 0;
    private arranging = false;
    private errored = false;

    constructor(
        readonly runId: number,
        private position: number,
        private beatsPerBar: number,
        private readonly send: (msg: SongToMainMessage) => void,
        sourceMap: string,
        private readonly timeoutMs = SYNC_TIMEOUT_MS,
    ) {
        this.lines = sourceMap ? new TraceMap(sourceMap) : null;
        this.context = vm.createContext(
            {},
            {
                codeGeneration: { strings: false, wasm: false },
                microtaskMode: 'afterEvaluate',
            },
        );
        this.abort.signal.addEventListener('abort', () => {
            const waiters = this.waiters;
            this.waiters = [];
            for (const waiter of waiters) {
                waiter.reject(new Error('The song was reloaded or stopped.'));
            }
        });
    }

    get closed(): boolean {
        return this.abort.signal.aborted;
    }

    /** Whether the run ended with an error. */
    get failed(): boolean {
        return this.errored;
    }

    /** Evaluates `code` and starts `arrange()`. */
    start(code: string): void {
        const install = this.evaluate(API_SOURCE, 'song-api.js') as
            ((host: unknown) => () => void) | undefined;
        const begin = install && this.guard(() => install(this.host()));
        if (!begin) {
            return;
        }
        this.evaluate(code, SCRIPT_FILE);
        if (this.closed) {
            return;
        }
        this.arranging = true;
        this.guard(begin);
        this.flush();
    }

    /** Moves the playhead, resolving every cue it reaches. */
    advance(position: number, beatsPerBar: number): void {
        this.position = position;
        this.beatsPerBar = beatsPerBar;
        while (!this.closed && this.resolveDue()) {
            this.flush();
        }
    }

    /**
     * Rejects every pending await, whose handlers never run, and sends
     * nothing more.
     */
    close(): void {
        this.abort.abort();
    }

    /** Resolves the cues the playhead reached; whether there were any. */
    private resolveDue(): boolean {
        const due = this.waiters.filter(({ at }) => at <= this.position);
        this.waiters = this.waiters.filter((w) => !due.includes(w));
        for (const waiter of due) {
            waiter.resolve();
        }
        return due.length > 0;
    }

    /** Runs what the script queued in its context, under the timeout. */
    private flush(): void {
        this.evaluate('void 0', 'song-flush.js');
    }

    private evaluate(code: string, filename: string): unknown {
        return this.guard(() =>
            vm.runInContext(code, this.context, {
                filename,
                timeout: this.timeoutMs,
            }),
        );
    }

    /** Runs `work`, ending the run with an error when it throws or runs away. */
    private guard<T>(work: () => T): T | undefined {
        try {
            return work();
        } catch (error) {
            this.fail(error);
            return undefined;
        }
    }

    private post(msg: SongToMainMessage): void {
        if (!this.closed) {
            this.send(msg);
        }
    }

    private fail(error: unknown): void {
        if (this.closed) {
            return;
        }
        this.errored = true;
        const timedOut =
            (error as { code?: string } | null)?.code ===
            'ERR_SCRIPT_EXECUTION_TIMEOUT';
        const message = timedOut
            ? `The song ran for over ${this.timeoutMs} ms without awaiting a cue.`
            : String(fieldOf(error, 'message') ?? error);
        const line = this.lineOf(error);
        this.post({
            message,
            runId: this.runId,
            type: 'error',
            ...(line === undefined ? {} : { line }),
        });
        this.close();
    }

    /** The song script line of the innermost frame of `error` (or of here) in it. */
    private lineOf(error: unknown = deepError()): number | undefined {
        const field = fieldOf(error, 'stack');
        const stack = typeof field === 'string' ? field : '';
        const frame = /[\s(]song\.js:(\d+):(\d+)/.exec(stack);
        if (!frame) {
            return undefined;
        }
        const line = Number(frame[1]);
        const column = Number(frame[2]) - 1;
        const original =
            this.lines && originalPositionFor(this.lines, { column, line });
        return original?.line ?? line;
    }

    private host() {
        return {
            bar: () => this.time,
            cue: (
                ref: unknown,
                options: unknown,
                resolve: () => void,
                reject: (error: unknown) => void,
            ) => this.cue(ref, options, resolve, reject),
            cues: () => this.cueCount,
            ended: () => {
                this.post({ runId: this.runId, type: 'ended' });
                this.close();
            },
            failed: (error: unknown) => this.fail(error),
            log: (args: unknown[]) => console.log('[song]', ...args),
            queue: (ref: unknown, options: unknown) => this.queue(ref, options),
            scope: (slots: unknown[]) => this.scope(slots),
        };
    }

    private scope(slots: unknown[]): void {
        if (this.arranging) {
            throw new Error('scope() belongs at the top level of the script');
        }
        if (!slots.every((slot) => typeof slot === 'string')) {
            throw new TypeError('scope() takes the names of slots');
        }
        this.post({ runId: this.runId, slots, type: 'scope' });
    }

    private cue(
        ref: unknown,
        options: unknown,
        resolve: () => void,
        reject: (error: unknown) => void,
    ): void {
        if (this.closed) {
            reject(new Error('The song has ended.'));
            return;
        }
        if (!isRef(ref)) {
            throw new TypeError(
                'cue() takes a scene name, a node id or a map of slots to them',
            );
        }
        const bars = (options as { bars?: unknown } | null)?.bars;
        if (typeof bars !== 'number' || !(bars > 0) || !Number.isFinite(bars)) {
            throw new TypeError('cue() takes { bars }, a number above 0');
        }
        if (!onBeat(bars, this.beatsPerBar)) {
            throw new TypeError(
                `cue() takes { bars } in whole beats: a multiple of 1/${this.beatsPerBar} in ${this.beatsPerBar} beats to the bar`,
            );
        }
        const at = this.time;
        this.time += bars;
        this.post({
            at,
            bars,
            index: this.cueCount++,
            line: this.lineOf() ?? 1,
            ref: plainRef(ref),
            runId: this.runId,
            type: 'cue',
        });
        this.waiters.push({ at: at + bars - EMIT_AHEAD, reject, resolve });
        // A cue the playhead already passed goes on once the script yields.
        this.resolveDue();
    }

    private queue(ref: unknown, options: unknown): void {
        if (!isRef(ref)) {
            throw new TypeError(
                'queue() takes a scene name, a node id or a map of slots to them',
            );
        }
        const on = (options as { on?: unknown } | null)?.on;
        if (on !== 'nextBar' && on !== 'nextBeat') {
            throw new TypeError("queue() takes { on: 'nextBar' | 'nextBeat' }");
        }
        this.post({
            from: this.time,
            line: this.lineOf() ?? 1,
            on,
            ref: plainRef(ref),
            runId: this.runId,
            type: 'jump',
        });
        this.close();
    }
}
