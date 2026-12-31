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
    landingToAwait,
    PLAY_START_LEAD_MS,
    scheduleRunClock,
    type WaitingRun,
} from './hostRunClock';
import { buildRunCommand } from './hostRunCommand';
import type { SessionHostBridge } from './sessionTypesInternal';
import {
    playingSourceIn,
    type Standing,
    withControlMoved,
    withLayout,
    withPathDeleted,
    withPathRenamed,
    withTempo,
    withTempoUntilLanding,
} from './standing';

/** A run that waits for its bar, and what cancelling it goes back to. */
interface HeldRun extends WaitingRun {
    /** What plays until it lands, with the controls moved since. */
    before: Standing;
    /** Tells apart the runs that were held, but not those that land together. */
    hold: number;
}

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private standing: Standing = {
        activeBufferPath: null,
        clock: defaultClock(),
        lastPlayback: null,
    };
    private playbackSeq = 0;
    /** The last run committed to land on a bar or a beat, landed or not. */
    private waiting: HeldRun | null = null;
    private holds = 0;
    /** Give the runs on their way the moves that the waiting runs took over. */
    private waitingMoves: (() => void)[] = [];
    /** How many waiting runs were cancelled. */
    cancels = 0;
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
        private readonly broadcastClock: (clock: SessionClockState) => void,
    ) {}

    private get clock(): SessionClockState {
        return this.standing.clock;
    }

    private get activeBufferPath(): string | null {
        return this.standing.activeBufferPath;
    }

    private get lastPlayback(): SessionPlaybackCommand | null {
        return this.standing.lastPlayback;
    }

    /** Makes `change` to what plays, and to what cancelling would go back to. */
    private change(change: (standing: Standing) => Standing): void {
        this.standing = change(this.standing);
        if (this.waiting) {
            this.waiting = {
                ...this.waiting,
                before: change(this.waiting.before),
            };
        }
    }

    getClock(): SessionClockState {
        return settleClockAtHostMs(this.clock, Date.now());
    }

    isPlaying(): boolean {
        return this.clock.playing;
    }

    getActiveBufferPath(): string | null {
        return this.clock.playing ? this.activeBufferPath : null;
    }

    isPlayingBuffer(normalizedPath: string): boolean {
        return this.clock.playing && this.activeBufferPath === normalizedPath;
    }

    getLastPlayback(): SessionPlaybackCommand | null {
        return this.lastPlayback;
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
        const clock = settleClockAtHostMs(this.clock, now);
        const last = this.lastPlayback;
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
     * The host time a run of `normalizedPath` waits for before it commits, so
     * that the run waiting for its bar lands there, or null if it need not.
     */
    landingToAwaitMs(
        normalizedPath: string,
        trigger: QueuedTrigger,
    ): number | null {
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        return landingToAwait(
            settled,
            now,
            trigger,
            this.waiting,
            this.isSwitchingTo(settled, normalizedPath),
        );
    }

    private isSwitchingTo(
        settled: SessionClockState,
        normalizedPath: string,
    ): boolean {
        return (
            settled.playing &&
            this.activeBufferPath !== null &&
            this.activeBufferPath !== normalizedPath
        );
    }

    /** Takes `run`, the patch the engine already plays, as the session's first run. */
    adopt(run: AdoptedRun): void {
        this.waiting = null;
        this.standing = {
            activeBufferPath: run.bufferPath,
            clock: run.clock,
            lastPlayback: { ...run.command, seq: ++this.playbackSeq },
        };
    }

    publishInitialClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
        this.change((each) => withPathRenamed(each, oldNorm, newNorm));
    }

    deletePath(normalized: string): void {
        this.change((each) => withPathDeleted(each, normalized));
    }

    /** What plays of `normalizedPath`, or null if another buffer plays. */
    playingSource(normalizedPath: string): string | null {
        return playingSourceIn(this.standing, normalizedPath);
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
        const { standing } = this;
        this.change((each) =>
            withControlMoved(each, normalizedPath, intent, options),
        );
        if (intent.kind === 'tempo') {
            this.retime(normalizedPath, intent.value);
        }
        return this.standing !== standing;
    }

    /** Plays `normalizedPath` on at `tempo` everywhere, from the same place in the bar. */
    private retime(normalizedPath: string, tempo: number): void {
        const now = Date.now();
        const { clock } = this;
        const waiting =
            this.waiting && now < this.waiting.landsMs ? this.waiting : null;
        const isReplaced =
            waiting !== null &&
            this.activeBufferPath !== normalizedPath &&
            playingSourceIn(waiting.before, normalizedPath) !== null;
        this.change((each) => withTempo(each, normalizedPath, tempo, now));
        if (isReplaced) {
            this.standing = withTempoUntilLanding(this.standing, tempo, now);
        }
        if (this.clock === clock) {
            return;
        }
        if (this.waiting && now < this.waiting.landsMs) {
            this.waiting = {
                ...this.waiting,
                landsMs: hostMsAtBar(this.clock, this.waiting.atBar),
            };
        }
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastClock({ ...this.clock });
    }

    /**
     * Takes `source` as what plays of `normalizedPath`: the same program in
     * another layout.
     */
    layOut(normalizedPath: string, source: string): void {
        this.standing = withLayout(this.standing, normalizedPath, source);
    }

    /** The runs of `normalizedPath` on their way. */
    private comingOf(normalizedPath: string): ComingRun[] {
        return [...this.coming].filter(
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

    /** Follows the controls for a run of `bufferPath` asked for now, until `forgetRun`. */
    expectRun(bufferPath: string): ComingRun {
        const run = new ComingRun(bufferPath);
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
        const { bufferPath, landingTransport: transport, source } = run;
        this.forgetRun(run);
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        const scheduled = scheduleRunClock(
            settled,
            now,
            trigger,
            transport,
            this.isSwitchingTo(settled, bufferPath),
            this.waiting,
        );
        const { atBar, clock } = scheduled;
        const held =
            this.waiting && now < this.waiting.landsMs ? this.waiting : null;
        // A run that starts playback is in the engines before its bar comes.
        this.waiting =
            settled.playing && trigger !== 'Immediate' && atBar !== undefined
                ? {
                      atBar,
                      before: held?.before ?? {
                          ...this.standing,
                          clock: settled,
                      },
                      hold: held?.hold ?? ++this.holds,
                      landsMs: hostMsAtBar(clock, atBar),
                  }
                : null;

        if (!held) {
            this.waitingMoves = [];
        }
        for (const other of this.comingOf(bufferPath)) {
            this.waitingMoves.unshift(other.goAfter(source));
        }

        const command = buildRunCommand({
            atBar,
            bufferPath,
            clock,
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        });
        this.standing = {
            activeBufferPath: bufferPath,
            clock,
            lastPlayback: command,
        };
        this.announce(command);
        return command;
    }

    private announce(command: SessionPlaybackCommand, own = command): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(own);
    }

    /**
     * The run that waits for its bar, while there is time for every peer to
     * hear that it is cancelled: what plays until it lands, and which run it is.
     */
    get cancellable(): { before: Standing; hold: number } | null {
        const { waiting } = this;
        return waiting &&
            waiting.before.activeBufferPath !== null &&
            waiting.landsMs - Date.now() >= PLAY_START_LEAD_MS
            ? waiting
            : null;
    }

    /** Goes back to what plays until the waiting run lands, if there is time. */
    cancelWaiting(senderId: string): boolean {
        const { cancellable } = this;
        if (!cancellable) {
            return false;
        }
        const { before } = cancellable;
        this.waiting = null;
        this.cancels += 1;
        this.standing = {
            ...before,
            clock: settleClockAtHostMs(before.clock, Date.now()),
        };
        this.waitingMoves.forEach((putBack) => putBack());
        this.waitingMoves = [];
        const { clock, lastPlayback } = this.getJoinState();
        const cancel = {
            clock: { ...clock },
            kind: 'cancel' as const,
            senderId,
            seq: ++this.playbackSeq,
        };
        this.announce(
            {
                ...cancel,
                run: lastPlayback?.kind === 'run' ? lastPlayback : null,
            },
            { ...cancel, run: null },
        );
        return true;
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
        this.waiting = null;
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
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
        this.standing = {
            activeBufferPath: null,
            clock,
            lastPlayback: command,
        };
        this.announce(command);
        return command;
    }
}
