import { z } from 'zod';
import { HISTORY_NAME_MAX, HISTORY_NODE_ID_MAX } from './historyTypes';

/** The longest session peer name a mark credits. */
const PEER_NAME_MAX = 64;

/**
 * Marks a run as an audition of a history node: it plays the node's text
 * without touching the buffer. `label` is what the transport shows (the
 * scene name, else the node's time); `by` names the session peer who
 * launched it.
 */
export const auditionMarkSchema = z.object({
    nodeId: z.string().min(1).max(HISTORY_NODE_ID_MAX),
    label: z.string().max(HISTORY_NAME_MAX),
    by: z.string().max(PEER_NAME_MAX).optional(),
});

export type AuditionMark = z.infer<typeof auditionMarkSchema>;

/**
 * What a session playback run plays in place of its buffer's text: a history
 * node, auditioned, or the buffer's return point, which ends the audition.
 */
export const runPlaySchema = z.discriminatedUnion('kind', [
    auditionMarkSchema.omit({ by: true }).extend({ kind: z.literal('node') }),
    z.object({ kind: z.literal('return') }),
]);

export type RunPlay = z.infer<typeof runPlaySchema>;

/** What the buffer played before an audition, which Back to buffer plays again. */
export interface AuditionReturnSource {
    sourceId: string | null;
    source: string;
}
