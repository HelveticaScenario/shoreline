import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'modular_song_panes';

/** The patches whose song pane is open, by absolute path. */
let open: ReadonlySet<string> = readOpen();
const listeners = new Set<() => void>();

function readOpen(): ReadonlySet<string> {
    try {
        const stored: unknown = JSON.parse(
            window.localStorage.getItem(STORAGE_KEY) ?? '[]',
        );
        return new Set(
            Array.isArray(stored)
                ? stored.filter((p): p is string => typeof p === 'string')
                : [],
        );
    } catch {
        return new Set();
    }
}

function write(next: ReadonlySet<string>): void {
    open = next;
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
    } catch {
        // The choice then lasts until the app quits.
    }
    listeners.forEach((listener) => listener());
}

/** Opens or closes the song pane of the patch at `patchPath`. */
export function setSongPaneOpen(patchPath: string, isOpen: boolean): void {
    if (open.has(patchPath) === isOpen) {
        return;
    }
    const next = new Set(open);
    if (isOpen) {
        next.add(patchPath);
    } else {
        next.delete(patchPath);
    }
    write(next);
}

/** Keeps a pane open across a rename or move of its patch. */
export function renameSongPane(oldPath: string, newPath: string): void {
    if (open.has(oldPath)) {
        const next = new Set(open);
        next.delete(oldPath);
        next.add(newPath);
        write(next);
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** The patches whose song pane is open; the set changes identity on each change. */
export function useOpenSongPanes(): ReadonlySet<string> {
    return useSyncExternalStore(subscribe, () => open);
}

/** Whether the song pane of `patchPath` is open; false for no patch. */
export function useSongPaneOpen(patchPath: string | null): boolean {
    return useSyncExternalStore(
        subscribe,
        () => patchPath !== null && open.has(patchPath),
    );
}
