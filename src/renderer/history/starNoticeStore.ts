import { useSyncExternalStore } from 'react';

/** How long a notice stays up. */
const NOTICE_MS = 6_000;

let current: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(message: string | null): void {
    current = message;
    listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** Shows `message` in the header for a moment, in place of the last one. */
export function showStarNotice(message: string): void {
    clearTimeout(timer);
    set(message);
    timer = setTimeout(() => set(null), NOTICE_MS);
}

/** The notice shown, or null while there is none. */
export function useStarNotice(): string | null {
    return useSyncExternalStore(subscribe, () => current);
}
