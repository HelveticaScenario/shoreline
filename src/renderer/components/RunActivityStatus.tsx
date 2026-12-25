import { useEffect, useSyncExternalStore } from 'react';
import type { RunActivity } from '../../shared/runActivity';
import { runActivity } from '../app/runActivity';
import electronAPI from '../electronAPI';
import './RunActivityStatus.css';

/** What a slow run is doing, in a musician's words. */
function runActivityLabel(activity: RunActivity | null): string {
    switch (activity?.kind) {
        case 'loadingSamples':
            return `Loading samples… ${activity.done}/${activity.total}`;
        case 'compiling':
            return 'Compiling…';
        case 'preparing':
            return 'Preparing sounds…';
        case 'waitingForPeers':
            return 'Waiting for peers…';
        default:
            return 'Preparing patch…';
    }
}

/** Says what a patch run is doing once it has taken long enough to notice. */
export function RunActivityStatus() {
    useEffect(() => electronAPI.onRunActivity(runActivity.report), []);
    const { activity, visible } = useSyncExternalStore(
        runActivity.subscribe,
        runActivity.getSnapshot,
    );
    if (!visible) {
        return null;
    }
    return (
        <span className="run-activity" role="status" aria-live="polite">
            <span className="run-activity-dot" aria-hidden="true" />
            {runActivityLabel(activity)}
        </span>
    );
}
