import type { QueuedTrigger } from '@modular/core';
import {
    applyEdits,
    belongsToSlot,
    buildPatchDocumentTree,
    createFacetParamResolver,
    diffSlotFacets,
    facetCovers,
    facetsConflict,
    makeFacetId,
    parseFacetId,
    parseShoreline,
    spliceSlotFacets,
    type CodeStyle,
    type FacetParamResolver,
    type PatchDocumentTree,
    type SourceEdit,
} from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import { applyLiveControlIntentToSlotSources } from '../../shared/liveControlSlotSync';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { assembleCommittedSource, SlotRegistry } from '../dsl/slotRegistry';
import {
    barAtHostMs,
    defaultClock,
    settleClockAtHostMs,
    toLocalClockConfig,
} from './clockSync';
import type { SessionHostBridge } from './sessionTypesInternal';

const PLAY_START_LEAD_MS = 220;
const DEFAULT_PATCH_TEMPO = 120;
const DEFAULT_PATCH_NUMERATOR = 4;
const DEFAULT_PATCH_DENOMINATOR = 4;

/** Convert a wall-clock lead time in ms to bars at the given tempo and time signature. */
function msToBars(
    ms: number,
    tempo: number,
    numerator: number,
    denominator: number,
): number {
    const quartersPerBar =
        (Math.max(1, numerator) * 4) / Math.max(1, denominator);
    return (ms * tempo) / (60_000 * quartersPerBar);
}

export function remapPath(
    value: string,
    oldNorm: string,
    newNorm: string,
): string {
    if (value === oldNorm) {
        return newNorm;
    }
    const prefix = `${oldNorm}/`;
    if (value.startsWith(prefix)) {
        return `${newNorm}/${value.slice(prefix.length)}`;
    }
    return value;
}

export function matchesOrUnder(value: string, target: string): boolean {
    return value === target || value.startsWith(`${target}/`);
}

/**
 * Authoritative Host clock timeline and playback sequencer.
 */
export class HostPlaybackController {
    private clock: SessionClockState = defaultClock();
    private playbackSeq = 0;
    private lastPlayback: SessionPlaybackCommand | null = null;
    private activeBufferPath: string | null = null;
    private readonly committedRegistries = new Map<string, SlotRegistry>();

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {}

    private paramResolver(): FacetParamResolver | undefined {
        const schemas = this.bridge.getSchemas?.();
        return schemas && schemas.length > 0
            ? createFacetParamResolver(schemas)
            : undefined;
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
        const nextRegs = new Map<string, SlotRegistry>();
        for (const [path, reg] of this.committedRegistries) {
            nextRegs.set(remapPath(path, oldNorm, newNorm), reg);
        }
        this.committedRegistries.clear();
        for (const [path, reg] of nextRegs) {
            this.committedRegistries.set(path, reg);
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
        for (const path of [...this.committedRegistries.keys()]) {
            if (matchesOrUnder(path, normalized)) {
                this.committedRegistries.delete(path);
            }
        }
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
        options: { style?: CodeStyle; fromTrackOverride?: boolean } = {},
    ): boolean {
        if (!this.isPlayingBuffer(normalizedPath)) {
            return false;
        }
        const reg = this.committedRegistries.get(normalizedPath);
        if (!reg) {
            return false;
        }
        const slotSources = new Map<string, string>();
        for (const [id, snap] of reg.snapshots) {
            slotSources.set(id, snap.sourceText);
        }
        const updated = applyLiveControlIntentToSlotSources(
            slotSources,
            intent,
            options,
        );
        if (!updated) {
            return false;
        }
        const existing = reg.snapshots.get(updated.slotId);
        const nextCommitted = new Map(reg.snapshots);
        if (existing) {
            nextCommitted.set(updated.slotId, {
                ...existing,
                sourceText: updated.nextSourceText,
            });
        } else if (updated.slotId.startsWith('setting:')) {
            nextCommitted.set(updated.slotId, {
                hardDeps: [],
                id: updated.slotId,
                kind: 'globalSetting',
                name: updated.slotId.slice('setting:'.length),
                order: nextCommitted.size,
                sourceText: updated.nextSourceText,
                symbolicDeps: [],
                version: 1,
            });
        } else {
            return false;
        }
        reg.commit(nextCommitted);
        if (
            this.lastPlayback?.kind === 'run' &&
            this.lastPlayback.bufferPath === normalizedPath
        ) {
            const patched = computeSemanticControlCommit(
                this.lastPlayback.source,
                intent,
                options,
            );
            if (patched.result.applied && patched.nextSource !== undefined) {
                this.lastPlayback = {
                    ...this.lastPlayback,
                    source: patched.nextSource,
                };
            }
        }
        return true;
    }

    prepareRun(
        normalizedPath: string,
        source: string,
        targetSlotIds?: readonly string[],
        excludedClaimIds?: ReadonlySet<string>,
    ): {
        registry: SlotRegistry;
        runSource: string;
        tree: PatchDocumentTree;
        effectiveTargetSet: Set<string> | undefined;
        partialAppliedBySlot: Map<string, readonly string[]>;
        noopClaimIds: string[];
        spliceEdits: SourceEdit[];
    } {
        const parsedLive = parseShoreline(source, {
            cache: false,
            recover: true,
        });
        const liveTree = buildPatchDocumentTree(parsedLive);
        // Switching to a different playing buffer resets stale registries from
        // prior buffers so only the active playing patch has a committed baseline.
        if (
            this.activeBufferPath !== null &&
            this.activeBufferPath !== normalizedPath
        ) {
            for (const p of [...this.committedRegistries.keys()]) {
                if (p !== normalizedPath) {
                    this.committedRegistries.delete(p);
                }
            }
        }
        let registry = this.committedRegistries.get(normalizedPath);
        if (!registry) {
            registry = new SlotRegistry();
            this.committedRegistries.set(normalizedPath, registry);
        }

        // Partition target / excluded claims into top-level slot IDs and
        // sub-slot semantic facets (`track:kick::tr808.kick.tone`, `track:kick::state`, etc.).
        const partialAppliedBySlot = new Map<string, readonly string[]>();
        const noopClaimIds: string[] = [];
        const spliceEdits: SourceEdit[] = [];
        let effectiveTargetSet: Set<string> | undefined;

        if (targetSlotIds !== undefined) {
            const rawTargetSet = new Set(targetSlotIds);
            effectiveTargetSet = new Set<string>();
            const subFacetsBySlot = new Map<string, Set<string>>();

            for (const claimId of targetSlotIds) {
                const { facetKey, slotId } = parseFacetId(claimId);
                if (facetKey === null) {
                    effectiveTargetSet.add(slotId);
                } else {
                    let set = subFacetsBySlot.get(slotId);
                    if (!set) {
                        set = new Set();
                        subFacetsBySlot.set(slotId, set);
                    }
                    set.add(claimId);
                }
            }

            for (const [slotId, subFacets] of subFacetsBySlot) {
                if (effectiveTargetSet.has(slotId)) {
                    continue;
                }
                const liveSlot = liveTree.byId.get(slotId);
                const committed = registry.snapshots.get(slotId);
                if (!liveSlot) {
                    const deleteId = makeFacetId(slotId, 'delete');
                    if (committed && subFacets.has(deleteId)) {
                        effectiveTargetSet.add(slotId);
                        partialAppliedBySlot.set(slotId, [deleteId]);
                    }
                    continue;
                }
                if (!committed) {
                    // Brand-new slot with no committed baseline yet: apply the whole slot.
                    effectiveTargetSet.add(slotId);
                    continue;
                }
                const spliced = spliceSlotFacets(
                    committed.sourceText,
                    liveSlot.sourceText,
                    slotId,
                    rawTargetSet,
                    this.paramResolver(),
                );
                if (spliced.changed) {
                    effectiveTargetSet.add(slotId);
                    // Also release any explicit parent sub-facet claim (e.g.
                    // `::body` or `::enosc`) that covers no remaining dirty facets.
                    const fullyClearedParents = [...subFacets].filter(
                        (cid) =>
                            !spliced.remainingFacetIds.some((rem) =>
                                facetCovers(cid, rem),
                            ),
                    );
                    partialAppliedBySlot.set(slotId, [
                        ...new Set([
                            ...spliced.appliedFacetIds,
                            ...fullyClearedParents,
                        ]),
                    ]);
                    if (spliced.sourceText !== liveSlot.sourceText) {
                        spliceEdits.push({
                            end: liveSlot.span.end,
                            start: liveSlot.span.start,
                            text: spliced.sourceText,
                        });
                    }
                } else if (spliced.fullyApplied) {
                    // Owned sub-facets genuinely matched committed audio (reverted/clean).
                    for (const fid of subFacets) {
                        noopClaimIds.push(fid);
                    }
                }
            }
        } else if (excludedClaimIds && excludedClaimIds.size > 0) {
            // Unscoped run while other peers hold claims: protect whole-slot
            // claims AND sub-slot facet claims held by other peers.
            const excludedWhole = new Set<string>();
            const excludedSubBySlot = new Map<string, Set<string>>();
            for (const cid of excludedClaimIds) {
                const { facetKey, slotId } = parseFacetId(cid);
                if (facetKey === null) {
                    excludedWhole.add(slotId);
                } else {
                    let set = excludedSubBySlot.get(slotId);
                    if (!set) {
                        set = new Set();
                        excludedSubBySlot.set(slotId, set);
                    }
                    set.add(cid);
                }
            }
            effectiveTargetSet = new Set<string>();
            for (const slot of liveTree.slots) {
                if (slot.kind === 'type' || excludedWhole.has(slot.id)) {
                    continue;
                }
                const subExcl = excludedSubBySlot.get(slot.id);
                const committed = registry.snapshots.get(slot.id);
                if (subExcl && committed) {
                    const resolver = this.paramResolver();
                    const diff = diffSlotFacets(
                        committed.sourceText,
                        slot.sourceText,
                        slot.id,
                        0,
                        resolver,
                    );
                    const allowed = new Set<string>();
                    for (const f of diff.facets) {
                        const blockedByOther = [...subExcl].some((ex) =>
                            facetsConflict(ex, f.facetId),
                        );
                        if (!blockedByOther) {
                            allowed.add(f.facetId);
                        }
                    }
                    if (allowed.size > 0) {
                        const spliced = spliceSlotFacets(
                            committed.sourceText,
                            slot.sourceText,
                            slot.id,
                            allowed,
                            resolver,
                        );
                        if (spliced.changed) {
                            effectiveTargetSet.add(slot.id);
                            partialAppliedBySlot.set(
                                slot.id,
                                spliced.appliedFacetIds,
                            );
                            if (spliced.sourceText !== slot.sourceText) {
                                spliceEdits.push({
                                    end: slot.span.end,
                                    start: slot.span.start,
                                    text: spliced.sourceText,
                                });
                            }
                        }
                    }
                } else if (!subExcl) {
                    effectiveTargetSet.add(slot.id);
                }
            }
            // Include committed-but-deleted slots that are NOT owned by another peer.
            for (const committedId of registry.snapshots.keys()) {
                if (
                    !liveTree.byId.has(committedId) &&
                    !excludedWhole.has(committedId) &&
                    !excludedSubBySlot.has(committedId)
                ) {
                    effectiveTargetSet.add(committedId);
                }
            }
        }

        const runSource =
            spliceEdits.length > 0
                ? applyEdits(source, spliceEdits).text
                : source;
        const tree =
            spliceEdits.length > 0
                ? buildPatchDocumentTree(
                      parseShoreline(runSource, {
                          cache: false,
                          recover: true,
                      }),
                  )
                : liveTree;

        return {
            effectiveTargetSet,
            noopClaimIds,
            partialAppliedBySlot,
            registry,
            runSource,
            spliceEdits,
            tree,
        };
    }

    /**
     * Resolve the exact merged source that `finalizeRun` will commit, without
     * mutating the registry. Used to pre-compile and stage the identical patch
     * on Host and every Guest during the Phase-1 prepare barrier.
     */
    resolveMerge(
        prepared: ReturnType<HostPlaybackController['prepareRun']>,
        runtimeErrors?: ReadonlyMap<string, string>,
    ): {
        effectiveSource: string;
        plan: ReturnType<SlotRegistry['planMerge']>;
    } {
        const { effectiveTargetSet, registry, runSource, spliceEdits, tree } =
            prepared;
        const plan = registry.planMerge(
            tree,
            runtimeErrors && runtimeErrors.size > 0 ? runtimeErrors : undefined,
            effectiveTargetSet,
        );
        let effectiveSource: string;
        if (
            plan.isComplete &&
            !effectiveTargetSet &&
            spliceEdits.length === 0
        ) {
            effectiveSource = runSource;
        } else if (plan.orderedCommitted.length > 0 || plan.isComplete) {
            effectiveSource = assembleCommittedSource(plan.orderedCommitted);
        } else if (effectiveTargetSet && effectiveTargetSet.size === 0) {
            throw new Error(
                'Cannot run claimed tracks: you have no claimed tracks in this buffer',
            );
        } else {
            throw new Error(
                'Cannot start playback: no valid slots in patch yet',
            );
        }
        return { effectiveSource, plan };
    }

    finalizeRun(
        normalizedPath: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta:
            | { tempo: number; numerator: number; denominator: number }
            | undefined,
        targetSlotIds: readonly string[] | undefined,
        prepared: ReturnType<HostPlaybackController['prepareRun']>,
        runtimeErrors?: ReadonlyMap<string, string>,
    ): SessionPlaybackCommand {
        const {
            effectiveTargetSet,
            noopClaimIds,
            partialAppliedBySlot,
            registry,
        } = prepared;

        const { effectiveSource, plan } = this.resolveMerge(
            prepared,
            runtimeErrors,
        );
        const { diff, slotStatuses } = plan;
        registry.commit(plan.nextCommitted);

        const now = Date.now();
        this.clock = settleClockAtHostMs(this.clock, now);
        const parsedMeta = extractPatchTempoMeta(
            effectiveSource,
            normalizedPath,
        );
        const nextTempo =
            tempoMeta?.tempo ?? parsedMeta.tempo ?? DEFAULT_PATCH_TEMPO;
        const nextNum =
            tempoMeta?.numerator ??
            parsedMeta.numerator ??
            DEFAULT_PATCH_NUMERATOR;
        const nextDen =
            tempoMeta?.denominator ??
            parsedMeta.denominator ??
            DEFAULT_PATCH_DENOMINATOR;

        const switchingBuffer =
            this.clock.playing &&
            this.activeBufferPath !== null &&
            this.activeBufferPath !== normalizedPath;
        const pendingResetSwitch =
            this.clock.playing && this.clock.nextResetBar === true;
        const needsTransportReset = switchingBuffer || pendingResetSwitch;

        let atBar: number | undefined;
        if (
            !this.clock.playing ||
            (needsTransportReset && trigger === 'Immediate')
        ) {
            this.clock = {
                denominator: nextDen,
                numerator: nextNum,
                originBar: 0,
                originHostMs: now + PLAY_START_LEAD_MS,
                playing: true,
                tempo: nextTempo,
            };
            atBar = 0;
        } else {
            const currentBar = barAtHostMs(this.clock, now);
            const leadBars = msToBars(
                PLAY_START_LEAD_MS,
                this.clock.tempo,
                this.clock.numerator,
                this.clock.denominator,
            );
            if (trigger === 'NextBar') {
                atBar = Math.ceil(currentBar + leadBars);
            } else if (trigger === 'NextBeat') {
                const beatStep = 1 / Math.max(1, this.clock.numerator);
                atBar =
                    Math.ceil((currentBar + leadBars) / beatStep) * beatStep;
            }
            const rateChanged =
                nextTempo !== this.clock.tempo ||
                nextNum !== this.clock.numerator ||
                nextDen !== this.clock.denominator;
            if (atBar !== undefined) {
                // Quantized update: hold the active tempo/time-signature until
                // `atBar` so neither audio nor transport display jumps early.
                // When switching to a different patch buffer, also restart the
                // transport bar at 0 atomically at `atBar`.
                const scheduleTransition = rateChanged || needsTransportReset;
                this.clock = {
                    denominator: this.clock.denominator,
                    ...(scheduleTransition
                        ? {
                              nextDenominator: nextDen,
                              nextNumerator: nextNum,
                              nextOriginBar: atBar,
                              ...(needsTransportReset
                                  ? { nextResetBar: true }
                                  : {}),
                              nextTempo,
                          }
                        : {}),
                    numerator: this.clock.numerator,
                    originBar: this.clock.originBar,
                    originHostMs: this.clock.originHostMs,
                    playing: true,
                    tempo: this.clock.tempo,
                };
            } else if (rateChanged) {
                this.clock = {
                    denominator: nextDen,
                    numerator: nextNum,
                    originBar: currentBar,
                    originHostMs: now,
                    playing: true,
                    tempo: nextTempo,
                };
            } else {
                // Immediate update at the active rate clears any superseded
                // pending transition from an earlier queued update.
                this.clock = {
                    denominator: this.clock.denominator,
                    numerator: this.clock.numerator,
                    originBar: this.clock.originBar,
                    originHostMs: this.clock.originHostMs,
                    playing: true,
                    tempo: this.clock.tempo,
                };
            }
        }

        const updatedSlots = [...diff.addedSlots, ...diff.updatedSlots];
        const brokenStatuses = slotStatuses.filter(
            (s) =>
                (s.status === 'stale_running' || s.status === 'hole') &&
                s.reason !== 'unclaimed',
        );
        const brokenHoleSlots = brokenStatuses
            .filter((s) => s.status === 'hole')
            .map((s) => s.id);
        const command: SessionPlaybackCommand = {
            atBar,
            bufferPath: normalizedPath,
            clock: { ...this.clock },
            ...(brokenHoleSlots.length > 0
                ? { holeSlots: brokenHoleSlots }
                : {}),
            kind: 'run',
            senderId,
            seq: ++this.playbackSeq,
            ...(brokenStatuses.length > 0
                ? { slotStatuses: brokenStatuses }
                : {}),
            source: effectiveSource,
            ...(diff.staleSlots.length > 0
                ? { staleSlots: [...diff.staleSlots] }
                : {}),
            ...(targetSlotIds !== undefined
                ? { targetSlotIds: [...targetSlotIds] }
                : {}),
            trigger,
            ...(updatedSlots.length > 0 ? { updatedSlots } : {}),
        };
        const unclaimedSlotIds = new Set(
            slotStatuses
                .filter((s) => s.reason === 'unclaimed')
                .map((s) => s.id),
        );
        const committedClaims: string[] = [...noopClaimIds];
        for (const slotId of [
            ...diff.addedSlots,
            ...diff.updatedSlots,
            ...diff.unchangedSlots,
            ...diff.removedSlots,
        ]) {
            if (unclaimedSlotIds.has(slotId)) {
                continue;
            }
            if (effectiveTargetSet && !effectiveTargetSet.has(slotId)) {
                continue;
            }
            const partialFacets = partialAppliedBySlot.get(slotId);
            if (partialFacets) {
                committedClaims.push(...partialFacets);
            } else {
                committedClaims.push(slotId);
            }
        }
        // Also ensure any whole-slot target that was already committed & unchanged
        // or had sub-facets fully applied is included for auto-release.
        if (targetSlotIds) {
            const committedSlotSet = new Set(
                [
                    ...diff.addedSlots,
                    ...diff.updatedSlots,
                    ...diff.unchangedSlots,
                ].filter((id) => !unclaimedSlotIds.has(id)),
            );
            for (const cid of targetSlotIds) {
                const { slotId } = parseFacetId(cid);
                if (
                    committedSlotSet.has(slotId) &&
                    !partialAppliedBySlot.has(slotId) &&
                    belongsToSlot(cid, slotId)
                ) {
                    committedClaims.push(cid);
                }
            }
        }
        this.activeBufferPath = normalizedPath;
        this.lastCommittedSlotIds = [...new Set(committedClaims)];
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    run(
        normalizedPath: string,
        source: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        targetSlotIds?: readonly string[],
        excludedClaimIds?: ReadonlySet<string>,
    ): SessionPlaybackCommand {
        const prepared = this.prepareRun(
            normalizedPath,
            source,
            targetSlotIds,
            excludedClaimIds,
        );
        return this.finalizeRun(
            normalizedPath,
            trigger,
            senderId,
            tempoMeta,
            targetSlotIds,
            prepared,
        );
    }

    async validatePrepared(
        normalizedPath: string,
        prepared: ReturnType<HostPlaybackController['prepareRun']>,
        isStillCurrent?: () => boolean,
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
        if (isStillCurrent && !isStillCurrent()) {
            throw new Error('Playback start cancelled');
        }
        if ('runtimeErrors' in raw) {
            return {
                accessedAssets: raw.accessedAssets ?? [],
                runtimeErrors: raw.runtimeErrors,
            };
        }
        return { accessedAssets: [], runtimeErrors: raw };
    }

    async runValidated(
        normalizedPath: string,
        source: string,
        trigger: QueuedTrigger,
        senderId: string,
        tempoMeta?: { tempo: number; numerator: number; denominator: number },
        targetSlotIds?: readonly string[],
        excludedClaimIds?: ReadonlySet<string>,
        isStillCurrent?: () => boolean,
    ): Promise<SessionPlaybackCommand> {
        const prepared = this.prepareRun(
            normalizedPath,
            source,
            targetSlotIds,
            excludedClaimIds,
        );
        const { runtimeErrors } = await this.validatePrepared(
            normalizedPath,
            prepared,
            isStillCurrent,
        );
        return this.finalizeRun(
            normalizedPath,
            trigger,
            senderId,
            tempoMeta,
            targetSlotIds,
            prepared,
            runtimeErrors,
        );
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
