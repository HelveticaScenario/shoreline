import { useSyncExternalStore } from 'react';
import { STOPPED_SONG, type SongState } from '../../shared/song/songTypes';
import electronAPI from '../electronAPI';

let state: SongState = STOPPED_SONG;
const listeners = new Set<() => void>();
let unlisten: (() => void) | null = null;

const publish = (next: SongState) => {
    state = next;
    listeners.forEach((listener) => listener());
};

/**
 * Follows the song's state while anything reads it: the state Main sends on
 * each change, starting from the one it has now.
 */
function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (!unlisten) {
        unlisten = electronAPI.song.onState(publish);
        void electronAPI.song.state().then(publish, () => {});
    }
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            unlisten?.();
            unlisten = null;
        }
    };
}

/** The song's state as Main last sent it. */
export function useSongState(): SongState {
    return useSyncExternalStore(subscribe, () => state);
}
