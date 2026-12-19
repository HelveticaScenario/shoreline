import type { DSLExecuteResult } from '../../../shared/ipcTypes';
import type {
    PatchUpdateDiff,
    SlotStatusEntry,
} from '../../../shared/dsl/slotTypes';
import { slotDisplayName } from '../slotDisplayName';
import type { SlotRunPayload } from '../slotRunState';

const NO_SLOT_CHANGES: PatchUpdateDiff = {
    addedSlots: [],
    holeSlots: [],
    pinnedDeletedSlots: [],
    removedSlots: [],
    staleSlots: [],
    unchangedSlots: [],
    updatedSlots: [],
};

function union(a: readonly string[] = [], b: readonly string[] = []): string[] {
    return [...new Set([...a, ...b])];
}

/**
 * What a successful run shows: the error for slots it held back (from its
 * own partial update or the session Host's skipped slots), or null when every
 * slot applied, and the slot run state it records.
 */
export function slotRunOutcome(
    result: DSLExecuteResult,
    {
        bufferId,
        code,
        editorSource,
        sessionHoleSlots,
        sessionSlotStatuses,
        sessionStaleSlots,
    }: {
        bufferId: string;
        code: string;
        editorSource?: string;
        sessionStaleSlots?: readonly string[];
        sessionHoleSlots?: readonly string[];
        sessionSlotStatuses?: readonly SlotStatusEntry[];
    },
): { failure: string | null; slotRun: SlotRunPayload } {
    let failure: string | null = null;
    const sessionBrokenStatuses = (sessionSlotStatuses ?? []).filter(
        (s) =>
            (s.status === 'stale_running' || s.status === 'hole') &&
            s.reason !== 'unclaimed',
    );
    if (result.partial && result.slotErrors && result.slotErrors.length > 0) {
        const summary = result.slotErrors
            .map((e) => `${e.name ?? e.slotId}: ${e.message}`)
            .join('\n');
        failure = `Partial update applied — holding previous audio for errored slots:\n${summary}`;
    } else if (sessionBrokenStatuses.length > 0) {
        const summary = sessionBrokenStatuses
            .map(
                (s) =>
                    `${s.name ?? slotDisplayName(s.id)}: ${s.message ?? s.reason ?? 'error'}`,
            )
            .join('\n');
        failure = `Partial session update applied — skipped errored slots:\n${summary}`;
    } else if (
        (sessionStaleSlots && sessionStaleSlots.length > 0) ||
        (sessionHoleSlots && sessionHoleSlots.length > 0)
    ) {
        const held = union(sessionStaleSlots, sessionHoleSlots)
            .map(slotDisplayName)
            .join(', ');
        failure = `Partial session update applied — skipped errored slots: ${held}`;
    }

    const hasSessionIssues =
        (sessionStaleSlots && sessionStaleSlots.length > 0) ||
        (sessionHoleSlots && sessionHoleSlots.length > 0);
    const mergedDiff: PatchUpdateDiff | undefined = hasSessionIssues
        ? {
              ...NO_SLOT_CHANGES,
              ...result.slotDiff,
              holeSlots: union(result.slotDiff?.holeSlots, sessionHoleSlots),
              staleSlots: union(result.slotDiff?.staleSlots, sessionStaleSlots),
          }
        : result.slotDiff;

    const mergedStatuses =
        sessionBrokenStatuses.length > 0
            ? (() => {
                  const byId = new Map<string, SlotStatusEntry>();
                  for (const s of result.slotStatuses ?? []) {
                      byId.set(s.id, s);
                  }
                  for (const s of sessionBrokenStatuses) {
                      byId.set(s.id, s);
                  }
                  return [...byId.values()];
              })()
            : result.slotStatuses;

    const slotRun: SlotRunPayload = {
        bufferId,
        committedSource: code,
        diff: mergedDiff,
        patch: result.appliedPatch,
        source: editorSource ?? code,
        statuses: mergedStatuses,
    };

    return { failure, slotRun };
}
