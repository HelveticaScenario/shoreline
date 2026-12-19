import type { PatchGraph, PatchSlotSpec, ValidationError } from '@modular/core';
import type { PatchDocumentTree } from '@shoreline/lang';
import type { DSLExecutionResult } from '../executor';
import type {
    AssembledSlotRange,
    CommittedSlot,
    SlotMergePlan,
} from '../slotRegistry';

export function validationMessage(error: ValidationError): string {
    return `${error.field}: ${error.message}`;
}

export function slotIdAtOffset(
    ranges: readonly AssembledSlotRange[],
    offset: number | undefined,
): string | null {
    if (offset === undefined) {
        return null;
    }
    for (const r of ranges) {
        if (
            offset >= r.start &&
            (r.start === r.end ? offset === r.end : offset < r.end)
        ) {
            return r.id;
        }
    }
    return null;
}

/**
 * The binding a module ID names: its `<binding>/` prefix, or for a mixer
 * stage module the track its strip belongs to (`$setMainGain` for the main
 * gain).
 */
function moduleBindingOf(
    moduleId: string,
    mixerBindings: ReadonlyMap<string, string>,
): string | null {
    const mixer = mixerBindings.get(moduleId);
    if (mixer !== undefined) {
        return mixer;
    }
    const slash = moduleId.indexOf('/');
    return slash > 0 && !moduleId.startsWith('__')
        ? moduleId.slice(0, slash)
        : null;
}

/**
 * Every hidden mixer stage module ID of `patch`, mapped to the binding owning
 * it. A strip control that is a module of the patch's own (a `$slider` as a
 * track's gain) keeps the binding its ID names.
 */
function mixerBindingsOf(patch: PatchGraph): Map<string, string> {
    const out = new Map<string, string>();
    const { mixer } = patch;
    if (!mixer) {
        return out;
    }
    if (mixer.mainGainModuleId?.startsWith('__')) {
        out.set(mixer.mainGainModuleId, '$setMainGain');
    }
    for (const strip of mixer.strips) {
        for (const id of [
            strip.tapModuleId,
            strip.gateModuleId,
            strip.muteModuleId,
            strip.gainModuleId,
            strip.panModuleId,
            ...strip.sends.map((send) => send.levelModuleId),
        ]) {
            if (id?.startsWith('__')) {
                out.set(id, strip.key);
            }
        }
    }
    return out;
}

/** The slot a binding names: a declared name, a slot ID, or a global call's callee. */
function slotOfBinding<T>(
    binding: string,
    byName: (name: string) => T | undefined,
    byId: (id: string) => T | undefined,
): T | undefined {
    return (
        byName(binding) ??
        byId(binding) ??
        byId(`setting:${binding}`) ??
        byId(`call:${binding}`)
    );
}

/**
 * Attaches first-class `PatchSlotSpec[]` ownership records to `patch.slots`
 * from the committed slot list and resolves `slotId` on `patch.controlGroups`.
 * Every module is assigned to at most one slot (disjoint).
 */
export function attachPatchSlots(
    execution: DSLExecutionResult,
    orderedCommitted: readonly CommittedSlot[],
    ranges: readonly AssembledSlotRange[],
): void {
    const { patch } = execution;
    const committedIds = new Set(orderedCommitted.map((s) => s.id));
    const slotSpecs: PatchSlotSpec[] = [];
    const byName = new Map<string, PatchSlotSpec>();
    const byId = new Map<string, PatchSlotSpec>();

    for (const snap of orderedCommitted) {
        const spec: PatchSlotSpec = {
            hardDeps: snap.hardDeps.filter((dep) => committedIds.has(dep)),
            id: snap.id,
            kind: snap.kind,
            moduleIds: [],
            ...(snap.name ? { name: snap.name } : {}),
            symbolicDeps: snap.symbolicDeps.filter((dep) =>
                committedIds.has(dep),
            ),
        };
        slotSpecs.push(spec);
        byId.set(spec.id, spec);
        if (snap.name) {
            byName.set(snap.name, spec);
        }
    }

    const mixerBindings = mixerBindingsOf(patch);
    for (const mod of patch.modules) {
        // The binding prefix comes first so modules created inside shared
        // helper functions belong to the calling track/slot rather than the
        // helper's declaration site.
        const binding = moduleBindingOf(mod.id, mixerBindings);
        let owner =
            binding === null
                ? undefined
                : slotOfBinding(
                      binding,
                      (name) => byName.get(name),
                      (id) => byId.get(id),
                  );
        if (!owner && !mod.id.startsWith('__')) {
            const locOffset = execution.sourceLocationMap.get(mod.id)?.offset;
            const byOffsetId = slotIdAtOffset(ranges, locOffset);
            owner = byOffsetId ? byId.get(byOffsetId) : undefined;
        }
        if (owner) {
            owner.moduleIds.push(mod.id);
        }
    }

    patch.slots = slotSpecs;

    if (patch.controlGroups) {
        const controlOffsetByModuleId = new Map<string, number>();
        for (const control of [...execution.sliders, ...execution.buttons]) {
            if (control.sourceLocation) {
                controlOffsetByModuleId.set(
                    control.moduleId,
                    control.sourceLocation.offset,
                );
            }
        }
        for (const group of patch.controlGroups) {
            let resolvedId: string | null = null;
            for (const modId of group.controlModuleIds) {
                const id = slotIdAtOffset(
                    ranges,
                    controlOffsetByModuleId.get(modId),
                );
                if (id && byId.has(id)) {
                    resolvedId = id;
                    break;
                }
            }
            if (!resolvedId && group.path.length > 0) {
                const owner = byName.get(group.path[group.path.length - 1]);
                if (owner) {
                    resolvedId = owner.id;
                }
            }
            if (resolvedId) {
                group.slotId = resolvedId;
            }
        }
    }
}

/** The patch-wide setting slots that shape `ROOT_CLOCK`. */
const CLOCK_SETTINGS = ['$setGroove', '$setTempo', '$setTimeSignature'].map(
    (callee) => `setting:${callee}`,
);

/**
 * The slot owning `moduleId`. `ROOT_CLOCK` belongs to whichever clock setting
 * of `tree` is among `preferred` (the slots this run changed), or else to the
 * first one present.
 */
function slotIdForModuleId(
    moduleId: string,
    tree: PatchDocumentTree,
    mixerBindings: ReadonlyMap<string, string>,
    preferred: ReadonlySet<string>,
): string | null {
    if (moduleId === 'ROOT_CLOCK') {
        const present = CLOCK_SETTINGS.filter((id) => tree.byId.has(id));
        return present.find((id) => preferred.has(id)) ?? present[0] ?? null;
    }
    const binding = moduleBindingOf(moduleId, mixerBindings);
    return binding === null
        ? null
        : (slotOfBinding(
              binding,
              (name) => tree.byName.get(name),
              (id) => tree.byId.get(id),
          )?.id ?? null);
}

interface AttributedValidation {
    /**
     * Errors of added or updated slots (and their hard dependents), by slot
     * ID. An error of an unchanged slot falls to the changed mixer slots it
     * references (the bus it sends to, the group it sits in, the track it
     * taps), so the edit that broke it holds instead.
     */
    readonly changed: Map<string, string>;
    /**
     * Held, pinned or unclaimed slots whose committed snapshot fails
     * validation.
     */
    readonly held: Set<string>;
}

export function attributeValidationErrors(
    errors: readonly ValidationError[],
    plan: SlotMergePlan,
    tree: PatchDocumentTree,
    patch: PatchGraph,
): AttributedValidation {
    const changed = new Set<string>([
        ...plan.diff.addedSlots,
        ...plan.diff.updatedSlots,
    ]);
    // A validation error in a dependent track triggered by an edited upstream
    // `const`/`statement` must also be attributable so the upstream cone holds.
    for (const id of [...changed]) {
        for (const depId of tree.transitiveHardDependents(id)) {
            changed.add(depId);
        }
    }
    const held = new Set<string>([
        ...plan.diff.staleSlots,
        ...plan.diff.pinnedDeletedSlots,
        ...plan.slotStatuses
            .filter((s) => s.reason === 'unclaimed')
            .map((s) => s.id),
    ]);
    const slotByModuleId = new Map<string, string>();
    for (const spec of patch.slots ?? []) {
        for (const modId of spec.moduleIds) {
            slotByModuleId.set(modId, spec.id);
        }
    }
    const mixerBindings = mixerBindingsOf(patch);
    const out: AttributedValidation = { changed: new Map(), held: new Set() };
    const blame = (slotId: string, message: string) => {
        if (!out.changed.has(slotId)) {
            out.changed.set(slotId, message);
        }
    };
    for (const err of errors) {
        const moduleId = err.moduleId;
        if (!moduleId) {
            continue;
        }
        const slotId =
            slotByModuleId.get(moduleId) ??
            slotIdForModuleId(moduleId, tree, mixerBindings, changed);
        if (!slotId) {
            continue;
        }
        if (changed.has(slotId)) {
            blame(slotId, validationMessage(err));
        } else if (held.has(slotId)) {
            out.held.add(slotId);
        } else {
            for (const dep of plan.nextCommitted.get(slotId)?.symbolicDeps ??
                []) {
                if (changed.has(dep)) {
                    blame(dep, validationMessage(err));
                }
            }
        }
    }
    return out;
}
