import type { QueuedTrigger } from '@modular/core';
import type { FacetParamResolver, PatchDocumentTree } from '@shoreline/lang';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { SlotRegistry, type SlotMergePlan } from '../dsl/slotRegistry';
import {
    barAtHostMs,
    defaultClock,
    hostMsAtBar,
    settleClockAtHostMs,
    toLocalClockConfig,
} from './clockSync';
import { cachedFacetParamResolver } from './facetParamResolver';
import type { AdoptedRun } from './hostAdoptPlaying';
import {
    commitControlToRegistry,
    patchRunSource,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import { resetSwitchToAwait, scheduleRunClock } from './hostRunClock';
import { buildRunCommand, committedClaimIds } from './hostRunCommand';
import {
    mergedRunSource,
    prepareScopedRun,
    type PreparedRun,
} from './hostRunScope';
import {
    deleteMapKeysUnder,
    matchesOrUnder,
    remapMapKeys,
    remapPath,
} from './sessionPathMaps';
import type { SessionHostBridge } from './sessionTypesInternal';

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private activeBufferPath: string | null = null;
    private readonly committedRegistries = new Map<string, SlotRegistry>();
    /** The merge each prepared run's validation ran and passed. */
    private readonly validatedPlans = new WeakMap<PreparedRun, SlotMergePlan>();
    /**
     * Control edits committed into the latest prepared run's buffer since it
     * was prepared, which its commit replays over its own merge so a run that
     * waited on validation or the prepare barrier never reverts them.
     */
    private controlsSincePrepare: {
        prepared: PreparedRun;
        path: string;
        edits: Array<{
            intent: SemanticControlIntent;
            options: LiveControlCommitOptions;
        }>;
    } | null = null;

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
        this.committedRegistries.clear();
        this.committedRegistries.set(run.bufferPath, run.registry);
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
        remapMapKeys(this.committedRegistries, oldNorm, newNorm);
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
        deleteMapKeysUnder(this.committedRegistries, normalized);
    }

    private lastCommittedSlotIds: string[] = [];

    getLastCommittedSlotIds(): readonly string[] {
        return this.lastCommittedSlotIds;
    }

    getCommittedSlotSources(
        normalizedPath: string,
    ): ReadonlyMap<string, string> | null {
        const reg = this.committedRegistries.get(normalizedPath);
        if (!reg) {
            return null;
        }
        const out = new Map<string, string>();
        for (const [id, snap] of reg.snapshots) {
            out.set(id, snap.sourceText);
        }
        return out;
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
        if (!this.isPlayingBuffer(normalizedPath)) {
            return false;
        }
        const reg = this.committedRegistries.get(normalizedPath);
        if (!reg) {
            return false;
        }
        const committed = commitControlToRegistry(reg, intent, options);
        if (!committed) {
            return false;
        }
        if (this.controlsSincePrepare?.path === normalizedPath) {
            this.controlsSincePrepare.edits.push({ intent, options });
        }
        if (
            this.lastPlayback?.kind === 'run' &&
            this.lastPlayback.bufferPath === normalizedPath
        ) {
            const nextSource = patchRunSource(
                this.lastPlayback.source,
                committed,
                intent,
                options,
            );
            if (nextSource !== null) {
                this.lastPlayback = {
                    ...this.lastPlayback,
                    source: nextSource,
                };
            }
        }
        return true;
    }

    /** `sourceTree`, when given, is `source` already parsed. */
    prepareRun(
        normalizedPath: string,
        source: string,
        targetSlotIds?: readonly string[],
        excludedClaimIds?: ReadonlySet<string>,
        sourceTree?: PatchDocumentTree,
    ): PreparedRun {
        // A buffer without a baseline gets a detached registry that joins
        // `committedRegistries` only when `finalizeRun` commits it, so a run
        // that fails or is superseded leaves every baseline untouched.
        const registry =
            this.committedRegistries.get(normalizedPath) ?? new SlotRegistry();
        const prepared = prepareScopedRun(
            registry,
            source,
            targetSlotIds,
            excludedClaimIds,
            this.paramResolver,
            sourceTree,
        );
        this.controlsSincePrepare = {
            edits: [],
            path: normalizedPath,
            prepared,
        };
        return prepared;
    }

    /** Stops recording control edits for a prepared run that will not commit. */
    forgetPrepared(): void {
        this.controlsSincePrepare = null;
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
        tempoMeta:
            | { tempo: number; numerator: number; denominator: number }
            | undefined,
        targetSlotIds: readonly string[] | undefined,
        prepared: PreparedRun,
        runtimeErrors?: ReadonlyMap<string, string>,
    ): SessionPlaybackCommand {
        const merged = this.resolveMerge(prepared, runtimeErrors);
        const { plan } = merged;
        prepared.registry.commit(plan.nextCommitted);
        let effectiveSource = merged.effectiveSource;
        const replayed =
            this.controlsSincePrepare?.prepared === prepared
                ? this.controlsSincePrepare.edits
                : [];
        this.controlsSincePrepare = null;
        for (const { intent, options } of replayed) {
            const committed = commitControlToRegistry(
                prepared.registry,
                intent,
                options,
            );
            if (committed) {
                effectiveSource =
                    patchRunSource(
                        effectiveSource,
                        committed,
                        intent,
                        options,
                    ) ?? effectiveSource;
            }
        }
        // Only the playing buffer keeps a committed baseline.
        this.committedRegistries.clear();
        this.committedRegistries.set(normalizedPath, prepared.registry);

        const now = Date.now();
        const settled = settleClockAtHostMs(this.clock, now);
        const scheduled = scheduleRunClock(
            settled,
            now,
            trigger,
            effectiveSource,
            tempoMeta,
            this.isSwitchingTo(settled, normalizedPath),
        );
        this.clock = scheduled.clock;

        const command = buildRunCommand({
            atBar: scheduled.atBar,
            bufferPath: normalizedPath,
            clock: this.clock,
            plan,
            senderId,
            seq: ++this.playbackSeq,
            source: effectiveSource,
            trigger,
        });
        this.activeBufferPath = normalizedPath;
        this.lastCommittedSlotIds = committedClaimIds(
            plan,
            prepared,
            targetSlotIds,
        );
        this.lastPlayback = command;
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
        this.activeBufferPath = null;
        this.committedRegistries.clear();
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
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }
}
