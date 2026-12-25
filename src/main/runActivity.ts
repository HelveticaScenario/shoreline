import type { RunActivity } from '../shared/runActivity';
import {
    createProgressThrottle,
    PROGRESS_INTERVAL_MS,
} from './session/progressThrottle';

let target: ((activity: RunActivity) => void) | null = null;
let lastKind: RunActivity['kind'] | null = null;
const throttle = createProgressThrottle<RunActivity>(
    (activity) => target?.(activity),
    PROGRESS_INTERVAL_MS,
);

/** Where run activity goes: the editor window. */
export function setRunActivityTarget(
    send: (activity: RunActivity) => void,
): void {
    target = send;
}

/**
 * Tells the editor what the run in flight is doing. A new stage goes out at
 * once; progress within a stage is throttled.
 */
export function reportRunActivity(activity: RunActivity): void {
    if (activity.kind === lastKind) {
        throttle.push(activity);
        return;
    }
    lastKind = activity.kind;
    throttle.flush(activity);
}
