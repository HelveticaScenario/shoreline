import * as vm from 'node:vm';
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping';
import type { SongMidiEvent } from '../shared/song/songMidi';
import {
    DECIDE_AHEAD,
    DECIDE_GRACE,
    EMIT_AHEAD,
    SEEK_MAX_CUES,
    type SongPress,
    type SongToMainMessage,
} from './protocol';
import { API_SOURCE } from './songApiSource';
import {
    checkBars,
    checkRef,
    deepError,
    fieldOf,
    queueOptions,
} from './songArgs';
import { RunMidi, type Later } from './songMidi';
import { seekLine } from './songSeek';

/** How long the script may run between two awaits. */
const SYNC_TIMEOUT_MS = 500;

const SCRIPT_FILE = 'song.js';

interface Waiter {
    /** The playhead at which it resolves. */
    at: number;
    resolve: () => void;
    reject: (error: unknown) => void;
}

/**
 * One evaluation of a song script in a context of its own. It keeps the
 * script's virtual time, the arrangement bar its next cue starts at, and resolves
 * each `await cue(...)` once the playhead is within `EMIT_AHEAD` bars of the
 * cue's end, so the next cue is named two bars early, and each `loopUntil`
 * decision `DECIDE_AHEAD` bars before the pass it decides, read
 * `DECIDE_GRACE` bars later. A playhead far ahead fast-forwards through
 * every cue before it, the loops reading the presses the song heard. The run
 * outlives `arrange()`, taking launches and running MIDI handlers until Main
 * aborts it.
 */
export class SongRun {
    private readonly abort = new AbortController();
    private readonly context: vm.Context;
    private readonly lines: TraceMap | null;
    private waiters: Waiter[] = [];
    private time = 0;
    private cueCount = 0;
    private arranging = false;
    /** While `start` catches up with the playhead. */
    private replaying = false;
    private errored = false;
    /** The line a seek plays to, and the bar of the cue it reached there. */
    private seeking: { line: number; at: number | null } | null = null;
    private readonly midi: RunMidi;

    constructor(
        readonly runId: number,
        private position: number,
        private beatsPerBar: number,
        private readonly send: (msg: SongToMainMessage) => void,
        sourceMap: string,
        presses: SongPress[],
        private readonly timeoutMs = SYNC_TIMEOUT_MS,
        private readonly seekMaxCues = SEEK_MAX_CUES,
    ) {
        this.lines = sourceMap ? new TraceMap(sourceMap) : null;
        this.context = vm.createContext(
            {},
            {
                codeGeneration: { strings: false, wasm: false },
                microtaskMode: 'afterEvaluate',
            },
        );
        this.midi = new RunMidi(
            {
                failed: (error) => this.handlerFailed(error),
                listen: (bindings) =>
                    this.post({ bindings, runId: this.runId, type: 'listen' }),
                recovered: () =>
                    this.post({ runId: this.runId, type: 'handlersRecovered' }),
                time: () => this.time,
            },
            [...presses],
        );
        this.abort.signal.addEventListener('abort', () => {
            this.midi.clear();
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

    /** Where the cue a seek reached starts, or null when the run did not seek. */
    get landed(): number | null {
        return this.seeking?.at ?? null;
    }

    /**
     * Evaluates `code` and starts `arrange()`, which catches up with the
     * playhead, or with `seek` plays until it reaches a cue on its line.
     * `landed`: where the seek that started the song it replays landed.
     */
    start(
        code: string,
        seek: { line: number } | null = null,
        landed: number | null = null,
    ): void {
        const install = this.evaluate(API_SOURCE, 'song-api.js') as
            | ((host: unknown) => { begin: () => void; later: Later })
            | undefined;
        const api = install && this.guard(() => install(this.host()));
        if (!api) {
            return;
        }
        this.midi.attach(api.later);
        this.evaluate(code, SCRIPT_FILE);
        if (this.closed) {
            return;
        }
        this.arranging = true;
        this.replaying = true;
        this.midi.seeks = landed ?? -Infinity;
        if (seek) {
            this.seek(seek.line, api.begin);
        } else {
            this.guard(api.begin);
            this.flush();
        }
        this.replaying = false;
    }

    /** Runs the handlers of `event`, pressed or turned at `position`, song bar `song`. */
    deliver(event: SongMidiEvent, position: number, song: number): void {
        if (!this.closed && this.midi.deliver(event, position, song)) {
            this.flush();
        }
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

    /**
     * Plays `arrange()`, started by `begin`, from await to await until it
     * emits a cue or launch on `line`, failing when it cannot reach it.
     */
    private seek(line: number, begin: () => void): void {
        this.position = -Infinity;
        this.seeking = { at: null, line };
        this.midi.seeks = Infinity;
        this.guard(begin);
        this.flush();
        const refusal = seekLine(
            {
                advance: (position) => this.advance(position, this.beatsPerBar),
                closed: () => this.closed,
                cues: () => this.cueCount,
                landed: () => this.landed,
                nextWait: () =>
                    this.waiters.length > 0
                        ? Math.min(...this.waiters.map(({ at }) => at))
                        : null,
            },
            line,
            this.seekMaxCues,
        );
        this.midi.seeks = this.landed ?? -Infinity;
        if (refusal !== null) {
            this.fail(new Error(refusal));
        }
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

    /** A MIDI handler threw: the pane shows it, and the run plays on. */
    private handlerFailed(error: unknown): void {
        const line = this.lineOf(error);
        this.post({
            message: String(fieldOf(error, 'message') ?? error),
            runId: this.runId,
            type: 'handlerError',
            ...(line === undefined ? {} : { line }),
        });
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
            ? `The song ran for over ${this.timeoutMs} ms without awaiting a cue or returning from a MIDI handler.`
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
            ...this.midi.host(),
            bar: () => this.time,
            cue: (
                ref: unknown,
                options: unknown,
                resolve: () => void,
                reject: (error: unknown) => void,
            ) => this.cue(ref, options, resolve, reject),
            cues: () => this.cueCount,
            decide: (resolve: () => void, reject: (error: unknown) => void) =>
                this.wait(
                    this.time - DECIDE_AHEAD + DECIDE_GRACE,
                    resolve,
                    reject,
                ),
            ended: () => this.post({ runId: this.runId, type: 'ended' }),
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
        this.midi.arranging('cue');
        const plain = checkRef('cue', ref);
        const bars = checkBars(
            'cue',
            (options as { bars?: unknown } | null)?.bars,
            this.beatsPerBar,
        );
        const at = this.time;
        const line = this.lineOf() ?? 1;
        this.time += bars;
        this.post({
            at,
            bars,
            index: this.cueCount++,
            line,
            ref: plain,
            runId: this.runId,
            type: 'cue',
        });
        this.reached(line, at);
        this.wait(at + bars - EMIT_AHEAD, resolve, reject);
    }

    /** A seek for `line` lands on what `arrange()` plays there from `at`. */
    private reached(line: number, at: number): void {
        if (this.seeking?.at === null && this.seeking.line === line) {
            this.seeking.at = at;
        }
    }

    /** Resolves once the playhead reaches `at`, or rejects on an abort. */
    private wait(
        at: number,
        resolve: () => void,
        reject: (error: unknown) => void,
    ): void {
        if (this.closed) {
            reject(new Error('The song has ended.'));
            return;
        }
        this.waiters.push({ at, reject, resolve });
        // A wait the playhead already passed goes on once the script yields.
        this.resolveDue();
    }

    private queue(ref: unknown, options: unknown): void {
        const plain = checkRef('queue', ref);
        const launch = queueOptions(options, this.beatsPerBar);
        const handled = this.midi.handled();
        const line = this.lineOf() ?? 1;
        if (!handled) {
            this.reached(line, this.time);
        }
        this.post({
            ...launch,
            from: handled?.position ?? this.time,
            line,
            ref: plain,
            runId: this.runId,
            type: 'launch',
            ...(handled ? { pressed: handled.song } : {}),
            ...(this.replaying && !handled ? { replayed: true as const } : {}),
        });
    }
}
