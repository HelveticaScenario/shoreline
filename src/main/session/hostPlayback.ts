import type { QueuedTrigger } from '@modular/core';
import {
    withControlPlaying,
    type PlayingControlOptions,
} from '../../shared/playingControls';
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
    resetSwitchToAwait,
    retimeClock,
    scheduleRunClock,
} from './hostRunClock';
import { buildRunCommand } from './hostRunCommand';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private activeBufferPath: string | null = null;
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
     * When a quantized run of `normalizedPath` committed now would land past
     * a pending transport-resetting switch to it, the host time that switch
     * lands at, which the run waits for before it commits.
     */
    resetSwitchLandingMs(
        normalizedPath: string,
        trigger: QueuedTrigger,
    ): number | null {
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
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
        return (
            settled.playing &&
            this.activeBufferPath !== null &&
            this.activeBufferPath !== normalizedPath
        );
    }

    /** Takes `run`, the patch the engine already plays, as the session's first run. */
    adopt(run: AdoptedRun): void {
        this.clock = run.clock;
        this.activeBufferPath = run.bufferPath;
        this.lastPlayback = { ...run.command, seq: ++this.playbackSeq };
    }

    publishInitialClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
        if (this.activeBufferPath) {
            this.activeBufferPath = remapPath(
                this.activeBufferPath,
                oldNorm,
                newNorm,
            );
        }
        if (this.lastPlayback?.kind === 'run') {
            this.lastPlayback = {
                ...this.lastPlayback,
                bufferPath: remapPath(
                    this.lastPlayback.bufferPath,
                    oldNorm,
                    newNorm,
                ),
            };
        }
    }

    deletePath(normalized: string): void {
        if (
            this.activeBufferPath &&
            matchesOrUnder(this.activeBufferPath, normalized)
        ) {
            this.activeBufferPath = null;
        }
        if (
            this.lastPlayback?.kind === 'run' &&
            matchesOrUnder(this.lastPlayback.bufferPath, normalized)
        ) {
            this.lastPlayback = null;
        }
    }

    /** What plays of `normalizedPath`, or null if another buffer plays. */
    playingSource(normalizedPath: string): string | null {
        return this.isPlayingBuffer(normalizedPath) &&
            this.lastPlayback?.kind === 'run'
            ? this.lastPlayback.source
            : null;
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
        const playing = this.playingSource(normalizedPath);
        if (playing === null || this.lastPlayback?.kind !== 'run') {
            return false;
        }
        if (intent.kind === 'tempo') {
            this.retime(intent.value);
        }
        const source = withControlPlaying(playing, intent, options);
        if (source === null) {
            return false;
        }
        this.lastPlayback = { ...this.lastPlayback, source };
        return true;
    }

    /** Plays on at `tempo` everywhere, from the same place in the bar. */
    private retime(tempo: number): void {
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        if (settled.tempo === tempo && (settled.nextTempo ?? tempo) === tempo) {
            return;
        }
        this.clock = retimeClock(settled, now, tempo);
        const last = this.lastPlayback;
        // A run that waits for its bar lands by the clock it plays with.
        if (
            last?.kind === 'run' &&
            last.atBar !== undefined &&
            hostMsAtBar(last.clock, last.atBar) > now
        ) {
            this.lastPlayback = { ...last, clock: { ...this.clock } };
        }
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastClock({ ...this.clock });
    }

    /**
     * Takes `source` as what plays of `normalizedPath`: the same program in
     * another layout.
     */
    layOut(normalizedPath: string, source: string): void {
        const playing = this.playingSource(normalizedPath);
        if (
            playing !== null &&
            playing !== source &&
            this.lastPlayback?.kind === 'run'
        ) {
            this.lastPlayback = { ...this.lastPlayback, source };
        }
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
        );
        this.clock = scheduled.clock;

        const command = buildRunCommand({
            atBar: scheduled.atBar,
            bufferPath,
            clock: this.clock,
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        });
        this.activeBufferPath = bufferPath;
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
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
        this.activeBufferPath = null;
        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        this.clock = {
            denominator: settled.denominator,
            numerator: settled.numerator,
            originBar: barAtHostMs(settled, now),
            originHostMs: now,
            playing: false,
            restartEpoch: settled.restartEpoch,
            tempo: settled.tempo,
        };
        const command: SessionPlaybackCommand = {
            clock: { ...this.clock },
            kind: 'stop',
            senderId,
            seq: ++this.playbackSeq,
        };
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }
}
