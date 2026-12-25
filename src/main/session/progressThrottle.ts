/** How often a progress report goes out while bytes are moving. */
export const PROGRESS_INTERVAL_MS = 100;

export interface ProgressThrottle<T> {
    /** Emit `value` now if the interval has passed, otherwise once it has (latest value wins). */
    push(value: T): void;
    /** Drop any pending value and emit `value` now. */
    flush(value: T): void;
    /** Drop any pending value. */
    cancel(): void;
}

/** Leading- and trailing-edge throttle for progress reports. */
export function createProgressThrottle<T>(
    emit: (value: T) => void,
    intervalMs: number,
): ProgressThrottle<T> {
    let lastEmitMs = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: { value: T } | null = null;
    const fire = (value: T) => {
        lastEmitMs = Date.now();
        emit(value);
    };
    const cancel = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        pending = null;
    };
    return {
        cancel,
        flush(value) {
            cancel();
            fire(value);
        },
        push(value) {
            const elapsed = Date.now() - lastEmitMs;
            if (elapsed >= intervalMs && timer === null) {
                fire(value);
                return;
            }
            pending = { value };
            if (timer === null) {
                timer = setTimeout(
                    () => {
                        timer = null;
                        const next = pending;
                        pending = null;
                        if (next) {
                            fire(next.value);
                        }
                    },
                    Math.max(10, intervalMs - elapsed),
                );
            }
        },
    };
}
