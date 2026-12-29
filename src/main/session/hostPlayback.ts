import type { QueuedTrigger } from '@modular/core';
import type { PlayingControlOptions } from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import {
    barAtHostMs,
    defaultClock,
    hostMsAtBar,
    settleClockAtHostMs,
    toLocalClockConfig,
} from './clockSync';
import { ComingRun } from './comingRun';
import type { AdoptedRun } from './hostAdoptPlaying';
import {
    PLAY_START_LEAD_MS,
    resetSwitchToAwait,
    scheduleRunClock,
} from './hostRunClock';
import { buildRunCommand } from './hostRunCommand';
import { PlayingState } from './playingState';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    /** What the last run made play, from its bar on if it waits for one. */
    private playing = new PlayingState(defaultClock());
    private playbackSeq = 0;
    /** What plays until the update that waits for its bar lands, and the runs in that. */
    private queued: {
        readonly before: PlayingState;
        runs: readonly ComingRun[];
    } | null = null;
    /**
     * The runs on their way. Every control that moves meanwhile is written in
     * those of its buffer, so each lands with the controls as they were last
     * left.
     */
    private readonly coming = new Set<ComingRun>();

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {}

    get state(): PlayingState {
        return this.playing;
    }

    /** What plays until the update that waits for its bar lands; null if none does. */
    get before(): PlayingState | null {
        if (this.queued && this.landingMs() <= Date.now()) {
            this.queued = null;
        }
        return this.queued?.before ?? null;
    }

    /** When the last run lands, or landed. */
    private landingMs(): number {
        const { lastPlayback: last } = this.playing;
        return last?.kind === 'run' && last.atBar !== undefined
            ? hostMsAtBar(last.clock, last.atBar)
            : 0;
    }

    /** The runs in the update that waits for its bar, in the order they landed in it. */
    getQueuedRuns(): readonly ComingRun[] {
        return this.before ? this.queued!.runs : [];
    }

    /** Leaves only `runs` to take back of the update that waits for its bar. */
    keepQueuedRuns(runs: readonly ComingRun[]): void {
        if (this.queued) {
            this.queued.runs = runs;
        }
    }

    /** Whether every peer can still hear in time that the queued update is off. */
    canCancel(): boolean {
        return this.landingMs() - Date.now() >= PLAY_START_LEAD_MS;
    }

    getClock(): SessionClockState {
        return settleClockAtHostMs(this.playing.clock, Date.now());
    }

    isPlaying(): boolean {
        return this.playing.clock.playing;
    }

    getActiveBufferPath(): string | null {
        return this.playing.clock.playing ? this.playing.bufferPath : null;
    }

    isPlayingBuffer(normalizedPath: string): boolean {
        return this.playing.isPlaying(normalizedPath);
    }

    getLastPlayback(): SessionPlaybackCommand | null {
        return this.playing.lastPlayback;
    }

    /**
     * The clock and last command a peer joining now starts from. A run that
     * has already landed gets its `atBar` in that clock's bars, which a
     * transport reset since the run restarted from 0.
     */
    getJoinState(): {
        clock: SessionClockState;
        lastPlayback: SessionPlaybackCommand | null;
    } {
        const now = Date.now();
        const clock = settleClockAtHostMs(this.playing.clock, now);
        const last = this.playing.lastPlayback;
        if (last?.kind !== 'run' || last.atBar === undefined) {
            return { clock, lastPlayback: last };
        }
        const landedMs = hostMsAtBar(last.clock, last.atBar);
        if (landedMs > now) {
            return { clock, lastPlayback: last };
        }
        return {
            clock,
            lastPlayback: {
                ...last,
                atBar: barAtHostMs(clock, landedMs),
                clock: { ...clock },
            },
        };
    }

    /**
     * When a quantized run of `normalizedPath` committed now would land past
     * a pending transport-resetting switch to it, the host time that switch
     * lands at, which the run waits for before it commits.
     */
    resetSwitchLandingMs(
        normalizedPath: string,
        trigger: QueuedTrigger,
    ): number | null {
        const now = Date.now();
        const settled = settleClockAtHostMs(this.playing.clock, now);
        return resetSwitchToAwait(
            settled,
            now,
            trigger,
            this.isSwitchingTo(settled, normalizedPath),
        );
    }

    private isSwitchingTo(
        settled: SessionClockState,
        normalizedPath: string,
    ): boolean {
        const { bufferPath } = this.playing;
        return (
            settled.playing &&
            bufferPath !== null &&
            bufferPath !== normalizedPath
        );
    }

    /** Takes `run`, the patch the engine already plays, as the session's first run. */
    adopt(run: AdoptedRun): void {
        this.playing.clock = run.clock;
        this.playing.bufferPath = run.bufferPath;
        this.playing.lastPlayback = {
            ...run.command,
            seq: ++this.playbackSeq,
        };
    }

    publishClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.playing.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
        this.playing.remapPath(oldNorm, newNorm);
        this.queued?.before.remapPath(oldNorm, newNorm);
        for (const run of [...this.coming, ...(this.queued?.runs ?? [])]) {
            run.bufferPath = remapPath(run.bufferPath, oldNorm, newNorm);
        }
    }

    deletePath(normalized: string): void {
        this.playing.deletePath(normalized);
        this.queued?.before.deletePath(normalized);
        this.keepQueuedRuns(
            this.queued?.runs.filter(
                ({ bufferPath }) => !matchesOrUnder(bufferPath, normalized),
            ) ?? [],
        );
    }

    /** What plays of `normalizedPath`, or null if another buffer plays. */
    playingSource(normalizedPath: string): string | null {
        return this.playing.sourceOf(normalizedPath);
    }

    /**
     * Writes a control that moved in what plays of `normalizedPath`, and in the
     * runs of it on their way. Returns whether what plays changed.
     */
    applyLiveControl(
        normalizedPath: string,
        intent: SemanticControlIntent,
        options: PlayingControlOptions = {},
    ): boolean {
        this.applyToComing(normalizedPath, intent, options);
        this.before?.move(normalizedPath, intent, options);
        return this.playing.move(normalizedPath, intent, options);
    }

    /** The runs of `normalizedPath` on their way, and those that wait for their bar. */
    private comingOf(normalizedPath: string): ComingRun[] {
        return [...this.coming, ...this.getQueuedRuns()].filter(
            ({ bufferPath }) => bufferPath === normalizedPath,
        );
    }

    /** Whether a run of `normalizedPath` is on its way. */
    isComing(normalizedPath: string): boolean {
        return this.comingOf(normalizedPath).length > 0;
    }

    /** Writes a control that moved in the runs of `normalizedPath` on their way. */
    applyToComing(
        normalizedPath: string,
        intent: SemanticControlIntent,
        options: PlayingControlOptions = {},
    ): void {
        this.comingOf(normalizedPath).forEach((run) =>
            run.move(intent, options),
        );
    }

    /**
     * Follows the controls for a run of `bufferPath` asked for now, or for `run`
     * once it is asked for again, until `forgetRun`.
     */
    expectRun(bufferPath: string, run = new ComingRun(bufferPath)): ComingRun {
        this.coming.add(run);
        return run;
    }

    forgetRun(run: ComingRun): void {
        this.coming.delete(run);
    }

    finalizeRun(
        run: ComingRun,
        trigger: QueuedTrigger,
        senderId: string,
    ): SessionPlaybackCommand {
        const { bufferPath, source, transport } = run;
        this.forgetRun(run);
        const queuedRuns = this.getQueuedRuns();
        const before = this.before ?? this.playing.copy();
        const now = Date.now();
        const settled = settleClockAtHostMs(this.playing.clock, now);
        const { atBar, clock } = scheduleRunClock(
            settled,
            now,
            trigger,
            transport,
            this.isSwitchingTo(settled, bufferPath),
        );
        const isWaiting =
            settled.playing && trigger !== 'Immediate' && atBar !== undefined;
        this.queued = isWaiting ? { before, runs: [...queuedRuns, run] } : null;

        const command = buildRunCommand({
            atBar,
            bufferPath,
            clock,
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        });
        this.playing.clock = clock;
        this.playing.bufferPath = bufferPath;
        this.playing.lastPlayback = command;
        this.send(command);
        return command;
    }

    /**
     * Sends what was just committed: the clock it needs, then the command to
     * the guests, then to the host's own engine.
     */
    private send(command: SessionPlaybackCommand): void {
        this.publishClock();
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
    }

    /** Has every engine drop the update that waits for its bar, and play on. */
    cancelQueued(senderId: string): void {
        const { before } = this;
        if (!before) {
            return;
        }
        this.queued = null;
        before.clock = settleClockAtHostMs(before.clock, Date.now());
        this.playing = before;
        const { clock, lastPlayback } = before;
        if (lastPlayback?.kind !== 'run') {
            this.stop(senderId);
            return;
        }
        const { bufferPath, seq, source } = lastPlayback;
        this.send({
            clock: { ...clock },
            kind: 'cancel',
            playing: {
                bufferPath,
                senderId: lastPlayback.senderId,
                seq,
                source,
            },
            senderId,
            seq: ++this.playbackSeq,
        });
    }

    /**
     * Checks that `run` plays, and returns the workspace assets it reads. Its
     * errors name lines of `editorSource`, the buffer the run came from.
     */
    async validateRun(
        run: ComingRun,
        editorSource: string,
    ): Promise<readonly string[]> {
        const { accessedAssets = [], transport = run.transport } =
            (await this.bridge.validatePlaybackCandidate?.(
                run.bufferPath,
                run.source,
                editorSource,
            )) ?? {};
        run.transport = transport;
        return accessedAssets;
    }

    stop(senderId: string): SessionPlaybackCommand {
        this.queued = null;
        const now = Date.now();
        const settled = settleClockAtHostMs(this.playing.clock, now);
        const clock: SessionClockState = {
            denominator: settled.denominator,
            numerator: settled.numerator,
            originBar: barAtHostMs(settled, now),
            originHostMs: now,
            playing: false,
            restartEpoch: settled.restartEpoch,
            tempo: settled.tempo,
        };
        const command: SessionPlaybackCommand = {
            clock: { ...clock },
            kind: 'stop',
            senderId,
            seq: ++this.playbackSeq,
        };
        this.playing.clock = clock;
        this.playing.bufferPath = null;
        this.playing.lastPlayback = command;
        this.send(command);
        return command;
    }
}
