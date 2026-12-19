import type { QueuedTrigger } from '@modular/core';
import type { FacetParamResolver, PatchDocumentTree } from '@shoreline/lang';
import type { AuditionMark } from '../../shared/auditionTypes';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import type { TempoMeta } from '../../shared/sessionAst';
import type { SlotMergePlan } from '../dsl/slotRegistry';
import {
    barAtHostMs,
    defaultClock,
    settleClockAtHostMs,
    toLocalClockConfig,
} from './clockSync';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { AdoptedRun } from './hostAdoptPlaying';
import { HostBaselines } from './hostBaselines';
import {
    patchRunSource,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import { PreparedControlEdits } from './hostControlReplay';
import { resetSwitchToAwait, scheduleRunClock } from './hostRunClock';
import { RunTimeline } from './hostRunTimeline';
import { buildRunCommand, committedClaimIds } from './hostRunCommand';
import {
    mergedRunSource,
    prepareScopedRun,
    type PreparedRun,
} from './hostRunScope';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private readonly timeline = new RunTimeline();
    /** The buffer whose baseline holds while it plays or an audition does. */
    private activeBufferPath: string | null = null;
    /**
     * The buffer the engine plays: the active one, or an audition's, which a
     * run of another buffer switches away from as it would from a buffer.
     */
    private soundingPath: string | null = null;
    private readonly baselines = new HostBaselines();
    /** The merge each prepared run's validation ran and passed. */
    private readonly validatedPlans = new WeakMap<PreparedRun, SlotMergePlan>();
    private readonly controlsSincePrepare =
        new PreparedControlEdits<PreparedRun>();

    private readonly paramResolver: () => FacetParamResolver | undefined;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {
        this.paramResolver = cachedFacetParamResolver(bridge.getSchemas);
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
        return this.timeline.latest();
    }

    /**
     * The clock a peer joining now starts from, the last command that has
     * landed and the commands after it, which it applies in order.
     */
    getJoinState(): {
        clock: SessionClockState;
        lastPlayback: SessionPlaybackCommand | null;
        pendingPlayback: SessionPlaybackCommand[];
    } {
        const now = Date.now();
        const clock = settleClockAtHostMs(this.clock, now);
        return { clock, ...this.timeline.joinState(clock, now) };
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
            this.soundingPath !== null &&
            this.soundingPath !== normalizedPath
        );
    }

    /** Takes `run`, the patch the engine already plays, as the session's first run. */
    adopt(run: AdoptedRun): void {
        this.clock = run.clock;
        this.activeBufferPath = this.soundingPath = run.bufferPath;
        this.baselines.commit(run.bufferPath, run.registry, run.baselineSource);
        this.timeline.clear();
        this.timeline.record(
            { ...run.command, seq: ++this.playbackSeq },
            Date.now(),
        );
    }

    publishInitialClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
        const remap = (path: string | null) =>
            path && remapPath(path, oldNorm, newNorm);
        this.activeBufferPath = remap(this.activeBufferPath);
        this.soundingPath = remap(this.soundingPath);
        this.timeline.revise((command) =>
            command.kind === 'run'
                ? {
                      ...command,
                      bufferPath: remapPath(
                          command.bufferPath,
                          oldNorm,
                          newNorm,
                      ),
                  }
                : command,
        );
        this.baselines.remapPath(oldNorm, newNorm);
    }

    deletePath(normalized: string): void {
        if (
            this.activeBufferPath &&
            matchesOrUnder(this.activeBufferPath, normalized)
        ) {
            this.activeBufferPath = null;
        }
        if (
            this.soundingPath &&
            matchesOrUnder(this.soundingPath, normalized)
        ) {
            this.soundingPath = null;
        }
        this.timeline.revise((command) =>
            command.kind === 'run' &&
            matchesOrUnder(command.bufferPath, normalized)
                ? null
                : command,
        );
        this.baselines.deletePath(normalized);
    }

    private lastCommittedSlotIds: string[] = [];

    getLastCommittedSlotIds(): readonly string[] {
        return this.lastCommittedSlotIds;
    }

    getCommittedSlotSources(
        normalizedPath: string,
    ): ReadonlyMap<string, string> | null {
        const reg = this.baselines.registry(normalizedPath);
        if (!reg) {
            return null;
        }
        const out = new Map<string, string>();
        for (const [id, snap] of reg.snapshots) {
            out.set(id, snap.sourceText);
        }
        return out;
    }

    /** The source of `normalizedPath`'s committed baseline, which Back to buffer plays. */
    returnSource(normalizedPath: string): string | null {
        return this.baselines.returnSource(normalizedPath);
    }

    /**
     * Reflect a live-applied UI control edit (mute/solo, slider, toggle, gain,
     * pan, send, EQ, keyframes) in the playing buffer's committed baseline so
     * it is never marked dirty/claimed and cannot be reverted by another peer's
     * scoped patch run.
     */
    applyLiveControlToCommitted(
        normalizedPath: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions = {},
    ): boolean {
        const committed =
            this.isPlayingBuffer(normalizedPath) &&
            this.baselines.commitControl(normalizedPath, intent, options);
        if (!committed) {
            return false;
        }
        this.controlsSincePrepare.note(normalizedPath, intent, options);
        this.timeline.revise((command) => {
            if (
                command.kind !== 'run' ||
                command.bufferPath !== normalizedPath ||
                command.audition
            ) {
                return command;
            }
            const source = patchRunSource(
                command.source,
                committed,
                intent,
                options,
            );
            return source === null ? command : { ...command, source };
        });
        return true;
    }

    /**
     * `sourceTree`, when given, is `source` already parsed. An `audition`
     * merges over no slots and never commits a baseline.
     */
    prepareRun(
        normalizedPath: string,
        source: string,
        targetSlotIds?: readonly string[],
        excludedClaimIds?: ReadonlySet<string>,
        sourceTree?: PatchDocumentTree,
        audition?: AuditionMark,
    ): PreparedRun {
        const registry = this.baselines.runRegistry(normalizedPath, !!audition);
        const prepared: PreparedRun = {
            ...prepareScopedRun(
                registry,
                source,
                targetSlotIds,
                excludedClaimIds,
                this.paramResolver,
                sourceTree,
            ),
            audition,
        };
        this.controlsSincePrepare.track(
            audition ? null : prepared,
            normalizedPath,
        );
        return prepared;
    }

    /** Stops recording control edits for a prepared run that will not commit. */
    forgetPrepared(): void {
        this.controlsSincePrepare.forget();
    }

    /**
     * Resolve the exact merged source that `finalizeRun` will commit, without
     * mutating the registry. Used to pre-compile and stage the identical patch
     * on Host and every Guest during the Phase-1 prepare barrier.
     */
    resolveMerge(
        prepared: PreparedRun,
        runtimeErrors?: ReadonlyMap<string, string>,
    ): {
        effectiveSource: string;
        plan: SlotMergePlan;
    } {
        const { effectiveTargetSet, registry, tree } = prepared;
        const plan =
            this.validatedPlans.get(prepared) ??
            registry.planMerge(
                tree,
                runtimeErrors && runtimeErrors.size > 0
                    ? runtimeErrors
                    : undefined,
                effectiveTargetSet,
            );
        return { effectiveSource: mergedRunSource(prepared, plan), plan };
    }

    finalizeRun(
        normalizedPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta: TempoMeta | undefined,
        targetSlotIds: readonly string[] | undefined,
        prepared: PreparedRun,
        runtimeErrors?: ReadonlyMap<string, string>,
    ): SessionPlaybackCommand {
        const merged = this.resolveMerge(prepared, runtimeErrors);
        const { plan } = merged;
        prepared.registry.commit(plan.nextCommitted);
        const effectiveSource = this.controlsSincePrepare.replay(
            prepared,
            prepared.registry,
            merged.effectiveSource,
        );
        const { audition } = prepared;
        // An audition leaves the buffer's baseline in place for the run
        // that ends it.
        if (!audition) {
            this.baselines.commit(
                normalizedPath,
                prepared.registry,
                effectiveSource,
            );
        }

        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        const scheduled = scheduleRunClock(
            settled,
            now,
            trigger,
            effectiveSource,
            tempoMeta,
            this.isSwitchingTo(settled, normalizedPath),
            this.timeline.latestUnlandedAtBar(now),
            prepared.cue?.atBar,
        );
        this.clock = scheduled.clock;

        const command = buildRunCommand({
            atBar: scheduled.atBar,
            audition,
            bufferPath: normalizedPath,
            clock: this.clock,
            plan,
            senderId,
            seq: ++this.playbackSeq,
            song: prepared.cue?.mark,
            source: effectiveSource,
            trigger,
        });
        this.soundingPath = normalizedPath;
        if (!audition) {
            this.activeBufferPath = normalizedPath;
        }
        this.lastCommittedSlotIds = committedClaimIds(
            plan,
            prepared,
            targetSlotIds,
        );
        this.timeline.record(command, now);
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    async validatePrepared(
        normalizedPath: string,
        prepared: PreparedRun,
    ): Promise<{
        runtimeErrors: ReadonlyMap<string, string> | undefined;
        accessedAssets: readonly string[];
    }> {
        if (!this.bridge.validatePlaybackCandidate) {
            return { accessedAssets: [], runtimeErrors: undefined };
        }
        const raw = await this.bridge.validatePlaybackCandidate(
            normalizedPath,
            prepared.runSource,
            prepared.registry,
            prepared.effectiveTargetSet,
        );
        if ('runtimeErrors' in raw) {
            if (raw.plan) {
                this.validatedPlans.set(prepared, raw.plan);
            }
            return {
                accessedAssets: raw.accessedAssets ?? [],
                runtimeErrors: raw.runtimeErrors,
            };
        }
        return { accessedAssets: [], runtimeErrors: raw };
    }

    stop(senderId: string): SessionPlaybackCommand {
        this.activeBufferPath = this.soundingPath = null;
        this.baselines.clear();
        this.lastCommittedSlotIds = [];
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
        this.timeline.record(command, now);
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }
}
