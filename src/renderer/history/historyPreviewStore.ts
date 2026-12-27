import { useSyncExternalStore } from 'react';
import type { HistoryRow } from '../../shared/historyTypes';
import electronAPI from '../electronAPI';

/** An update shown over the editor in place of its live buffer. */
export interface HistoryPreviewState {
    /** The patch's file path, or an untitled buffer's id. */
    filePath: string;
    row: HistoryRow;
    /** The update's text. */
    text: string;
}

let current: HistoryPreviewState | null = null;
/** Counts opens and closes, so only the newest open shows its update. */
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

/** The update shown over the editor, or null while the live buffer shows. */
export function useHistoryPreview(): HistoryPreviewState | null {
    return useSyncExternalStore(subscribe, () => current);
}

/**
 * Shows update `row` of `filePath`'s history once its text arrives, unless
 * another was opened, or the preview closed, by then. Rejects when the history
 * has no such update.
 */
export async function openHistoryPreview(
    filePath: string,
    row: HistoryRow,
): Promise<void> {
    const opened = ++generation;
    const isNewest = () => opened === generation;
    try {
        const text = await electronAPI.history.source(filePath, row.id);
        if (text === null) {
            throw new Error('No such history update');
        }
        if (isNewest()) {
            show({ filePath, row, text });
        }
    } catch (error) {
        if (isNewest()) {
            throw error;
        }
    }
}

/** Returns the editor to the live buffer, dropping any open still loading. */
export function closeHistoryPreview(): void {
    generation++;
    show(null);
}
