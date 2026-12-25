import type { RunActivity } from '../../shared/runActivity';

/** How long a run must stay busy before the editor says what it is doing:
 *  past an ordinary apply, so a quick run shows nothing. */
export const RUN_ACTIVITY_SHOW_AFTER_MS = 300;
/** How long the indicator stays once shown, so it never blinks. */
export const RUN_ACTIVITY_MIN_VISIBLE_MS = 250;

export interface RunActivityState {
    visible: boolean;
    /** The run's latest stage, null before Main reports one. */
    activity: RunActivity | null;
}

const HIDDEN: RunActivityState = { activity: null, visible: false };

export interface RunActivityStore {
    /** Marks a run as started and returns its token for `end`. A run started
     *  while another is busy supersedes it and inherits its indicator. */
    begin: () => number;
    /** Marks the run `token` as settled; a superseded run's end is ignored. */
    end: (token: number) => void;
    /** Records Main's latest stage for the run in flight. */
    report: (activity: RunActivity) => void;
    getSnapshot: () => RunActivityState;
    subscribe: (listener: () => void) => () => void;
}

/**
 * Whether to show a run's progress: only once it has been busy for
 * `RUN_ACTIVITY_SHOW_AFTER_MS`, then for at least `RUN_ACTIVITY_MIN_VISIBLE_MS`.
 * Waiting for a bar is not busy, since the transport shows a queued update.
 */
export function createRunActivityStore(): RunActivityStore {
    let state = HIDDEN;
    let current = 0;
    let busy = false;
    let shownAt = 0;
    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const listeners = new Set<() => void>();

    const set = (next: RunActivityState) => {
        if (
            next.visible === state.visible &&
            next.activity === state.activity
        ) {
            return;
        }
        state = next;
        for (const listener of listeners) {
            listener();
        }
    };
    const clear = (timer: ReturnType<typeof setTimeout> | null) => {
        if (timer !== null) {
            clearTimeout(timer);
        }
        return null;
    };
    const show = () => {
        showTimer = null;
        shownAt = Date.now();
        set({ ...state, visible: true });
    };
    const settle = () => {
        busy = false;
        showTimer = clear(showTimer);
        if (!state.visible) {
            set(HIDDEN);
            return;
        }
        const remaining = shownAt + RUN_ACTIVITY_MIN_VISIBLE_MS - Date.now();
        if (remaining <= 0) {
            set(HIDDEN);
            return;
        }
        hideTimer = clear(hideTimer);
        hideTimer = setTimeout(() => {
            hideTimer = null;
            set(HIDDEN);
        }, remaining);
    };

    return {
        begin: () => {
            current += 1;
            hideTimer = clear(hideTimer);
            set({ activity: null, visible: state.visible });
            if (!busy) {
                busy = true;
                if (!state.visible) {
                    showTimer = setTimeout(show, RUN_ACTIVITY_SHOW_AFTER_MS);
                }
            }
            return current;
        },
        end: (token) => {
            if (token === current && busy) {
                settle();
            }
        },
        getSnapshot: () => state,
        report: (activity) => {
            if (!busy) {
                return;
            }
            if (activity.kind === 'waitingForBar') {
                settle();
                return;
            }
            set({ activity, visible: state.visible });
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

/** The editor's patch runs. */
export const runActivity = createRunActivityStore();
