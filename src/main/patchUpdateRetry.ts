import type { PatchCommit, PatchGraph, QueuedTrigger } from '@modular/core';

/** True for a patch update that waits for the next bar or beat. */
export const isQueued = (trigger: QueuedTrigger | undefined): boolean =>
    trigger === 'NextBar' || trigger === 'NextBeat';

/**
 * True for a run the engine holds until a later bar or beat: one its commit
 * reports queued, or a buffer switch (`resetClock`) while Ableton Link is on.
 */
export const waitsForBar = (
    commit: Pick<PatchCommit, 'queued'>,
    resetClock: boolean,
    linkEnabled: boolean,
): boolean => commit.queued || (resetClock && linkEnabled);

/** The engine calls a patch update retry needs. */
export interface RetryEngine {
    getModuleParams(moduleIds: string[]): Record<string, unknown>;
    beginPatchUpdate(): number;
}

/**
 * Prepares `patch` to be sent again after another update applied while it
 * was in flight, and returns the stamp to send it with. A stamp is what
 * `beginPatchUpdate` returns; the engine applies over a patch every control
 * edit made after its stamp.
 *
 * An update that started playing at once already had every control edit made
 * after `stamp` applied over it, and the engine now keeps those edits under
 * this patch's module ids. The retry starts from the params the engine now
 * holds for those modules and takes a fresh stamp, so the edits are not
 * applied twice. An update that waits for a bar or beat has not started
 * playing, so it is sent again unchanged with its own stamp.
 */
export function prepareRetry(
    engine: RetryEngine,
    patch: PatchGraph,
    waiting: boolean,
    stamp: number,
): number {
    if (waiting) {
        return stamp;
    }
    const edited = engine.getModuleParams(patch.modules.map((m) => m.id));
    for (const m of patch.modules) {
        if (m.id in edited) {
            const prev = m.params as Record<string, unknown> | null;
            const next = edited[m.id];
            // `tempoSet` is a DSL-only flag stripped before the engine stores
            // the clock's params; keep it so the retry still reports it.
            m.params =
                prev &&
                typeof prev === 'object' &&
                'tempoSet' in prev &&
                next &&
                typeof next === 'object'
                    ? {
                          ...(next as Record<string, unknown>),
                          tempoSet: prev.tempoSet,
                      }
                    : next;
        }
    }
    return engine.beginPatchUpdate();
}
