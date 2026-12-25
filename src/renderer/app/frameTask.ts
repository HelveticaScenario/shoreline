/** Runs `task` on the next frame, unless `owner` has one waiting in `slot`. */
export function scheduleFrame<Slot extends string>(
    owner: Record<Slot, number | null>,
    slot: Slot,
    task: () => void,
): void {
    if (owner[slot] !== null) {
        return;
    }
    owner[slot] = requestAnimationFrame(() => {
        owner[slot] = null;
        task();
    });
}

export function cancelFrame<Slot extends string>(
    owner: Record<Slot, number | null>,
    slot: Slot,
): void {
    const frame = owner[slot];
    if (frame !== null) {
        cancelAnimationFrame(frame);
        owner[slot] = null;
    }
}
