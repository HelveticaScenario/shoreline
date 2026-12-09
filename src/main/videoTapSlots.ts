import type { TapPlacement } from '@modular/core';
import {
    MAX_VIDEO_TAPS,
    type CompiledVideoShader,
} from '../shared/video/videoGraph';

/** Updates older than this can no longer be the one a new update replaces. */
const MAX_TRACKED_UPDATES = 16;

/**
 * Follows the engine's video tap slots from one patch update to the next.
 * The engine keeps each tapped signal on its slot through an update and
 * reports where every tap plays; this renumbers the shader to match and
 * stamps each slot, so the renderer keeps the samples it holds for a slot
 * whose stamp is unchanged and discards them when the slot gets another
 * signal.
 */
export class VideoTapSlots {
    /** Each applied update's stamp per slot. */
    private readonly stamps = new Map<number, number[]>();
    private nextStamp = 1;

    /**
     * Records where update `updateId` plays its taps, `placements` in the
     * order the engine reported them, and renumbers `shader` from the slots
     * the patch requested to those. A carried slot keeps its stamp from
     * `replacesUpdateId`, the update it replaces. Returns the renumbered
     * shader, which carries each slot's stamp.
     */
    place(
        placements: TapPlacement[],
        shader: CompiledVideoShader | null,
        updateId: number,
        replacesUpdateId: number | null | undefined,
    ): CompiledVideoShader | null {
        const playingStamps =
            replacesUpdateId == null
                ? []
                : (this.stamps.get(replacesUpdateId) ?? []);
        const slotOf = new Map<number, number>();
        const stamps: number[] = [];
        for (const { requestedSlot, slot, carried } of placements) {
            slotOf.set(requestedSlot, slot);
            stamps[slot] =
                (carried ? playingStamps[slot] : undefined) ?? this.nextStamp++;
        }
        this.stamps.set(updateId, stamps);
        if (this.stamps.size > MAX_TRACKED_UPDATES) {
            this.stamps.delete(this.stamps.keys().next().value!);
        }

        if (shader === null) return null;
        const moved = (tap: number) => slotOf.get(tap) ?? tap;
        return {
            ...shader,
            histories: shader.histories.map((h) => ({
                ...h,
                tap: moved(h.tap),
            })),
            tapStamps: Array.from(
                { length: MAX_VIDEO_TAPS },
                (_, s) => stamps[s] ?? 0,
            ),
            uniforms: shader.uniforms.map((u) =>
                u.kind === 'tap' ? { ...u, tap: moved(u.tap) } : u,
            ),
        };
    }
}
