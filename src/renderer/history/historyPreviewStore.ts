import { useSyncExternalStore } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import electronAPI from '../electronAPI';

/** A history node shown over the editor in place of its live buffer. */
export interface HistoryPreviewState {
    filePath: string;
    row: HistoryRow;
    /** The node's text. */
    text: string;
    /** A session guest previews nodes but never restores them. */
    guest: boolean;
}

let current: HistoryPreviewState | null = null;
/** Counts opens and closes, so only the newest open shows its node. */
let generation = 0;
const listeners = new Set<() => void>();

function show(next: HistoryPreviewState | null): void {
    current = next;
    listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

/** The node shown over the editor, or null while the live buffer shows. */
export function useHistoryPreview(): HistoryPreviewState | null {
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
        show({ filePath, guest, row, text });
    }
}

/** Returns the editor to the live buffer, dropping any open still loading. */
export function closeHistoryPreview(): void {
    generation++;
    show(null);
}
