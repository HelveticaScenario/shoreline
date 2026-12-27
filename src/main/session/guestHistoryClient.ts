import { z } from 'zod';
import {
    historyViewSchema,
    starResultSchema,
} from '../../shared/historySchemas';
import type { HistoryMarker } from '../history/historyAccess';

/**
 * The host's patch histories as a session guest reads and marks them, over
 * the host's `history*` RPCs. The host knows who asks, so no name is sent.
 * `relPathOf` gives a patch's path in the session workspace, or null for a
 * file outside it, which has no history.
 */
export function guestHistoryClient(
    sendRpc: (
        method: string,
        params: unknown,
        timeoutMs?: number,
    ) => Promise<unknown>,
    relPathOf: (filePath: string) => string | null,
): HistoryMarker {
    return {
        source: async (filePath, id) => {
            const path = relPathOf(filePath);
            return path === null
                ? null
                : z
                      .string()
                      .nullable()
                      .parse(await sendRpc('historySource', { id, path }));
        },
        star: async (filePath, bufferText) => {
            const path = relPathOf(filePath);
            return path === null
                ? { star: 'none', unplayed: false }
                : starResultSchema.parse(
                      // A star may wait while guests download what a run needs.
                      await sendRpc('historyStar', { bufferText, path }, 0),
                  );
        },
        tag: async (filePath, edit) => {
            const path = relPathOf(filePath);
            if (path !== null) {
                await sendRpc('historyTag', { edit, path });
            }
        },
        view: async (filePath) => {
            const path = relPathOf(filePath);
            return path === null
                ? null
                : historyViewSchema
                      .nullable()
                      .parse(await sendRpc('historyGet', { path }));
        },
    };
}
