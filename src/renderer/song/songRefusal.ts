import { useSyncExternalStore } from 'react';
import type { SongStartRefusal } from '../../shared/song/songTypes';

/** Why the last Play, Reload, Step or Run from Cursor of a patch's song did not run. */
let current: { patchPath: string; refusal: SongStartRefusal } | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** Records why a control of `patchPath`'s song did not run, or null once one did. */
export function setSongRefusal(
    patchPath: string,
    refusal: SongStartRefusal | null,
): void {
    current = refusal === null ? null : { patchPath, refusal };
    listeners.forEach((listener) => listener());
}

/** Why the last control of `patchPath`'s song did not run, if it didn't. */
export function useSongRefusal(patchPath: string): SongStartRefusal | null {
    return useSyncExternalStore(subscribe, () =>
        current?.patchPath === patchPath ? current.refusal : null,
    );
}
