import type { QueuedTrigger } from '@modular/core';

/** A history node to audition: node `nodeId` of `filePath`'s history,
 *  shown as `label` while it plays. */
export interface AuditionTarget {
    filePath: string;
    nodeId: string;
    label: string;
}

export interface AuditionHandlers {
    audition: (target: AuditionTarget, trigger: QueuedTrigger) => void;
    back: (trigger: QueuedTrigger) => void;
}

let handlers: AuditionHandlers | null = null;

/** Makes `next` what the History panel, preview and chip call; returns
 *  the undo. */
export function registerAuditionHandlers(next: AuditionHandlers): () => void {
    handlers = next;
    return () => {
        if (handlers === next) {
            handlers = null;
        }
    };
}

/** Plays `target` at `trigger` without touching the buffer. */
export function auditionNode(
    target: AuditionTarget,
    trigger: QueuedTrigger,
): void {
    handlers?.audition(target, trigger);
}

/** Ends an audition at `trigger`, playing what the buffer played before it. */
export function backToBuffer(trigger: QueuedTrigger): void {
    handlers?.back(trigger);
}

/** The trigger a click launches at: Shift for the next beat. */
export const clickTrigger = (event: { shiftKey: boolean }): QueuedTrigger =>
    event.shiftKey ? 'NextBeat' : 'NextBar';
