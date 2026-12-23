import { z } from 'zod';
import type { HISTORY_CHANNELS } from '../../shared/historyIpc';
import {
    historyNodeIdSchema,
    tagEditSchema,
} from '../../shared/historySchemas';
import type { IPCHandlers, IPC_CHANNELS } from '../../shared/ipcTypes';
import type { HistoryAccess, HistoryMarker } from './historyAccess';

type HistoryChannel = keyof typeof HISTORY_CHANNELS;

export type RegisterIPCHandler = <
    T extends HistoryChannel & keyof typeof IPC_CHANNELS,
>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) => void;

const filePathSchema = z.string().min(1);

/**
 * Registers the `HISTORY_*` handlers. A session guest reads and marks the
 * host's histories through `guest()`, which is null unless this app is one,
 * and restores nothing. `selfName` is this app's player's name in a session.
 */
export function registerHistoryIpc(
    register: RegisterIPCHandler,
    local: HistoryAccess,
    guest: () => HistoryMarker | null,
    selfName: () => string | undefined,
): void {
    const marker = () => guest() ?? local;
    const restorer = () => {
        if (guest()) {
            throw new Error('Only the session host can restore its history');
        }
        return local;
    };
    register('HISTORY_GET', (filePath) =>
        marker().view(filePathSchema.parse(filePath)),
    );
    register('HISTORY_SOURCE', (filePath, node) =>
        marker().source(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
        ),
    );
    register('HISTORY_TAG', async (filePath, edit) =>
        marker().tag(
            filePathSchema.parse(filePath),
            tagEditSchema.parse(edit),
            selfName(),
        ),
    );
    register('HISTORY_STAR', async (filePath, bufferText) =>
        marker().star(
            filePathSchema.parse(filePath),
            z.string().parse(bufferText),
            selfName(),
        ),
    );
    register('HISTORY_HOLDS', async (filePath, text) =>
        restorer().holds(
            filePathSchema.parse(filePath),
            z.string().parse(text),
        ),
    );
    register('HISTORY_RESTORE', async (filePath, node) =>
        restorer().restore(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
        ),
    );
    register('HISTORY_UNDO_RESTORE', async (filePath, node) =>
        restorer().undoRestore(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
        ),
    );
}
