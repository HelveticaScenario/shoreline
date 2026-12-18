import type { QueuedTrigger } from '@modular/core';
import {
    applyEdits,
    belongsToSlot,
    buildPatchDocumentTree,
    diffSlotFacets,
    facetCovers,
    makeFacetId,
    parseFacetId,
    parseShoreline,
    spliceSlotFacets,
    type SourceEdit,
} from '@shoreline/lang';
import { extractPatchTempoMeta } from '../../shared/sessionAst';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { assembleCommittedSource, SlotRegistry } from '../dsl/slotRegistry';
import { barAtHostMs, defaultClock, toLocalClockConfig } from './clockSync';
import type { SessionHostBridge } from './sessionTypesInternal';

const PLAY_START_LEAD_MS = 220;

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
    private readonly committedRegistries = new Map<string, SlotRegistry>();

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly broadcastPlayback: (
            command: SessionPlaybackCommand,
        ) => void,
    ) {}

    getClock(): SessionClockState {
        return this.clock;
    }

    isPlaying(): boolean {
        return this.clock.playing;
    }

    getLastPlayback(): SessionPlaybackCommand | null {
        return this.lastPlayback;
    }

    publishInitialClock(): void {
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
    }

    remapPath(oldNorm: string, newNorm: string): void {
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
        if (!reg || reg.snapshots.size === 0) {
            return null;
        }
        const out = new Map<string, string>();
        for (const [id, snap] of reg.snapshots) {
            out.set(id, snap.sourceText);
        }
        return out;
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
        const parsedLive = parseShoreline(source, {
            cache: false,
            recover: true,
        });
        const liveTree = buildPatchDocumentTree(parsedLive);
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
                );
                if (spliced.changed) {
                    effectiveTargetSet.add(slotId);
                    partialAppliedBySlot.set(slotId, spliced.appliedFacetIds);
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
                    const diff = diffSlotFacets(
                        committed.sourceText,
                        slot.sourceText,
                        slot.id,
                    );
                    const allowed = new Set<string>();
                    for (const f of diff.facets) {
                        const blockedByOther = [...subExcl].some((ex) =>
                            facetCovers(ex, f.facetId),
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

        const plan = registry.planMerge(tree, undefined, effectiveTargetSet);

        let effectiveSource: string;
        if (
            plan.isComplete &&
            !effectiveTargetSet &&
            spliceEdits.length === 0
        ) {
            effectiveSource = runSource;
            registry.commit(plan.nextCommitted);
        } else if (plan.orderedCommitted.length > 0 || plan.isComplete) {
            effectiveSource = assembleCommittedSource(plan.orderedCommitted);
            registry.commit(plan.nextCommitted);
        } else if (effectiveTargetSet && effectiveTargetSet.size === 0) {
            throw new Error(
                'Cannot run claimed tracks: you have no claimed tracks in this buffer',
            );
        } else {
            throw new Error(
                'Cannot start playback: no valid slots in patch yet',
            );
        }

        const now = Date.now();
        const parsedMeta = extractPatchTempoMeta(
            effectiveSource,
            normalizedPath,
        );
        const nextTempo =
            tempoMeta?.tempo ?? parsedMeta.tempo ?? this.clock.tempo;
        const nextNum =
            tempoMeta?.numerator ??
            parsedMeta.numerator ??
            this.clock.numerator;
        const nextDen =
            tempoMeta?.denominator ??
            parsedMeta.denominator ??
            this.clock.denominator;

        let atBar: number | undefined;
        if (!this.clock.playing) {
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
            if (
                nextTempo !== this.clock.tempo ||
                nextNum !== this.clock.numerator ||
                nextDen !== this.clock.denominator
            ) {
                this.clock = {
                    denominator: nextDen,
                    numerator: nextNum,
                    originBar: currentBar,
                    originHostMs: now,
                    playing: true,
                    tempo: nextTempo,
                };
            }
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
        }

        const updatedSlots = [
            ...plan.diff.addedSlots,
            ...plan.diff.updatedSlots,
        ];
        const command: SessionPlaybackCommand = {
            atBar,
            bufferPath: normalizedPath,
            clock: { ...this.clock },
            kind: 'run',
            senderId,
            seq: ++this.playbackSeq,
            source: effectiveSource,
            ...(plan.diff.staleSlots.length > 0
                ? { staleSlots: [...plan.diff.staleSlots] }
                : {}),
            ...(targetSlotIds !== undefined
                ? { targetSlotIds: [...targetSlotIds] }
                : {}),
            trigger,
            ...(updatedSlots.length > 0 ? { updatedSlots } : {}),
        };
        const unclaimedSlotIds = new Set(
            plan.slotStatuses
                .filter((s) => s.reason === 'unclaimed')
                .map((s) => s.id),
        );
        const committedClaims: string[] = [...noopClaimIds];
        for (const slotId of [
            ...plan.diff.addedSlots,
            ...plan.diff.updatedSlots,
            ...plan.diff.unchangedSlots,
            ...plan.diff.removedSlots,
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
                    ...plan.diff.addedSlots,
                    ...plan.diff.updatedSlots,
                    ...plan.diff.unchangedSlots,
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
        this.lastCommittedSlotIds = [...new Set(committedClaims)];
        this.lastPlayback = command;
        this.bridge.onClockConfig(toLocalClockConfig(this.clock, 0));
        this.broadcastPlayback(command);
        this.bridge.onPlaybackCommand(command);
        return command;
    }

    stop(senderId: string): SessionPlaybackCommand {
        this.committedRegistries.clear();
        this.lastCommittedSlotIds = [];
        const now = Date.now();
        this.clock = {
            ...this.clock,
            originBar: barAtHostMs(this.clock, now),
            originHostMs: now,
            playing: false,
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
