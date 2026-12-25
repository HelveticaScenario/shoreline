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
    commitControls,
    type ControlEdit,
    type LiveControlCommitOptions,
} from './hostCommittedControl';
import {
    commitControlTo,
    nothingPlaying,
    remapPlaying,
    withoutPath,
    type PlayingState,
} from './hostQueuedRuns';
import { resetSwitchToAwait, scheduleRunClock } from './hostRunClock';
import { buildRunCommand } from './hostRunCommand';
import { HostRunQueue, type CancelledRuns } from './hostRunQueue';
import {
    mergedRunSource,
    prepareScopedRun,
    type PreparedRun,
} from './hostRunScope';
import { parseTree, type ParsedText } from './hostSlotTree';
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
    /** What the last committed run plays, though it may wait for its bar. */
    private committed: PlayingState = nothingPlaying(defaultClock(), null);
    private playbackSeq = 0;
    /** What the validation of each prepared run that passed it gave. */
    private readonly validations = new WeakMap<
        PreparedRun,
        PlaybackValidationResult
    >();
    /**
     * Control edits made in any buffer since the run in flight began, in
     * order. Its text and its merge each keep those made after them, so a run
     * that waits on validation or the prepare barrier never reverts one.
     */
    private controls: ControlEdit[] | null = null;
    /** The `controlMark` of each prepared run's merge. */
    private readonly mergeMarks = new WeakMap<PreparedRun, number>();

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
        return settleClockAtHostMs(this.committed.clock, Date.now());
    }

    getActiveBufferPath(): string | null {
        return this.committed.bufferPath;
    }

    isPlayingBuffer(normalizedPath: string): boolean {
        return this.committed.bufferPath === normalizedPath;
    }

    /** The buffer still heard while a switch to another waits for its bar. */
    getSoundingPath(): string | null {
        return this.queue.getSoundingPath(Date.now());
    }

    /** Whether the engines play `normalizedPath`, or do from the next bar. */
    isHeard(normalizedPath: string): boolean {
        return (
            this.isPlayingBuffer(normalizedPath) ||
            this.getSoundingPath() === normalizedPath
        );
    }

    getLastPlayback(): SessionPlaybackCommand | null {
        return this.committed.lastPlayback;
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
        const clock = settleClockAtHostMs(this.committed.clock, now);
        const last = this.committed.lastPlayback;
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
        return resetSwitchToAwait(
            settleClockAtHostMs(this.committed.clock, now),
            now,
            trigger,
            this.isSwitchingTo(normalizedPath),
        );
    }

    private isSwitchingTo(normalizedPath: string): boolean {
        const { bufferPath } = this.committed;
        return bufferPath !== null && bufferPath !== normalizedPath;
    }

    /** Takes `run`, the patch the engine already plays, as the session's first run. */
    adopt(run: AdoptedRun): void {
        const { bufferPath, clock, command, registry } = run;
        this.committed = {
            bufferPath,
            clock,
            lastPlayback: { ...command, seq: ++this.playbackSeq },
            registry,
        };
        this.queue.forget();
    }

    /** Whether an update waits for its bar. */
    hasQueued(): boolean {
        return this.queue.waiting(Date.now()) !== null;
    }

    /** When the last run lands, or landed. */
    private landingMs(): number {
        const last = this.committed.lastPlayback;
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

    /**
     * Takes `senderId`'s runs out of the update waiting for its bar. The
     * engines drop that update, what plays becomes the baseline again, and
     * everyone else's runs in it are owed.
     */
    cancelQueued(senderId: string): Omit<CancelledRuns, 'restored'> {
        const now = Date.now();
        const { restored, ...cancelled } = this.queue.cancel(
            senderId,
            this.committed,
            now,
        );
        if (restored) {
            this.restore(restored, senderId, now);
        }
        return cancelled;
    }

    /** Has every engine drop the queued update and play `restored` on. */
    private restore(
        restored: PlayingState,
        senderId: string,
        now: number,
    ): void {
        const { lastPlayback } = restored;
        if (lastPlayback?.kind !== 'run') {
            this.sendStop(senderId);
            return;
        }
        const clock = settleClockAtHostMs(restored.clock, now);
        this.committed = { ...restored, clock };
        const { bufferPath, seq, source } = lastPlayback;
        this.send({
            clock: { ...clock },
            kind: 'cancel',
            playing: { bufferPath, seq, source },
            senderId,
            seq: ++this.playbackSeq,
        });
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

    publishClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.committed.clock, 0));
    }

    /** The run that queues the owed ones again: their merge, with no new text. */
    prepareOwed(): PreparedRun {
        const prepared = this.queue.prepareOwed(this.committed);
        this.mergeMarks.set(prepared, this.controlMark());
        return prepared;
    }

    private committedRegistry(path: string): SlotRegistry | null {
        const { bufferPath, registry } = this.committed;
        return bufferPath === path ? registry : null;
    }

    remapPath(oldNorm: string, newNorm: string): void {
        this.committed = remapPlaying(this.committed, oldNorm, newNorm);
        this.queue.remapPath(oldNorm, newNorm);
    }

    deletePath(normalized: string): void {
        this.committed = withoutPath(this.committed, normalized);
        this.queue.deletePath(normalized);
    }

    getCommittedSlotSources(
        normalizedPath: string,
    ): ReadonlyMap<string, string> | null {
        const reg =
            this.committedRegistry(normalizedPath) ??
            this.queue.getSoundingRegistry(normalizedPath, Date.now());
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
     * scoped patch run. Returns whether that baseline changed.
     */
    applyLiveControlToCommitted(
        normalizedPath: string,
        intent: SemanticControlIntent,
        options: LiveControlCommitOptions = {},
    ): boolean {
        const edit = { intent, options, path: normalizedPath };
        this.controls?.push(edit);
        this.queue.applyControl(edit);
        return commitControlTo(this.committed, edit);
    }

    /** Where the control edits made from here on start, for the run in flight. */
    controlMark(): number {
        this.controls ??= [];
        return this.controls.length;
    }

    /** Stops noting control edits, as no run is in flight. */
    forgetControls(): void {
        this.controls = null;
    }

    private controlsSince(mark: number, path: string): ControlEdit[] {
        return (this.controls ?? [])
            .slice(mark)
            .filter((edit) => edit.path === path);
    }

    /** `text` of `path`, read at `mark`, with the control edits made since. */
    withControlsSince(
        mark: number,
        path: string,
        text: ParsedText,
    ): ParsedText {
        const edits = this.controlsSince(mark, path);
        if (edits.length === 0) {
            return text;
        }
        const slots = new SlotRegistry();
        slots.commit(slots.planMerge(text.tree).nextCommitted);
        const source = commitControls(slots, text.source, edits);
        return { source, tree: parseTree(source) };
    }

    /** `sourceTree`, when given, is `source` already parsed. */
    prepareRun(
        normalizedPath: string,
        source: string,
        editsOfOthers: ReadonlySet<string> = new Set(),
        sourceTree?: PatchDocumentTree,
    ): PreparedRun {
        const prepared = prepareScopedRun(
            this.committedRegistry(normalizedPath) ?? new SlotRegistry(),
            source,
            editsOfOthers,
            this.paramResolver,
            sourceTree,
        );
        this.mergeMarks.set(prepared, this.controlMark());
        return prepared;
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

    /** `isRequeue` marks the run that queues the owed ones again. */
    finalizeRun(
        normalizedPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        prepared: PreparedRun,
        isRequeue = false,
    ): SessionPlaybackCommand {
        const { effectiveSource, plan } = this.resolveMerge(prepared);
        const now = Date.now();
        const playing = this.queue.waiting(now)?.playing ?? this.committed;
        const before = prepared.registry.snapshots;
        const registry = new SlotRegistry();
        registry.commit(plan.nextCommitted);
        const source = commitControls(
            registry,
            effectiveSource,
            this.controlsSince(this.mergeMarks.get(prepared)!, normalizedPath),
        );
        const runs = this.queue.takeRuns(
            isRequeue
                ? null
                : {
                      after: registry.snapshots,
                      before: before.size > 0 ? before : null,
                      bufferPath: normalizedPath,
                      senderId,
                      trigger,
                  },
        );

        const settled = settleClockAtHostMs(this.committed.clock, now);
        const { atBar, clock } = scheduleRunClock(
            settled,
            now,
            trigger,
            this.validations.get(prepared)?.transport ?? DEFAULT_TRANSPORT,
            this.isSwitchingTo(normalizedPath),
        );
        const isWaiting =
            settled.playing && trigger !== 'Immediate' && atBar !== undefined;
        this.queue.setQueued(isWaiting ? { playing, runs } : null);

        const command = buildRunCommand({
            atBar,
            bufferPath: normalizedPath,
            clock,
            senderId,
            seq: ++this.playbackSeq,
            source,
            trigger,
        });
        this.committed = {
            bufferPath: normalizedPath,
            clock,
            lastPlayback: command,
            registry,
        };
        this.send(command);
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
        this.queue.forget();
        return this.sendStop(senderId);
    }

    private sendStop(senderId: string): SessionPlaybackCommand {
        const now = Date.now();
        const settled = settleClockAtHostMs(this.committed.clock, now);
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
        this.committed = nothingPlaying(clock, command);
        this.send(command);
        return command;
    }
}
