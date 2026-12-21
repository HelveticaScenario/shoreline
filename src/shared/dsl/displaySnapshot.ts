import type {
    ControlGroupSpec,
    PatchGraph,
    PatchMixerSpec,
    PatchSlotSpec,
} from '@modular/core';
import { LineIndex, type PatchDocumentTree } from '@shoreline/lang';
import { symbolicDepsOf, type PatchUpdateDiff } from './slotTypes';

export type SlotChangeKind = 'added' | 'updated' | 'unchanged';

/**
 * Serializable, display-oriented view of one top-level patch slot, combining
 * AST structure, live change diff, and Rust patch ownership, for the change
 * visualizations of the editor and Performance Window.
 */
export interface DisplaySlotSummary {
    id: string;
    kind: string;
    name: string | null;
    change: SlotChangeKind;
    /** 0-based UTF-16 offset range in the live buffer. */
    startOffset: number;
    endOffset: number;
    /** 1-based inclusive line range in the live buffer. */
    startLine: number;
    endLine: number;
    hardDeps: readonly string[];
    symbolicDeps: readonly string[];
    moduleCount: number;
}

/**
 * Complete display projection of a live patch update: top-level slots with
 * per-slot change badges, first-class mixer strips, and control groups.
 */
export interface DisplayPatchSnapshot {
    slots: DisplaySlotSummary[];
    mixer: PatchMixerSpec | null;
    controlGroups: readonly ControlGroupSpec[];
    changedSlotIds: string[];
}

/**
 * Build a `DisplayPatchSnapshot` from the live buffer's `PatchDocumentTree`,
 * the latest `PatchUpdateDiff`, and the applied `PatchGraph`.
 */
export function buildDisplayPatchSnapshot(
    tree: PatchDocumentTree,
    diff?: PatchUpdateDiff,
    patch?: Pick<PatchGraph, 'slots' | 'mixer' | 'controlGroups'>,
): DisplayPatchSnapshot {
    const lines = new LineIndex(tree.source);
    const added = new Set(diff?.addedSlots ?? []);
    const updated = new Set(diff?.updatedSlots ?? []);
    const patchSlotById = new Map<string, PatchSlotSpec>(
        (patch?.slots ?? []).map((s) => [s.id, s]),
    );

    const slots: DisplaySlotSummary[] = [];
    const changedSlotIds: string[] = [];

    for (const slot of tree.slots) {
        if (slot.kind === 'type') {
            continue;
        }
        let change: SlotChangeKind = 'unchanged';
        if (added.has(slot.id)) {
            change = 'added';
            changedSlotIds.push(slot.id);
        } else if (updated.has(slot.id)) {
            change = 'updated';
            changedSlotIds.push(slot.id);
        }

        const startLine = lines.positionAt(slot.span.start).line + 1;
        const endLine =
            lines.positionAt(Math.max(slot.span.start, slot.span.end - 1))
                .line + 1;
        const patchSlot = patchSlotById.get(slot.id);

        slots.push({
            change,
            endLine,
            endOffset: slot.span.end,
            hardDeps: patchSlot?.hardDeps ?? slot.deps.consts,
            id: slot.id,
            kind: slot.kind,
            moduleCount: patchSlot?.moduleIds.length ?? 0,
            name: slot.name,
            startLine,
            startOffset: slot.span.start,
            symbolicDeps: patchSlot?.symbolicDeps ?? symbolicDepsOf(slot),
        });
    }

    return {
        changedSlotIds,
        controlGroups: patch?.controlGroups ?? [],
        mixer: patch?.mixer ?? null,
        slots,
    };
}

/**
 * Returns the start offset of the first added or updated slot in `snapshot`,
 * for auto-revealing live changes in the Performance Window.
 */
export function firstChangedSlotOffset(
    snapshot: DisplayPatchSnapshot | null,
): number | null {
    if (!snapshot) {
        return null;
    }
    const first = snapshot.slots.find(
        (s) => s.change === 'added' || s.change === 'updated',
    );
    return first ? first.startOffset : null;
}
