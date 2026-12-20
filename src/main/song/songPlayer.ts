import type { QueuedTrigger } from '@modular/core';
import { readSongScript } from '@shoreline/lang';
import type { DslExecuteRequest } from '../../shared/ipcTypes';
import type {
    SongMidiBinding,
    SongMidiEvent,
} from '../../shared/song/songMidi';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import { STOPPED_SONG, type SongState } from '../../shared/song/songTypes';
import { songLines } from '../../shared/song/songLines';
import { movedFile } from '../history/historyRenames';
import {
    baseOf,
    freshActive,
    positionOf,
    stateOf,
    validationOf,
    type Active,
    type SongPlayerHost,
} from './songActive';
import { Arrangement } from './songArrangement';
import { routeMidi } from './songMidiRoute';
import { overlayRequest } from './songOverlay';
import { PendingRuns, type ConductorMessage } from './songPending';
import type { SongReturn } from './songReturn';
import { holdSong, landSeek, resumeSong, stepSong } from './songDebug';
import { reattachSlot } from './songReattach';
import { readPlayhead, tickSong, type SongScheduler } from './songSchedule';
import { literalNames, refusalOf, scopeOf } from './songScript';

/** Why a control of the song was refused, or null. */
type Refusal = SongStartRefusal | null;

const STOPPED_BEFORE_RELOAD: SongStartRefusal = {
    message: 'The song stopped before it reloaded.',
};

/**
 * Plays a patch's song script: runs it in the conductor, submits each cue it
 * reaches as a run of the patch on its bar, lets buffer runs play around the
 * slots the song owns, and hands those back on Stop.
 */
export class SongPlayer {
    private active: Active | null = null;
    private nextRunId = 1;
    private published = JSON.stringify(STOPPED_SONG);
    private work: Promise<unknown> = Promise.resolve();
    private readonly pending: PendingRuns;
    private readonly scheduler: SongScheduler;

    constructor(private readonly host: SongPlayerHost) {
        this.pending = new PendingRuns((msg) => host.conductor.post(msg));
        this.scheduler = {
            host,
            plays: (active) => this.active === active,
            publish: () => this.publish(),
            stopNow: () => this.stopNow(),
        };
    }

    /** The patch whose song plays, or null. */
    get patchPath(): string | null {
        return this.active?.patchPath ?? null;
    }

    state(): SongState {
        const active = this.active;
        return active
            ? stateOf(active, this.host.clock.now(), this.listening())
            : STOPPED_SONG;
    }

    /** Plays `text` over `patchPath` from the next bar, or reloads it while it plays. */
    start(patchPath: string, text: string): Promise<Refusal> {
        return this.serial(() => this.begin(patchPath, text));
    }

    /** Hands the song's attached slots back to the buffer on `trigger`. */
    stop(patchPath: string, trigger: QueuedTrigger): Promise<void> {
        return this.serial(() => this.handBack(patchPath, trigger));
    }

    /** Ends the song at once, playing nothing new. */
    stopNow(): void {
        const active = this.active;
        if (!active) {
            return;
        }
        this.active = null;
        active.validation?.dispose();
        this.host.clock.stop();
        this.host.conductor.post({ runId: active.run.runId, type: 'abort' });
        this.publish();
    }

    /** Gives slot `name` back to the song, whose cue plays in it at the next bar. */
    async reattach(patchPath: string, name: string): Promise<void> {
        await this.on(patchPath, async (active) => {
            if (active.ownership.detached.includes(name)) {
                await reattachSlot(this.scheduler, active, name);
            }
        });
    }

    /** Stands the arrangement still on `trigger`, its cue playing on (`holdSong`). */
    hold(patchPath: string, trigger: QueuedTrigger): Promise<Refusal> {
        return this.on(patchPath, async (active) =>
            holdSong(this.scheduler, active, trigger),
        );
    }

    /** Carries the arrangement on from where it stands, on `trigger`. */
    resume(patchPath: string, trigger: QueuedTrigger): Promise<Refusal> {
        return this.on(patchPath, async (active) =>
            resumeSong(this.scheduler, active, trigger),
        );
    }

    /** Starts the arrangement's next cue on `trigger`, holding on it (`stepSong`). */
    step(patchPath: string, trigger: QueuedTrigger): Promise<Refusal> {
        return this.on(patchPath, async (active) =>
            stepSong(this.scheduler, active, trigger),
        );
    }

    /** Plays `text` from its cue on `line` at the next bar (Run from Cursor), a held song landing held. */
    seek(patchPath: string, text: string, line: number): Promise<Refusal> {
        return this.serial(() => this.begin(patchPath, text, line));
    }

    /**
     * Runs other than the song's changed slots `names` of its patch: those
     * attached detach, and the song stops changing them.
     */
    detach(patchPath: string, names: Iterable<string>): void {
        const active = this.active;
        if (active?.patchPath !== patchPath) {
            return;
        }
        const attached = active.ownership.attached();
        const detaching = [...names].filter((name) => attached.has(name));
        active.validation?.schedule();
        if (detaching.length > 0) {
            active.ownership.detach(detaching);
            this.publish();
        }
    }

    /**
     * The history or the playing buffer of `patchPath` changed: the song
     * reads its scenes again, so a scene tagged or moved since plays, owns
     * the slots those change when it has no `scope(...)`, and checks its
     * cues again.
     */
    recheck(patchPath: string): void {
        const active = this.active;
        if (active?.patchPath !== patchPath) {
            return;
        }
        const { run } = active;
        void run.refresh().then((changed) => {
            if (this.active === active && active.run === run) {
                active.ownership.own(
                    scopeOf(
                        run.script,
                        baseOf(this.host, active),
                        (name) => run.nodeText(name),
                        changed,
                    ),
                );
                active.validation?.schedule();
                this.publish();
            }
        });
    }

    /** The song's patch moved from `from` to `to`, alone or in a folder: the song follows it. */
    moved(from: string, to: string): void {
        const active = this.active;
        const path = active && movedFile(active.patchPath, from, to);
        if (active && path) {
            active.patchPath = path;
            this.publish();
        }
    }

    /** Takes a message of the conductor. */
    handle(msg: ConductorMessage): void {
        if (this.pending.take(msg)) {
            return;
        }
        const { active, run } = this.pending.get(msg.runId) ?? {
            active: this.active,
            run: this.active?.run,
        };
        if (!active || run?.runId !== msg.runId || msg.type === 'started') {
            return;
        }
        if (msg.type === 'scope') {
            active.ownership.own(msg.slots);
            this.publish();
            return;
        }
        run.take(
            msg,
            () => readPlayhead(this.host, active, this.host.clock.now()),
            () => {
                if (this.active === active && active.run === run) {
                    this.publish();
                    tickSong(this.scheduler, active, this.host.clock.now());
                }
            },
        );
    }

    /** The conductor lost the run: the song errors, its last cue playing on. */
    lost(reason: string): void {
        this.pending.lost(reason);
        const active = this.active;
        if (active && active.run.status === 'playing') {
            active.run.status = 'error';
            active.run.error = { message: reason };
            this.publish();
        }
    }

    /** A buffer run of the song's patch as the song lets it play (`overlayRequest`). */
    overlay(request: DslExecuteRequest): ReturnType<typeof overlayRequest> {
        return overlayRequest(this.active, request, (path, names) =>
            this.detach(path, names),
        );
    }

    /** Hands a MIDI event of the song's bindings to the run that plays. */
    midi(event: SongMidiEvent): void {
        const { active } = this;
        routeMidi(
            active,
            active ? this.pending.of(active) : [],
            (midi) => active && this.pending.defer(active, midi),
            event,
            () => this.host.clock.now().bar,
            (msg) => this.host.conductor.post(msg),
        );
    }

    /** The notes and controllers the song listens to: none once it failed. */
    listening(): SongMidiBinding[] {
        const run = this.active?.run;
        return run && run.status !== 'error' ? run.bindings : [];
    }

    /** The return point of the song's slots, for live control edits to revise. */
    returnPoint(): SongReturn | null {
        return this.active?.returnPoint ?? null;
    }

    /** Runs `op` on the song of `patchPath` after the work before it, when that plays; else null. */
    private on<T>(
        patchPath: string,
        op: (active: Active) => Promise<T>,
    ): Promise<T | null> {
        return this.serial(async () => {
            const active = this.active;
            return active?.patchPath === patchPath ? op(active) : null;
        });
    }

    private serial<T>(task: () => Promise<T>): Promise<T> {
        const next = this.work.then(task, task);
        this.work = next.catch(() => {});
        return next;
    }

    private async begin(
        patchPath: string,
        text: string,
        seek: number | null = null,
    ): Promise<Refusal> {
        const unavailable = this.host.conductor.unavailable();
        if (unavailable !== null) {
            return { message: unavailable };
        }
        const script = readSongScript(text);
        const compiled = await this.host.compile(text);
        const refusal = refusalOf(script, compiled, text);
        if (refusal || compiled.status !== 'ok') {
            return refusal;
        }
        const previous =
            this.active?.patchPath === patchPath ? this.active : null;
        let owner = previous;
        const run = new Arrangement(
            this.nextRunId++,
            script,
            (name) => this.host.nodeText(owner?.patchPath ?? patchPath, name),
            seek === null ? previous?.run : undefined,
        );
        run.lines = songLines(text, script);
        await run.prefetch(literalNames(script));
        const active =
            previous ??
            (await freshActive(
                this.host,
                patchPath,
                run,
                this.host.clock.now(),
            ));
        owner = active;
        if (previous && this.active !== previous) {
            return STOPPED_BEFORE_RELOAD;
        }
        const evaluated = await this.pending.evaluate(
            active,
            run,
            compiled,
            this.host.clock.now(),
            seek,
        );
        if (evaluated.refusal || (previous && this.active !== previous)) {
            this.host.conductor.post({ runId: run.runId, type: 'abort' });
            return evaluated.refusal ?? STOPPED_BEFORE_RELOAD;
        }
        if (!previous) {
            this.stopNow();
        }
        const replaced = previous?.run.runId;
        active.ownership.own(
            scopeOf(script, baseOf(this.host, active), (name) =>
                run.nodeText(name),
            ),
        );
        active.ownership.own(evaluated.scopes);
        if (evaluated.at !== null) {
            landSeek(this.scheduler, active, previous, run, {
                at: evaluated.at,
                deferred: evaluated.deferred,
            });
        } else if (previous) {
            const position = positionOf(active, this.host.clock.now());
            run.timeline.carry(previous.run.timeline.launchesFrom(position));
        }
        active.run = run;
        this.active = active;
        active.validation?.dispose();
        active.validation = validationOf(this.host, active, script, () => {
            if (this.active === active) {
                this.publish();
            }
        });
        void active.validation?.check();
        if (replaced !== undefined) {
            this.host.conductor.post({ runId: replaced, type: 'abort' });
        }
        this.publish();
        this.host.clock.run((now) => tickSong(this.scheduler, active, now));
        return null;
    }

    private async handBack(
        patchPath: string,
        trigger: QueuedTrigger,
    ): Promise<void> {
        const active = this.active;
        if (active?.patchPath !== patchPath) {
            return;
        }
        const base = this.host.playing(patchPath)?.source ?? null;
        const runId = active.run.runId;
        const attached = active.ownership.attached();
        const source = base && active.returnPoint.over(base, attached);
        this.stopNow();
        if (source !== null && source !== base) {
            await this.host.execute(
                {
                    filePath: patchPath,
                    song: { runId },
                    source,
                    sourceId: this.host.sourceIdOf(patchPath),
                    trigger,
                },
                attached,
            );
        }
    }

    private publish(): void {
        const state = this.state();
        const json = JSON.stringify(state);
        if (json !== this.published) {
            this.published = json;
            this.host.publish(state);
        }
    }
}
