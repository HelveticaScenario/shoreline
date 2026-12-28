import type { HyperswarmDiscovery } from 'hyperswarm';
import type { RoomAnnounceState } from '../../shared/sessionTypes';

const RETRY_DELAY_MS = 5_000;

/** Resolves after `ms`, or as soon as `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }
        const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done);
    });
}

/**
 * Follows the announce that lets guests find the room, and repeats a failed one
 * until it succeeds or `signal` aborts. Hyperswarm itself waits over ten
 * minutes before it announces again.
 *
 * An announce waits for each network node that does not answer to time out, so
 * it takes seconds on a good connection and over half a minute on a bad one.
 */
export async function followAnnounce(
    discovery: HyperswarmDiscovery,
    signal: AbortSignal,
    report: (state: RoomAnnounceState) => void,
): Promise<void> {
    let attempt: Promise<boolean | undefined> = discovery.flushed();
    while (true) {
        const announced = await attempt.catch(() => false);
        if (signal.aborted) {
            return;
        }
        if (announced) {
            report('announced');
            return;
        }
        report('failed');
        await pause(RETRY_DELAY_MS, signal);
        if (signal.aborted) {
            return;
        }
        attempt = discovery.refresh();
    }
}
