import {
    applyEdits,
    diffSlotFacets,
    facetsConflict,
    makeFacetId,
    parseFacetId,
    unrunnableForms,
    spliceSlotFacets,
    type FacetParamResolver,
    type PatchDocumentTree,
    type SourceEdit,
} from '@shoreline/lang';
import {
    assembleCommittedSource,
    type SlotMergePlan,
    type SlotRegistry,
} from '../dsl/slotRegistry';
import { parseTree } from './hostSlotTree';

/** A run's source, and the slots of it that apply, or all of them. */
export interface PreparedRun {
    registry: SlotRegistry;
    runSource: string;
    tree: PatchDocumentTree;
    effectiveTargetSet: Set<string> | undefined;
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

/**
 * Slot `slotId` of `from` with the facets of `to` that `isAllowed` accepts, or
 * null when it accepts none of what differs. `changed` is false when those
 * have no place in `from`.
 */
export function spliceAllowedFacets(
    from: string,
    to: string,
    slotId: string,
    isAllowed: (facetId: string) => boolean,
    paramResolver: FacetParamResolver | undefined,
): { changed: boolean; sourceText: string } | null {
    const allowed = new Set(
        diffSlotFacets(from, to, slotId, 0, paramResolver)
            .map((f) => f.facetId)
            .filter(isAllowed),
    );
    return allowed.size > 0
        ? spliceSlotFacets(from, to, slotId, allowed, paramResolver)
        : null;
}

/**
 * The slots of `liveTree` a run applies when it leaves out `editsOfOthers`,
 * and the edits that put back what plays where someone else edited a facet.
 */
function scopeAroundOthers(
    editsOfOthers: ReadonlySet<string>,
    liveTree: PatchDocumentTree,
    registry: SlotRegistry,
    paramResolver: FacetParamResolver | undefined,
): { spliceEdits: SourceEdit[]; targets: Set<string> } {
    const { subBySlot, whole } = partitionClaims(editsOfOthers);
    const targets = new Set<string>();
    const spliceEdits: SourceEdit[] = [];
    for (const slot of liveTree.slots) {
        if (slot.kind === 'type' || whole.has(slot.id)) {
            continue;
        }
        const others = subBySlot.get(slot.id);
        if (!others) {
            targets.add(slot.id);
            continue;
        }
        const committed = registry.snapshots.get(slot.id);
        if (!committed || others.has(makeFacetId(slot.id, 'delete'))) {
            continue;
        }
        const spliced = spliceAllowedFacets(
            committed.sourceText,
            slot.sourceText,
            slot.id,
            (id) => ![...others].some((o) => facetsConflict(o, id)),
            paramResolver,
        );
        if (!spliced?.changed) {
            continue;
        }
        targets.add(slot.id);
        if (spliced.sourceText !== slot.sourceText) {
            spliceEdits.push({
                end: slot.span.end,
                start: slot.span.start,
                text: spliced.sourceText,
            });
        }
    }
    for (const committedId of registry.snapshots.keys()) {
        if (!liveTree.byId.has(committedId) && !subBySlot.has(committedId)) {
            targets.add(committedId);
        }
    }
    return { spliceEdits, targets };
}

/** Whether a type in `tree` parses and still has an error. */
function hasTypeErrors(tree: PatchDocumentTree): boolean {
    const types = tree.slots.filter(({ kind }) => kind === 'type');
    return (
        types.length > 0 &&
        [...tree.validation.diagnostics, ...unrunnableForms(tree.parsed)].some(
            (error) =>
                types.some(
                    ({ span }) =>
                        span.start <= error.start && error.end <= span.end,
                ),
        )
    );
}

/**
 * Scopes a run of `source` against `registry`'s committed baseline, leaving
 * out the slots and facets named by `editsOfOthers`. A type runs nothing and
 * belongs to nobody, so one with an error is left out too. `sourceTree`, when
 * given, is `source` already parsed.
 */
export function prepareScopedRun(
    registry: SlotRegistry,
    source: string,
    editsOfOthers: ReadonlySet<string>,
    paramResolver: () => FacetParamResolver | undefined,
    sourceTree?: PatchDocumentTree,
): PreparedRun {
    const liveTree = sourceTree ?? parseTree(source);
    if (
        editsOfOthers.size === 0 &&
        (registry.snapshots.size === 0 || !hasTypeErrors(liveTree))
    ) {
        return {
            effectiveTargetSet: undefined,
            registry,
            runSource: source,
            tree: liveTree,
        };
    }
    const { spliceEdits, targets } = scopeAroundOthers(
        editsOfOthers,
        liveTree,
        registry,
        paramResolver(),
    );
    const runSource =
        spliceEdits.length > 0 ? applyEdits(source, spliceEdits).text : source;
    return {
        effectiveTargetSet: targets,
        registry,
        runSource,
        tree: spliceEdits.length > 0 ? parseTree(runSource) : liveTree,
    };
}

/**
 * The source a merge plays: the run source itself when the whole buffer
 * applies, otherwise the committed slots assembled in order.
 */
export function mergedRunSource(
    { effectiveTargetSet, runSource }: PreparedRun,
    plan: SlotMergePlan,
): string {
    return effectiveTargetSet
        ? assembleCommittedSource(plan.orderedCommitted)
        : runSource;
}
