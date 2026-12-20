import { useSyncExternalStore } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import type { SongCuePreview } from '../../shared/song/songIpc';
import type { CueRef } from '../../song/protocol';
import electronAPI from '../electronAPI';

/** A history node shown over the editor in place of its live buffer. */
export interface NodePreview {
    kind: 'node';
    filePath: string;
    row: HistoryRow;
    /** The node's text. */
    text: string;
    /** A session guest previews nodes but never restores them. */
    guest: boolean;
}

/** What a song script's cue would play over its patch, shown in place of the patch's buffer. */
export interface CuePreview extends SongCuePreview {
    kind: 'cue';
    /** The patch the cue plays over. */
    filePath: string;
    /** The cue as the song's state names it. */
    label: string;
    /** The 1-based line of the song script the cue is on. */
    line: number;
    ref: CueRef;
    /** The song script as it was when the preview opened. */
    script: string;
    /** What takes the focus back once the preview closes. */
    returnTo: { focus(): void };
}

export type PatchPreview = NodePreview | CuePreview;

let current: PatchPreview | null = null;
/** Counts opens and closes, so only the newest open shows. */
let generation = 0;
const listeners = new Set<() => void>();

function show(next: PatchPreview | null): void {
    current = next;
    listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** What shows over the patch editor, or null while the live buffer shows. */
export function usePatchPreview(): PatchPreview | null {
    return useSyncExternalStore(subscribe, () => current);
}

/** Shows node `row` of `filePath`'s history once its text arrives. */
export async function openHistoryPreview(
    filePath: string,
    row: HistoryRow,
    guest: boolean,
): Promise<void> {
    const opened = ++generation;
    const text = await electronAPI.history.source(filePath, row.id);
    if (opened === generation && text !== null) {
        show({ filePath, guest, kind: 'node', row, text });
    }
}

/**
 * Shows what cue `ref` on `line` of song script `script` would play over
 * the patch at `filePath`, once Main has composed it.
 */
export async function openCuePreview({
    filePath,
    ref,
    label,
    line,
    script,
    returnTo,
}: {
    filePath: string;
    ref: CueRef;
    label: string;
    line: number;
    script: string;
    returnTo: CuePreview['returnTo'];
}): Promise<void> {
    const opened = ++generation;
    const preview = await electronAPI.song.preview(filePath, ref, script);
    if (opened === generation) {
        show({
            ...preview,
            filePath,
            kind: 'cue',
            label,
            line,
            ref,
            returnTo,
            script,
        });
    }
}

/**
 * Composes the open cue preview again over what plays now, once the song
 * moved on to another cue; a preview that comes out the same stays as it is.
 */
export async function refreshCuePreview(): Promise<void> {
    const shown = current;
    if (shown?.kind !== 'cue') {
        return;
    }
    const opened = generation;
    const preview = await electronAPI.song.preview(
        shown.filePath,
        shown.ref,
        shown.script,
    );
    const same =
        preview.text === shown.text &&
        preview.against === shown.against &&
        JSON.stringify(preview.failures) === JSON.stringify(shown.failures);
    if (opened === generation && current === shown && !same) {
        show({ ...shown, ...preview });
    }
}

/** Returns the editor to the live buffer, dropping any open still loading. */
export function closePatchPreview(): void {
    generation++;
    show(null);
}
