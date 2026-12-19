import {
    isTrackSlotKind,
    type PatchDocumentTree,
    type PatchSlotKind,
} from '@shoreline/lang';
import {
    symbolicDepsOf,
    type SlotBlockReason,
} from '../../../shared/dsl/slotTypes';
import type { CommittedSlot } from '../slotRegistry';

interface BlockInfo {
    reason: SlotBlockReason;
    message?: string;
    blockers?: string[];
}

type RuntimeSlot = PatchDocumentTree['slots'][number];

function isSharedUpstreamKind(kind: PatchSlotKind): boolean {
    return kind === 'const' || kind === 'statement';
}

/**
 * Every slot of `runtimeSlots` that cannot run its live text this update, and
 * why: its own syntax, validation or runtime error, an upstream error, an
 * unclaimed slot in a scoped run, a missing mixer target, or an errored
 * dependent of an edited `const`.
 */
export function blockSlots(
    tree: PatchDocumentTree,
    runtimeSlots: readonly RuntimeSlot[],
    committed: ReadonlyMap<string, CommittedSlot>,
    committedOf: (id: string) => CommittedSlot | undefined,
    runtimeErrors: ReadonlyMap<string, string>,
    targetSlotIds: ReadonlySet<string> | undefined,
): Map<string, BlockInfo> {
    const blocked = new Map<string, BlockInfo>();

    // 1. Seed static syntax, validation, upstream, and runtime errors.
    for (const slot of runtimeSlots) {
        if (slot.validity === 'syntax_error') {
            blocked.set(slot.id, {
                message: slot.diagnostics[0]?.message,
                reason: 'syntax_error',
            });
        } else if (slot.validity === 'validation_error') {
            blocked.set(slot.id, {
                message: slot.diagnostics[0]?.message,
                reason: 'validation_error',
            });
        } else if (slot.validity === 'upstream_error') {
            blocked.set(slot.id, {
                blockers: [...slot.upstreamBlockers],
                message: `Blocked by upstream error in ${slot.upstreamBlockers.join(', ')}`,
                reason: 'upstream_error',
            });
        } else {
            const rtErr = runtimeErrors.get(slot.id);
            if (rtErr !== undefined) {
                blocked.set(slot.id, {
                    message: rtErr,
                    reason: 'runtime_error',
                });
            }
        }
    }

    // Propagate runtime errors forward along hard `const` dependency edges.
    for (const failedId of runtimeErrors.keys()) {
        for (const depId of tree.transitiveHardDependents(failedId)) {
            if (!blocked.has(depId)) {
                blocked.set(depId, {
                    blockers: [failedId],
                    message: `Blocked by upstream runtime error in ${failedId}`,
                    reason: 'upstream_error',
                });
            }
        }
    }

    // Build reverse hard-dep map of previously committed snapshots once so
    // mid-edit broken tracks still link to their previously depended `const`s.
    const committedRev = new Map<string, string[]>();
    for (const snap of committed.values()) {
        for (const dep of snap.hardDeps) {
            let list = committedRev.get(dep);
            if (!list) {
                list = [];
                committedRev.set(dep, list);
            }
            list.push(snap.id);
        }
    }
    const committedDependentsOf = (constId: string): string[] => {
        const out: string[] = [];
        const visited = new Set<string>([constId]);
        const stack = [...(committedRev.get(constId) ?? [])];
        while (stack.length > 0) {
            const cur = stack.pop()!;
            if (visited.has(cur)) {
                continue;
            }
            visited.add(cur);
            out.push(cur);
            for (const next of committedRev.get(cur) ?? []) {
                if (!visited.has(next)) {
                    stack.push(next);
                }
            }
        }
        return out;
    };

    // 2. Scope filtering (for multiplayer claimed-track runs):
    // Pull in any *uncommitted* upstream `const`/`statement` required by
    // targeted slots (so a newly introduced binding referenced by a
    // targeted track isn't undefined), while keeping already-committed
    // upstream slots and downstream tracks at their last-good committed
    // snapshots unless explicitly targeted — so another peer's uncommitted
    // edits are never silently applied.
    if (targetSlotIds) {
        const allowedIds = new Set<string>(targetSlotIds);
        for (const id of targetSlotIds) {
            for (const up of tree.transitiveHardDependencies(id)) {
                if (!committedOf(up)) {
                    allowedIds.add(up);
                }
            }
        }
        for (const slot of runtimeSlots) {
            if (!allowedIds.has(slot.id) && !blocked.has(slot.id)) {
                blocked.set(slot.id, { reason: 'unclaimed' });
            }
        }
    }

    // 3 & 4. Coupled fixed-point loop:
    // - Atomic `const`-cone invariant: editing a `const` updates all valid
    //   dependents together and blocks the cone if any dependent is errored.
    // - Symbolic mixer target invariant: no non-blocked slot (track, `const`,
    //   or global call) may tap/send/route into a brand-new broken (`Hole`) track.
    let changed = true;
    while (changed) {
        changed = false;

        const liveTrackIds = new Set<string>();
        for (const slot of runtimeSlots) {
            if (!isTrackSlotKind(slot.kind)) {
                continue;
            }
            if (!blocked.has(slot.id) || committedOf(slot.id)) {
                liveTrackIds.add(slot.id);
            }
        }

        for (const slot of runtimeSlots) {
            if (blocked.has(slot.id)) {
                continue;
            }
            const missing = symbolicDepsOf(slot).filter(
                (targetId) => !liveTrackIds.has(targetId),
            );
            if (missing.length > 0) {
                blocked.set(slot.id, {
                    blockers: missing,
                    message: `Blocked by unresolved track/bus/group ${missing.join(', ')}`,
                    reason: 'upstream_error',
                });
                if (isSharedUpstreamKind(slot.kind)) {
                    for (const depId of tree.transitiveHardDependents(
                        slot.id,
                    )) {
                        if (!blocked.has(depId)) {
                            blocked.set(depId, {
                                blockers: [slot.id],
                                message: `Blocked by upstream error in ${slot.id}`,
                                reason: 'upstream_error',
                            });
                        }
                    }
                }
                changed = true;
            }
        }

        for (const slot of runtimeSlots) {
            if (!isSharedUpstreamKind(slot.kind) || blocked.has(slot.id)) {
                continue;
            }
            const prev = committedOf(slot.id);
            const constChanged = !prev || prev.sourceText !== slot.sourceText;
            if (!constChanged) {
                continue;
            }
            const dependents = [
                ...new Set([
                    ...tree.transitiveHardDependents(slot.id),
                    ...committedDependentsOf(slot.id).filter((id) =>
                        tree.byId.has(id),
                    ),
                ]),
            ];
            const erroredDependents = dependents.filter((depId) => {
                const info = blocked.get(depId);
                return info !== undefined && info.reason !== 'unclaimed';
            });
            if (erroredDependents.length > 0) {
                const names = erroredDependents
                    .map((id) => tree.byId.get(id)?.name ?? id)
                    .join(', ');
                blocked.set(slot.id, {
                    blockers: erroredDependents,
                    message: `Cannot update \`${slot.name ?? slot.id}\` while dependent ${names} has errors`,
                    reason: 'blocked_by_dependent',
                });
                for (const depId of dependents) {
                    if (!blocked.has(depId)) {
                        blocked.set(depId, {
                            blockers: [slot.id],
                            message: `Held while \`${slot.name ?? slot.id}\` is blocked by errored dependent ${names}`,
                            reason: 'upstream_error',
                        });
                    }
                }
                changed = true;
            }
        }
    }

    return blocked;
}
