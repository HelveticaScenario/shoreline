import type { QueuedTrigger } from '@modular/core';
import type { FacetParamResolver, PatchDocumentTree } from '@shoreline/lang';
import type {
    SemanticControlIntent,
    SessionCancelRunResult,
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
    withControl,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import { remapPlayback, type PlayingState } from './hostQueuedRuns';
import { resetSwitchToAwait, scheduleRunClock } from './hostRunClock';
import { buildRunCommand } from './hostRunCommand';
import { HostRunQueue } from './hostRunQueue';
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
import type {
    PlaybackValidationResult,
    SessionHostBridge,
} from './sessionTypesInternal';

/** What a patch that sets no tempo or time signature plays at. */
const DEFAULT_TRANSPORT = { denominator: 4, numerator: 4, tempo: 120 };

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private activeBufferPath: string | null = null;
    private readonly committedRegistries = new Map<string, SlotRegistry>();
    /** What the validation of each prepared run that passed it gave. */
    private readonly validations = new WeakMap<
        PreparedRun,
        PlaybackValidationResult
    >();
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

    private readonly queue: HostRunQueue;
    private readonly paramResolver: () => FacetParamResolver | undefined;

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {
        this.paramResolver = cachedFacetParamResolver(bridge.getSchemas);
        this.queue = new HostRunQueue(
            () => this.landingMs(),
            this.paramResolver,
        );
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
        this.queue.forget();
    }

    /** Whether an update waits for its bar. */
    hasQueued(): boolean {
        return this.queue.waiting(Date.now()) !== null;
    }

    /** When the last run lands, or landed. */
    private landingMs(): number {
        const last = this.lastPlayback;
        return last?.kind === 'run' && last.atBar !== undefined
            ? hostMsAtBar(last.clock, last.atBar)
            : 0;
    }

    getOwed(): ReturnType<HostRunQueue['getOwed']> {
        return this.queue.getOwed();
    }

    forgetOwed(): void {
        this.queue.forgetOwed();
    }

    /** What the last committed run plays. */
    private committedState(): PlayingState {
        const bufferPath = this.activeBufferPath;
        const registry = new SlotRegistry();
        registry.commit(
            (bufferPath !== null &&
                this.committedRegistries.get(bufferPath)?.snapshots) ||
                new Map(),
        );
        return {
            bufferPath,
            clock: this.clock,
            lastPlayback: this.lastPlayback,
            registry,
        };
    }

    /**
     * Takes `senderId`'s runs out of the update waiting for its bar. The
     * engines drop that update, what plays becomes the baseline again, and
     * everyone else's runs in it are owed. `changed` says whether that
     * happened, or the owed runs changed.
     */
    cancelQueued(senderId: string): {
        outcome: SessionCancelRunResult;
        changed: boolean;
    } {
        const now = Date.now();
        const { changed, outcome, restored } = this.queue.cancel(
            senderId,
            this.activeBufferPath,
            now,
        );
        if (!restored) {
            return { changed, outcome };
        }
        const { bufferPath, clock, lastPlayback, registry } = restored;
        this.activeBufferPath = bufferPath;
        this.lastPlayback = lastPlayback;
        this.clock = settleClockAtHostMs(clock, now);
        this.committedRegistries.clear();
        if (bufferPath !== null) {
            this.committedRegistries.set(bufferPath, registry);
        }
        const command: SessionPlaybackCommand = {
            clock: { ...this.clock },
            kind: 'cancel',
            playing:
                lastPlayback?.kind === 'run'
                    ? {
                          bufferPath: lastPlayback.bufferPath,
                          source: lastPlayback.source,
                      }
                    : null,
            senderId,
            seq: ++this.playbackSeq,
        };
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return { changed, outcome };
    }

    /** The run that queues the owed ones again: their merge, with no new text. */
    prepareOwed(): PreparedRun {
        const { path, prepared } = this.queue.prepareOwed(
            this.committedState(),
        );
        this.controlsSincePrepare = { edits: [], path, prepared };
        return prepared;
    }

    /** The baseline a run of `path` merges onto, with the owed runs in it. */
    private registryFor(path: string): SlotRegistry {
        return (
            this.queue.registryWithOwed(path, this.committedState()) ??
            this.committedRegistries.get(path) ??
            new SlotRegistry()
        );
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
        this.lastPlayback = remapPlayback(this.lastPlayback, oldNorm, newNorm);
        remapMapKeys(this.committedRegistries, oldNorm, newNorm);
        this.queue.remapPath(oldNorm, newNorm);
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
        this.queue.deletePath(normalized);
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
        this.lastPlayback = withControl(
            this.lastPlayback,
            normalizedPath,
            committed,
            intent,
            options,
        );
        this.queue.applyControl(normalizedPath, intent, options);
        return true;
    }

    /** `sourceTree`, when given, is `source` already parsed. */
    prepareRun(
        normalizedPath: string,
        source: string,
        editsOfOthers: ReadonlySet<string> = new Set(),
        sourceTree?: PatchDocumentTree,
    ): PreparedRun {
        // A buffer without a baseline gets a detached registry that joins
        // `committedRegistries` only when `finalizeRun` commits it, so a run
        // that fails or is superseded leaves every baseline untouched.
        const registry = this.registryFor(normalizedPath);
        const prepared = prepareScopedRun(
            registry,
            source,
            editsOfOthers,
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
    resolveMerge(prepared: PreparedRun): {
        effectiveSource: string;
        plan: SlotMergePlan;
    } {
        const { effectiveTargetSet, registry, tree } = prepared;
        const plan =
            this.validations.get(prepared)?.plan ??
            registry.planMerge(tree, effectiveTargetSet);
        return { effectiveSource: mergedRunSource(prepared, plan), plan };
    }

    finalizeRun(
        normalizedPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        prepared: PreparedRun,
    ): SessionPlaybackCommand {
        const merged = this.resolveMerge(prepared);
        const { plan } = merged;
        const now = Date.now();
        const playing =
            this.queue.waiting(now)?.playing ?? this.committedState();
        const runs = this.queue.takeRuns(prepared, {
            after: plan.nextCommitted,
            before: prepared.registry.snapshots,
            bufferPath: normalizedPath,
            senderId,
            trigger,
        });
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

        const settled = settleClockAtHostMs(this.clock, now);
        const scheduled = scheduleRunClock(
            settled,
            now,
            trigger,
            this.validations.get(prepared)?.transport ?? DEFAULT_TRANSPORT,
            this.isSwitchingTo(settled, normalizedPath),
        );
        this.clock = scheduled.clock;
        const isWaiting =
            settled.playing &&
            trigger !== 'Immediate' &&
            scheduled.atBar !== undefined;
        this.queue.setQueued(isWaiting ? { playing, runs } : null);

        const command = buildRunCommand({
            atBar: scheduled.atBar,
            bufferPath: normalizedPath,
            clock: this.clock,
            senderId,
            seq: ++this.playbackSeq,
            source: effectiveSource,
            trigger,
        });
        this.activeBufferPath = normalizedPath;
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    /** Its errors name lines of `editorSource`, the buffer the run came from. */
    async validatePrepared(
        normalizedPath: string,
        prepared: PreparedRun,
        editorSource: string,
    ): Promise<{ accessedAssets: readonly string[] }> {
        if (!this.bridge.validatePlaybackCandidate) {
            return { accessedAssets: [] };
        }
        const validation = await this.bridge.validatePlaybackCandidate(
            normalizedPath,
            prepared.runSource,
            prepared.registry,
            prepared.effectiveTargetSet,
            editorSource,
        );
        this.validations.set(prepared, validation);
        return { accessedAssets: validation.accessedAssets ?? [] };
    }

    stop(senderId: string): SessionPlaybackCommand {
        this.activeBufferPath = null;
        this.committedRegistries.clear();
        this.queue.forget();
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
