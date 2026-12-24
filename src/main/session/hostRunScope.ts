import { unrunnableForms, type PatchDocumentTree } from '@shoreline/lang';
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
 * A run of all of `source`. A type runs nothing, so once the buffer plays, one
 * with an error is left out.
 */
export function runWithoutBrokenTypes(
    registry: SlotRegistry,
    source: string,
): PreparedRun {
    const tree = parseTree(source);
    const isWhole = registry.snapshots.size === 0 || !hasTypeErrors(tree);
    return {
        effectiveTargetSet: isWhole
            ? undefined
            : new Set([
                  ...registry.snapshots.keys(),
                  ...tree.slots
                      .filter(({ kind }) => kind !== 'type')
                      .map(({ id }) => id),
              ]),
        registry,
        runSource: source,
        tree,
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
