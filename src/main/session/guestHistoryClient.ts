import { z } from 'zod';
import { historyViewSchema } from '../../shared/historySchemas';
import type { HistoryReader } from '../history/historyAccess';

/**
 * The host's patch histories as a session guest reads them, over the host
 * RPCs `historyGet` and `historySource`. `relPathOf` gives a file's path in
 * the session workspace, or null for a file outside it, which has none.
 */
export function guestHistoryClient(
    sendRpc: (method: string, params: unknown) => Promise<unknown>,
    relPathOf: (filePath: string) => string | null,
): HistoryReader {
    return {
        source: async (filePath, id) => {
            const rel = relPathOf(filePath);
            return rel === null
                ? null
                : z
                      .string()
                      .nullable()
                      .parse(await sendRpc('historySource', { id, path: rel }));
        },
        view: async (filePath) => {
            const rel = relPathOf(filePath);
            return rel === null
                ? null
                : historyViewSchema
                      .nullable()
                      .parse(await sendRpc('historyGet', { path: rel }));
        },
    };
}
