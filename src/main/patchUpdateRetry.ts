import type { PatchGraph, PatchMixerSpec, QueuedTrigger } from '@modular/core';

/** True for a patch update that waits for the next bar or beat. */
export const isQueued = (trigger: QueuedTrigger | undefined): boolean =>
    trigger === 'NextBar' || trigger === 'NextBeat';

/**
 * True for a patch update the engine holds until the next bar or beat: a
 * queued trigger, or a buffer switch (`resetClock`) while Ableton Link is on.
 */
export const waitsForBar = (
    trigger: QueuedTrigger | undefined,
    resetClock: boolean,
    linkEnabled: boolean,
): boolean => isQueued(trigger) || (resetClock && linkEnabled);

/** The engine calls a patch update retry needs. */
export interface RetryEngine {
    getModuleParams(moduleIds: string[]): Record<string, unknown>;
    beginPatchUpdate(): number;
    mixerSpec(updateId: number): PatchMixerSpec | null;
}

/**
 * The stamp to send a patch with that was compiled under `stamp`. One that
 * switches buffers takes a fresh stamp: the control edits made while it
 * compiled were to the other buffer's patch, whose module ids it can share.
 */
export const stampToSend = (
    engine: Pick<RetryEngine, 'beginPatchUpdate'>,
    switchesBuffer: boolean,
    stamp: number,
): number => (switchesBuffer ? engine.beginPatchUpdate() : stamp);

/**
 * Prepares `patch`, sent as update `updateId`, to be sent again after another
 * update applied while it was in flight, and returns the stamp to send it
 * with. A stamp is what `beginPatchUpdate` returns; the engine applies over a
 * patch every control edit and every mute or solo click made after its stamp.
 *
 * An update that started playing at once already had every edit and click made
 * after `stamp` applied over it, and the engine now keeps those edits under
 * this patch's module ids. The retry starts from the params and the mixer the
 * engine now holds for it and takes a fresh stamp, so the edits are not
 * applied twice. An update that waits for a bar, a beat or a session's bar has
 * not started playing, so it is sent again unchanged with its own stamp: what
 * the engine holds is still the patch before it.
 */
export function prepareRetry(
    engine: RetryEngine,
    patch: PatchGraph,
    updateId: number,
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
    patch.mixer = engine.mixerSpec(updateId) ?? patch.mixer;
    return engine.beginPatchUpdate();
}
