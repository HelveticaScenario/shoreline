/** The buffer a patch runs from: its path identity (`getBufferId`), which
 *  every consumer compares against the active buffer's, and its stable id,
 *  which survives saves and renames. */
export interface RunBuffer {
    bufferId: string;
    sourceId: string;
}

const STORAGE_KEY = 'shoreline_run_buffers';

/**
 * Keeps `buffers`, the playing patch's and then a queued one's, for as long as
 * the window lives, so it finds them again after it reloads. The engine plays
 * on through a reload.
 */
export function saveRunBuffers(buffers: readonly RunBuffer[]): void {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(buffers));
}

/** The buffers `saveRunBuffers` kept before the window reloaded. */
export function readRunBuffers(): RunBuffer[] {
    const saved = window.sessionStorage.getItem(STORAGE_KEY);
    return saved === null ? [] : (JSON.parse(saved) as RunBuffer[]);
}
