import { vi } from 'vitest';
import type { HistoryView, TagEdit } from '../../../shared/historyTypes';
import type {
    ContextMenuAction,
    ContextMenuOptions,
} from '../../../shared/ipcTypes';

function channel<T>() {
    const listeners = new Set<(value: T) => void>();
    return {
        send: (value: T) => listeners.forEach((listener) => listener(value)),
        subscribe: (listener: (value: T) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}
const changes = channel<string>();
const menuActions = channel<ContextMenuAction>();

/** Tells the window the history of the patch at a path changed. */
export const sendChange = changes.send;
/** Chooses an item of the native menu. */
export const sendMenuAction = menuActions.send;

export const history = {
    get: vi.fn<(filePath: string) => Promise<HistoryView | null>>(),
    onChange: changes.subscribe,
    source: vi.fn<(filePath: string, id: string) => Promise<string | null>>(),
    tag: vi.fn<(filePath: string, edit: TagEdit) => Promise<void>>(),
};
export const showContextMenu =
    vi.fn<(options: ContextMenuOptions) => Promise<void>>();

/** What the History panel uses of the preload API. */
export default {
    history,
    onContextMenuCommand: menuActions.subscribe,
    showContextMenu,
};
