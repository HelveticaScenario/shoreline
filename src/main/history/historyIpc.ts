import { z } from 'zod';
import type { HISTORY_CHANNELS } from '../../shared/historyIpc';
import {
    historyNodeIdSchema,
    tagEditSchema,
} from '../../shared/historySchemas';
import type { IPCHandlers, IPC_CHANNELS } from '../../shared/ipcTypes';
import type { HistoryAccess, HistoryReader } from './historyAccess';

type HistoryChannel = keyof typeof HISTORY_CHANNELS;

export type RegisterIPCHandler = <
    T extends HistoryChannel & keyof typeof IPC_CHANNELS,
>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) => void;

const filePathSchema = z.string().min(1);

/**
 * Registers the `HISTORY_*` handlers. A session guest reads the host's
 * histories through `guest()`, which is null unless this app is one, and
 * may not change them.
 */
export function registerHistoryIpc(
    register: RegisterIPCHandler,
    local: HistoryAccess,
    guest: () => HistoryReader | null,
): void {
    const reader = () => guest() ?? local;
    const writer = () => {
        if (guest()) {
            throw new Error('Only the session host can change its history');
        }
        return local;
    };
    register('HISTORY_GET', (filePath) =>
        reader().view(filePathSchema.parse(filePath)),
    );
    register('HISTORY_SOURCE', (filePath, node) =>
        reader().source(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
        ),
    );
    register('HISTORY_TAG', async (filePath, edit) =>
        writer().tag(filePathSchema.parse(filePath), tagEditSchema.parse(edit)),
    );
    register('HISTORY_RESTORE', async (filePath, node, bufferText) =>
        writer().restore(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
            z.string().parse(bufferText),
        ),
    );
    register('HISTORY_UNDO_RESTORE', async (filePath, node) =>
        writer().undoRestore(
            filePathSchema.parse(filePath),
            historyNodeIdSchema.parse(node),
        ),
    );
}
