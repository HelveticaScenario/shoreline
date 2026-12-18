import type {
    ControlGroupSpec,
    PatchGraph,
    PatchMixerSpec,
    PatchSlotSpec,
} from '@modular/core';
import { LineIndex, type PatchDocumentTree } from '@shoreline/lang';
import type {
    PatchUpdateDiff,
    SlotBlockReason,
    SlotStatusEntry,
} from './slotTypes';

export type SlotChangeKind =
    'added' | 'updated' | 'stale' | 'hole' | 'unchanged';

/**
 * Serializable, display-oriented view of one top-level `.sl2` slot, combining
 * AST structure, live change diff, and Rust patch ownership. Designed to drive
 * editor change visualizations and a future display-only Performance Window dialect.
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
    errorMessage?: string;
    reason?: SlotBlockReason;
    blockers?: readonly string[];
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
    staleSlotIds: string[];
    holeSlotIds: string[];
}

/**
 * Build a `DisplayPatchSnapshot` from the live buffer's `PatchDocumentTree`,
 * the latest `PatchUpdateDiff` / `SlotStatusEntry[]`, and the applied `PatchGraph`.
 */
export function buildDisplayPatchSnapshot(
    tree: PatchDocumentTree,
    diff?: PatchUpdateDiff,
    statuses?: readonly SlotStatusEntry[],
    patch?: Pick<PatchGraph, 'slots' | 'mixer' | 'controlGroups'>,
): DisplayPatchSnapshot {
    const lines = new LineIndex(tree.source);
    const added = new Set(diff?.addedSlots ?? []);
    const updated = new Set(diff?.updatedSlots ?? []);
    const stale = new Set(diff?.staleSlots ?? []);
    const holes = new Set(diff?.holeSlots ?? []);
    const statusById = new Map((statuses ?? []).map((s) => [s.id, s]));
    const patchSlotById = new Map<string, PatchSlotSpec>(
        (patch?.slots ?? []).map((s) => [s.id, s]),
    );

    const slots: DisplaySlotSummary[] = [];
    const changedSlotIds: string[] = [];
    const staleSlotIds: string[] = [];
    const holeSlotIds: string[] = [];

    for (const slot of tree.slots) {
        if (slot.kind === 'type') {
            continue;
        }
        const status = statusById.get(slot.id);
        let change: SlotChangeKind = 'unchanged';
        if (holes.has(slot.id) || status?.status === 'hole') {
            change = 'hole';
            holeSlotIds.push(slot.id);
        } else if (stale.has(slot.id) || status?.status === 'stale_running') {
            change = 'stale';
            staleSlotIds.push(slot.id);
        } else if (added.has(slot.id)) {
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
            ...(status?.blockers && status.blockers.length > 0
                ? { blockers: status.blockers }
                : {}),
            change,
            endLine,
            endOffset: slot.span.end,
            ...(status?.message ? { errorMessage: status.message } : {}),
            hardDeps: patchSlot?.hardDeps ?? slot.deps.consts,
            id: slot.id,
            kind: slot.kind,
            moduleCount: patchSlot?.moduleIds.length ?? 0,
            name: slot.name,
            ...(status?.reason ? { reason: status.reason } : {}),
            startLine,
            startOffset: slot.span.start,
            symbolicDeps: patchSlot?.symbolicDeps ?? [
                ...slot.deps.trackTaps,
                ...(slot.deps.groupParent ? [slot.deps.groupParent] : []),
                ...slot.deps.busSends,
            ],
        });
    }

    return {
        changedSlotIds,
        controlGroups: patch?.controlGroups ?? [],
        holeSlotIds,
        mixer: patch?.mixer ?? null,
        slots,
        staleSlotIds,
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
