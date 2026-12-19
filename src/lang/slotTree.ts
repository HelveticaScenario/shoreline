import type { ShorelineDiagnostic, TrackStatement } from './ast';
import { oncePer } from './oncePer';
import type { ParseResult } from './parser';
import { slotShapes } from './slots/shapes';
import {
    isTrackSlotKind,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SlotShape,
    type SlotTreeOptions,
    type SlotValidity,
} from './slots/types';
import { validateShorelineAst, type ValidationResult } from './validator';

export * from './slots/types';
export { extractTopLevelDeclaredNames } from './slots/identity';
export { slotPieces, type SlotPiece } from './slots/shapes';

const defaultValidation = oncePer((parsed: ParseResult): ValidationResult =>
    validateShorelineAst(parsed),
);

const defaultTrees = new WeakMap<ParseResult, PatchDocumentTree>();

/** The diagnostics of each slot, by index into `shapes`. */
function attributeDiagnostics(
    diagnostics: readonly ShorelineDiagnostic[],
    shapes: readonly SlotShape[],
): ShorelineDiagnostic[][] {
    const bySlot = shapes.map((): ShorelineDiagnostic[] => []);
    for (const diag of diagnostics) {
        let index = shapes.findIndex(
            ({ span }) => span.start <= diag.start && diag.start < span.end,
        );
        if (index === -1) {
            index = shapes.findIndex(
                ({ span }) => diag.start <= span.end && diag.end >= span.start,
            );
        }
        if (index === -1) {
            // At EOF or in blank text after a slot: the nearest slot before it.
            index = Math.max(
                0,
                shapes.findLastIndex(({ span }) => span.start <= diag.start),
            );
        }
        bySlot[index]?.push(diag);
    }
    return bySlot;
}

function buildTree(
    parsed: ParseResult,
    validation: ValidationResult,
    extraDiagnostics: readonly ShorelineDiagnostic[],
): PatchDocumentTree {
    const shapes = slotShapes(parsed);
    const trackIndexByNode = new Map<TrackStatement, number>(
        validation.validTracks.map((track, idx) => [track, idx]),
    );
    const diagnosticsBySlot = attributeDiagnostics(
        [...validation.diagnostics, ...extraDiagnostics],
        shapes,
    );
    const ownValidity = new Map<
        string,
        Exclude<SlotValidity, 'upstream_error'>
    >(
        shapes.map((shape, index) => [
            shape.id,
            shape.broken
                ? 'syntax_error'
                : diagnosticsBySlot[index].length > 0
                  ? 'validation_error'
                  : 'valid',
        ]),
    );
    const shapeById = new Map(shapes.map((shape) => [shape.id, shape]));
    const orderById = new Map(shapes.map((shape, idx) => [shape.id, idx]));

    const hardDependents = new Map<string, string[]>();
    for (const shape of shapes) {
        for (const depId of shape.deps.consts) {
            const list = hardDependents.get(depId) ?? [];
            list.push(shape.id);
            hardDependents.set(depId, list);
        }
    }

    const reachable = (
        startId: string,
        nextOf: (id: string) => readonly string[] | undefined,
    ): string[] => {
        const visited = new Set<string>();
        const stack = [...(nextOf(startId) ?? [])];
        while (stack.length > 0) {
            const cur = stack.pop()!;
            if (visited.has(cur) || cur === startId) {
                continue;
            }
            visited.add(cur);
            stack.push(...(nextOf(cur) ?? []));
        }
        return [...visited].sort(
            (a, b) => (orderById.get(a) ?? 0) - (orderById.get(b) ?? 0),
        );
    };
    const hardDependencies = (id: string) => shapeById.get(id)?.deps.consts;

    const slots: PatchSlotNode[] = shapes.map((shape, index) => {
        const own = ownValidity.get(shape.id)!;
        const blockers =
            own === 'valid'
                ? reachable(shape.id, hardDependencies).filter(
                      (id) => ownValidity.get(id) !== 'valid',
                  )
                : [];
        return {
            ...shape,
            diagnostics: diagnosticsBySlot[index],
            trackIndex:
                shape.node && isTrackSlotKind(shape.kind)
                    ? (trackIndexByNode.get(shape.node as TrackStatement) ??
                      null)
                    : null,
            upstreamBlockers: blockers,
            validity:
                own !== 'valid'
                    ? own
                    : blockers.length > 0
                      ? 'upstream_error'
                      : 'valid',
        };
    });

    const byId = new Map(slots.map((slot) => [slot.id, slot]));
    const byName = new Map<string, PatchSlotNode>();
    for (const slot of slots) {
        const names =
            slot.kind === 'const'
                ? slot.declaredNames
                : slot.name && isTrackSlotKind(slot.kind)
                  ? [slot.name]
                  : [];
        for (const name of names) {
            if (!byName.has(name)) {
                byName.set(name, slot);
            }
        }
    }

    return {
        byId,
        byName,
        hardDependents,
        parsed,
        slotAtOffset: (offset) =>
            slots.find(
                ({ fullSpan }) =>
                    fullSpan.start <= offset && offset <= fullSpan.end,
            ) ?? null,
        slots,
        source: parsed.source,
        transitiveHardDependencies: (slotId) =>
            reachable(slotId, hardDependencies),
        transitiveHardDependents: (slotId) =>
            reachable(slotId, (id) => hardDependents.get(id)),
        validation,
    };
}

/**
 * Builds the active top-level slot tree and dependency graph for a parsed
 * Shoreline document. What follows from the text alone is worked out once per
 * parse, and a call with default options gives the same tree each time.
 */
export function buildPatchDocumentTree(
    parsed: ParseResult,
    { extraDiagnostics = [], validation }: SlotTreeOptions = {},
): PatchDocumentTree {
    if (validation || extraDiagnostics.length > 0) {
        return buildTree(
            parsed,
            validation ?? defaultValidation(parsed),
            extraDiagnostics,
        );
    }
    let tree = defaultTrees.get(parsed);
    if (!tree) {
        tree = buildTree(parsed, defaultValidation(parsed), []);
        defaultTrees.set(parsed, tree);
    }
    return tree;
}
