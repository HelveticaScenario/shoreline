import {
    applyEdits,
    buildPatchDocumentTree,
    diffSlotFacets,
    facetCovers,
    facetsConflict,
    makeFacetId,
    parseFacetId,
    parseShoreline,
    spliceSlotFacets,
    type FacetParamResolver,
    type PatchDocumentTree,
    type SourceEdit,
} from '@shoreline/lang';
import type { AuditionMark } from '../../shared/auditionTypes';
import type { SongMark } from '../../shared/song/songTypes';
import {
    assembleCommittedSource,
    type SlotMergePlan,
    type SlotRegistry,
} from '../dsl/slotRegistry';

/** A run's source and slot targets, scoped by the claims it applies or protects. */
export interface PreparedRun {
    registry: SlotRegistry;
    runSource: string;
    tree: PatchDocumentTree;
    effectiveTargetSet: Set<string> | undefined;
    partialAppliedBySlot: Map<string, readonly string[]>;
    noopClaimIds: string[];
    spliceEdits: SourceEdit[];
    /** Set when the run auditions a history node, which commits no baseline. */
    audition?: AuditionMark;
    /** Set for a song's run: its mark, and the bar it lands no earlier than. */
    cue?: { mark: SongMark; atBar?: number };
}

interface ScopeAccumulator {
    partialAppliedBySlot: Map<string, readonly string[]>;
    noopClaimIds: string[];
    spliceEdits: SourceEdit[];
}

/** Splits claim ids into whole-slot ids and sub-slot facet ids grouped by slot. */
function partitionClaims(claimIds: Iterable<string>): {
    whole: Set<string>;
    subBySlot: Map<string, Set<string>>;
} {
    const whole = new Set<string>();
    const subBySlot = new Map<string, Set<string>>();
    for (const claimId of claimIds) {
        const { facetKey, slotId } = parseFacetId(claimId);
        if (facetKey === null) {
            whole.add(slotId);
        } else {
            let set = subBySlot.get(slotId);
            if (!set) {
                set = new Set();
                subBySlot.set(slotId, set);
            }
            set.add(claimId);
        }
    }
    return { subBySlot, whole };
}

/** Targets only the sender's claimed slots and facets. */
function scopeToTargets(
    targetSlotIds: readonly string[],
    liveTree: PatchDocumentTree,
    registry: SlotRegistry,
    acc: ScopeAccumulator,
    paramResolver: FacetParamResolver | undefined,
): Set<string> {
    const rawTargetSet = new Set(targetSlotIds);
    const { whole: effectiveTargetSet, subBySlot: subFacetsBySlot } =
        partitionClaims(targetSlotIds);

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
                acc.partialAppliedBySlot.set(slotId, [deleteId]);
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
            paramResolver,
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
            acc.partialAppliedBySlot.set(slotId, [
                ...new Set([
                    ...spliced.appliedFacetIds,
                    ...fullyClearedParents,
                ]),
            ]);
            if (spliced.sourceText !== liveSlot.sourceText) {
                acc.spliceEdits.push({
                    end: liveSlot.span.end,
                    start: liveSlot.span.start,
                    text: spliced.sourceText,
                });
            }
        } else if (spliced.fullyApplied) {
            // Owned sub-facets genuinely matched committed audio (reverted/clean).
            for (const fid of subFacets) {
                acc.noopClaimIds.push(fid);
            }
        }
    }
    return effectiveTargetSet;
}

/**
 * Unscoped run while other peers hold claims: protect whole-slot claims AND
 * sub-slot facet claims held by other peers.
 */
function scopeAroundExclusions(
    excludedClaimIds: ReadonlySet<string>,
    liveTree: PatchDocumentTree,
    registry: SlotRegistry,
    acc: ScopeAccumulator,
    paramResolver: FacetParamResolver | undefined,
): Set<string> {
    const { whole: excludedWhole, subBySlot: excludedSubBySlot } =
        partitionClaims(excludedClaimIds);
    const effectiveTargetSet = new Set<string>();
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
                0,
                paramResolver,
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
                    paramResolver,
                );
                if (spliced.changed) {
                    effectiveTargetSet.add(slot.id);
                    acc.partialAppliedBySlot.set(
                        slot.id,
                        spliced.appliedFacetIds,
                    );
                    if (spliced.sourceText !== slot.sourceText) {
                        acc.spliceEdits.push({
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
    return effectiveTargetSet;
}

/**
 * Scopes a run of `source` against `registry`'s committed baseline. With
 * `targetSlotIds` only those claims apply; otherwise `excludedClaimIds` are
 * protected. Sub-slot facet claims (`track:kick::tr808.kick.tone`,
 * `track:kick::state`, etc.) are spliced into the committed slot text.
 * `sourceTree`, when given, is `source` already parsed.
 */
export function prepareScopedRun(
    registry: SlotRegistry,
    source: string,
    targetSlotIds: readonly string[] | undefined,
    excludedClaimIds: ReadonlySet<string> | undefined,
    paramResolver: () => FacetParamResolver | undefined,
    sourceTree?: PatchDocumentTree,
): PreparedRun {
    const liveTree =
        sourceTree ??
        buildPatchDocumentTree(
            parseShoreline(source, {
                cache: false,
                recover: true,
            }),
        );
    const acc: ScopeAccumulator = {
        noopClaimIds: [],
        partialAppliedBySlot: new Map(),
        spliceEdits: [],
    };
    let effectiveTargetSet: Set<string> | undefined;
    if (targetSlotIds !== undefined) {
        effectiveTargetSet = scopeToTargets(
            targetSlotIds,
            liveTree,
            registry,
            acc,
            paramResolver(),
        );
    } else if (excludedClaimIds && excludedClaimIds.size > 0) {
        effectiveTargetSet = scopeAroundExclusions(
            excludedClaimIds,
            liveTree,
            registry,
            acc,
            paramResolver(),
        );
    }

    const { spliceEdits } = acc;
    const runSource =
        spliceEdits.length > 0 ? applyEdits(source, spliceEdits).text : source;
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
        noopClaimIds: acc.noopClaimIds,
        partialAppliedBySlot: acc.partialAppliedBySlot,
        registry,
        runSource,
        spliceEdits,
        tree,
    };
}

/**
 * The source a merge plays: the run source itself when the whole buffer
 * applies cleanly, otherwise the committed slots assembled in order.
 */
export function mergedRunSource(
    prepared: PreparedRun,
    plan: SlotMergePlan,
): string {
    const { effectiveTargetSet, runSource, spliceEdits } = prepared;
    if (plan.isComplete && !effectiveTargetSet && spliceEdits.length === 0) {
        return runSource;
    }
    if (plan.orderedCommitted.length > 0 || plan.isComplete) {
        return assembleCommittedSource(plan.orderedCommitted);
    }
    if (effectiveTargetSet && effectiveTargetSet.size === 0) {
        throw new Error(
            'Cannot run claimed tracks: you have no claimed tracks in this buffer',
        );
    }
    throw new Error('Cannot start playback: no valid slots in patch yet');
}
