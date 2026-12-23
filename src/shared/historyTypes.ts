import type { z } from 'zod';
import type {
    historyRowSchema,
    historyViewSchema,
    starResultSchema,
    tagEditSchema,
} from './historySchemas';

/** The longest label a history keeps. */
export const HISTORY_NAME_MAX = 80;
/** The longest node id a history writes. */
export const HISTORY_NODE_ID_MAX = 64;

/** One node of a patch history as the History panel lists it, without its text. */
export type HistoryRow = z.infer<typeof historyRowSchema>;

/** A patch's history as the History panel shows it. */
export type HistoryView = z.infer<typeof historyViewSchema>;

/** What starring the sound a patch plays did. */
export type StarResult = z.infer<typeof starResultSchema>;

/** A change to a node's labels or star. */
export type TagEdit = z.infer<typeof tagEditSchema>;
